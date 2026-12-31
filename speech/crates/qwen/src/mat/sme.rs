//! Apple SME2, 16x16 outer products for full prompt Q4. A subset of workers
//! share the normal NEON work queue: SME compute units are shared by cores.
use super::{Act, Mat, Pool};
use std::{
    arch::aarch64::*,
    sync::{
        OnceLock,
        atomic::{AtomicUsize, Ordering},
    },
};
std::arch::global_asm!(include_str!("sme.S"), options(raw));
unsafe extern "C" {
    fn qwen_engine_svl() -> usize;
    fn qwen_engine_za_free() -> usize;
    fn qwen_engine_q4_16(
        a: *const Panel,
        w: *const i8,
        z: *const f32,
        bias: *const f32,
        y: *mut f32,
        stride: usize,
        groups: usize,
        m: usize,
    );
}
fn available() -> bool {
    static OK: OnceLock<bool> = OnceLock::new();
    *OK.get_or_init(|| {
        let has = |feature: &std::ffi::CStr| unsafe {
            let mut value = 0i32;
            let mut len = 4;
            libc::sysctlbyname(
                feature.as_ptr(),
                (&mut value as *mut i32).cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            ) == 0
                && value == 1
        };
        has(c"hw.optional.arm.FEAT_SME2")
            && has(c"hw.optional.arm.SME_I8I32")
            && has(c"hw.optional.arm.SME_F32F32")
            && unsafe { qwen_engine_svl() == 64 }
    })
}
#[repr(C, align(64))]
#[derive(Copy, Clone)]
struct Panel {
    quads: [[u32; 16]; 16],
    scales: [f32; 16],
}
pub(super) struct Plan {
    active: usize,
    total: usize,
    tiles: Vec<Panel>,
}
impl Plan {
    pub(super) fn owns(&self, id: usize) -> bool {
        // Spread across the pool; never clobber a caller's dormant ZA. The
        // non-streaming Rust path can also be called from a private-ZA function.
        (id * self.active) % self.total < self.active && unsafe { qwen_engine_za_free() == 1 }
    }
    pub(super) fn pack(p: &Pool, a: &Act, m: usize, k: usize) -> Option<Self> {
        if m < 20 || k == 0 || k % 128 != 0 || !available() {
            return None;
        }
        let active = crate::apple::sme_lanes(p.n());
        let groups = k / 64;
        let mut tiles = vec![
            Panel {
                quads: [[0; 16]; 16],
                scales: [0.; 16]
            };
            m.div_ceil(16) * groups
        ];
        p.chunks(&mut tiles, 1, |start, buf| {
            for (i, panel) in buf.iter_mut().enumerate() {
                let tile = start + i;
                let row = tile / groups * 16;
                let base = tile % groups * m + row;
                for r in 0..16.min(m - row) {
                    let g = base + r;
                    panel.scales[r] = a.scales[g];
                    for d in 0..16 {
                        let offset = g * 64 + d * 4;
                        panel.quads[d][r] =
                            u32::from_ne_bytes(a.data[offset..offset + 4].try_into().unwrap());
                    }
                }
            }
        });
        Some(Self {
            active,
            total: p.n(),
            tiles,
        })
    }
    // Each work item has a unique 16-column output slice across all rows.
    // Scratch expands one K×16 stripe once; the assembly takes even group
    // counts and stores only m rows (the last activation panel is padded).
    #[target_feature(enable = "neon")]
    pub(super) unsafe fn run(&self, mat: &Mat, y: *mut f32, m: usize, next: &AtomicUsize) {
        let groups = mat.k / 64;
        let mut scratch = vec![super::Line([0; 64]); mat.k / 4];
        loop {
            let t = next.fetch_add(1, Ordering::Relaxed);
            if t >= mat.n / 16 {
                break;
            }
            unsafe {
                let src = mat.w.lines().as_ptr().add(t * groups * 8).cast::<u8>();
                let dst = scratch.as_mut_ptr().cast::<u8>();
                for i in 0..groups * 8 {
                    for j in 0..4 {
                        let q = vld1q_u8(src.add(64 * i + 16 * j));
                        let lo = vsubq_u8(vandq_u8(q, vdupq_n_u8(15)), vdupq_n_u8(8));
                        let hi = vsubq_u8(vshrq_n_u8::<4>(q), vdupq_n_u8(8));
                        vst1q_u8(dst.add(i * 128 + j * 16), lo);
                        vst1q_u8(dst.add(i * 128 + j * 16 + 64), hi);
                    }
                }
                qwen_engine_q4_16(
                    self.tiles.as_ptr(),
                    dst.cast(),
                    mat.w.scales().as_ptr().add(t * groups).cast(),
                    mat.bias.as_ptr().add(t * 16),
                    y.add(t * 16),
                    mat.n * 4,
                    groups,
                    m,
                );
            }
        }
    }
}
std::arch::global_asm!(include_str!("neon.S"), options(raw));
unsafe extern "C" {
    fn qwen_engine_pair(
        w: *const u8,
        x: *const u8,
        z: *const f32,
        sc: *const f32,
        dst: *mut f32,
        loops: usize,
    );
}
pub(super) struct Pairs {
    data: Vec<super::Line>,
    scales: Vec<[f32; 4]>,
}
impl Pairs {
    pub(super) fn pack(p: &Pool, a: &Act, m: usize, k: usize) -> Option<Self> {
        if !std::arch::is_aarch64_feature_detected!("i8mm") {
            return None;
        }
        let groups = k / 64;
        let rows = m.div_ceil(6) * 6;
        let mut data = vec![super::Line([0; 64]); groups * rows];
        let mut scales = vec![[0.; 4]; groups * rows / 2];
        let addr = scales.as_mut_ptr() as usize;
        // Interleave input pairs at 8-byte granularity for SMMLA. Each
        // pair belongs to just one chunk, including its [a,a,b,b] scales.
        // Zero-pad to a multiple of six rows for the unrolled loop.
        p.chunks(&mut data, 2, |start, buf| unsafe {
            for i in 0..buf.len() / 2 {
                let t = 2 * (start + i);
                let r = t % rows;
                if r >= m {
                    continue;
                }
                let g = t / rows * m + r;
                let a0 = a.scales[g];
                let a1 = if r + 1 < m { a.scales[g + 1] } else { 0. };
                *(addr as *mut [f32; 4]).add(t / 2) = [a0, a0, a1, a1];
                let x = a.data.as_ptr().add(g * 64);
                let y = if r + 1 < m { x.add(64) } else { x };
                let dst = buf.as_mut_ptr().add(i * 2).cast::<u8>();
                for j in 0..4 {
                    let a = vld1q_u64(x.add(16 * j).cast());
                    let b = vld1q_u64(y.add(16 * j).cast());
                    vst1q_u64(dst.add(32 * j).cast(), vzip1q_u64(a, b));
                    vst1q_u64(dst.add(32 * j + 16).cast(), vzip2q_u64(a, b));
                }
            }
        });
        Some(Self { data, scales })
    }
    pub(super) unsafe fn run(&self, mat: &Mat, y: *mut f32, m: usize, next: &AtomicUsize) {
        unsafe {
            let groups = mat.k / 64;
            let rows = m.div_ceil(6) * 6;
            // Tile stays in SMMLA lane order through all K groups. Each
            // six-row block is [3 row pairs][8 col pairs][2 rows][2 cols].
            // Deinterleave only at the final store, skipping padded rows.
            let mut tile = vec![0f32; 16 * rows];
            let mut w = [vdupq_n_s8(0); 64];
            loop {
                let t = next.fetch_add(1, Ordering::Relaxed);
                if t >= mat.n / 16 {
                    break;
                }
                tile.fill(0.);
                for g in 0..groups {
                    let idx = t * groups + g;
                    let src = mat.w.lines().as_ptr().add(idx * 8).cast::<u8>();
                    for i in 0..32 {
                        let q = vld1q_u8(src.add(16 * i));
                        let l = vreinterpretq_s32_u8(vsubq_u8(
                            vandq_u8(q, vdupq_n_u8(15)),
                            vdupq_n_u8(8),
                        ));
                        let h = vreinterpretq_s32_u8(vsubq_u8(vshrq_n_u8::<4>(q), vdupq_n_u8(8)));
                        w[2 * i] = vreinterpretq_s8_s32(vzip1q_s32(l, h));
                        w[2 * i + 1] = vreinterpretq_s8_s32(vzip2q_s32(l, h));
                    }
                    qwen_engine_pair(
                        w.as_ptr().cast(),
                        self.data.as_ptr().add(g * rows).cast(),
                        mat.w.scales()[idx].0.as_ptr(),
                        self.scales.as_ptr().add(g * rows / 2).cast(),
                        tile.as_mut_ptr(),
                        rows / 6,
                    );
                }
                for i in (0..m).step_by(2) {
                    for j in 0..4 {
                        let src = tile.as_ptr().add(i * 16 + 8 * j);
                        let a = vld1q_u64(src.cast());
                        let b = vld1q_u64(src.add(4).cast());
                        let col = t * 16 + j * 4;
                        let bias = vld1q_f32(mat.bias.as_ptr().add(col));
                        vst1q_f32(
                            y.add(i * mat.n + col),
                            vaddq_f32(bias, vreinterpretq_f32_u64(vzip1q_u64(a, b))),
                        );
                        if i + 1 < m {
                            vst1q_f32(
                                y.add((i + 1) * mat.n + col),
                                vaddq_f32(bias, vreinterpretq_f32_u64(vzip2q_u64(a, b))),
                            )
                        }
                    }
                }
            }
        }
    }
}
