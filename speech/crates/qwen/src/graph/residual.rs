//! Lossless rank-16 attention residual. Applies only to the 1.7B talker;
//! never re-quantize Q4 or reuse a quantized activation in this leg.
use super::*;

struct Projection {
    a: Mat,
    b: Mat,
}
impl Projection {
    fn read(p: &Pool, bytes: &mut &[u8], output: usize) -> Self {
        let mut matrix = |k, n| {
            let (src, rest) = bytes.split_at(k * n * 4);
            *bytes = rest;
            let values: Vec<_> = src
                .chunks_exact(4)
                .map(|word| f32::from_le_bytes(word.try_into().unwrap()))
                .collect();
            Mat::pack(p, k, &values, vec![0.; n], Prec::F32)
        };
        Self {
            a: matrix(2048, 16),
            b: matrix(16, output),
        }
    }
    pub(super) fn add(&self, p: &Pool, x: &[f32], y: &mut [f32]) {
        let add = self.b.mul(p, &self.a.mul(p, x));
        assert_eq!(add.len(), y.len());
        for (v, r) in y.iter_mut().zip(add) {
            *v += r;
        }
    }
}

pub(crate) struct Residual {
    qkv: Projection,
    o: Projection,
}
impl Residual {
    pub(super) fn qkv(&self, p: &Pool, x: &[f32], y: &mut [f32]) {
        self.qkv.add(p, x, y)
    }
    pub(super) fn o(&self, p: &Pool, x: &[f32], y: &mut [f32]) {
        self.o.add(p, x, y)
    }
}
impl Stack {
    /// Call only after checking both pinned SHA256 digests. One shared A
    /// for Q/K/V followed by their concatenated B, then O's own A and B.
    pub(crate) fn load_residual(&mut self, p: &Pool, bytes: &[u8]) -> Result<(), String> {
        if self.layers.len() != 28
            || self.dim != 2048
            || self.heads != 16
            || self.kv != 8
            || self.d != 128
            || bytes.len() != 8 + 28 * 16 * (2048 + 4096 + 2048 + 2048) * 4
            || !bytes.starts_with(b"QWEN-R4\x01")
        {
            return Err("invalid pre-baked Q4 residual".into());
        }
        let mut body = &bytes[8..];
        let packed = (0..28)
            .map(|_| Residual {
                qkv: Projection::read(p, &mut body, 4096),
                o: Projection::read(p, &mut body, 2048),
            })
            .collect();
        debug_assert!(body.is_empty());
        self.residual = Some(packed);
        Ok(())
    }
}
