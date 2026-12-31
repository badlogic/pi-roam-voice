//! Optional tail-four conditioning. No probing, file I/O, hashing or packing
//! for ordinary voices. A single immutable base model serves either layout.
use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;

pub const PREBAKED_FILE: &str = "prebaked.qwen";
pub const PREBAKED_BYTES: usize = 18_350_088;
pub const PREBAKED_SHA256: &str =
    "953f072bb754622094c37cea83336658facc8f5dc5b2d812f9795a6afe3ce08e";
const BASE: &str = "2356186c5159c0b9890e57c39ced4208ae182e43c998641fb586ec1ec005f60e";

pub(super) fn key(language: &str) -> String {
    format!("tail4-v1:{BASE}:{PREBAKED_SHA256}:{language}")
}
fn read(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let f = io(std::fs::File::open(path), path)?;
    if io(f.metadata(), path)?.len() != PREBAKED_BYTES as u64 {
        return fail("wrong prebaked.qwen size");
    }
    io(
        f.take(PREBAKED_BYTES as u64 + 1).read_to_end(&mut bytes),
        path,
    )?;
    if bytes.len() != PREBAKED_BYTES || format!("{:x}", Sha256::digest(&bytes)) != PREBAKED_SHA256 {
        return fail("wrong prebaked.qwen SHA256");
    }
    Ok(bytes)
}
impl Engine {
    /// Every route (including the first call after an unwind) explicitly
    /// sets the layout. Switching does not repack or copy the adapter.
    pub(super) fn select_layout(&mut self, prebaked: bool) -> Result<()> {
        if self.model.talk.residual.is_some() == prebaked {
            return Ok(());
        }
        if !prebaked || self.parked_residual.is_some() {
            std::mem::swap(&mut self.parked_residual, &mut self.model.talk.residual);
            return Ok(());
        }
        let bytes = read(&self.dir.join(PREBAKED_FILE))?;
        // Verify the exact backing bytes actually mapped by this engine,
        // not another file found by reopening a possibly replaced pathname.
        if format!("{:x}", Sha256::digest(self.model.archive_bytes())) != BASE {
            return fail("pre-baking requires the original plain Q4 model.qwen");
        }
        self.model.talk.load_residual(&self.pool, &bytes)
    }
}
impl Voice {
    pub fn prebaked(&self) -> bool {
        self.prebaked
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore]
    fn rounding_control() {
        // Independent, lab-only fixture: IEEE binary16 nearest conversion of
        // each FP32 weight, converted straight back to FP32 before compute.
        let small = std::fs::read("run/pb/rounded.qwen").unwrap();
        assert_eq!(
            format!("{:x}", Sha256::digest(&small)),
            "5efb28e1b343cfb364d666f09d1d188ed90f6a2dde7c8c89de3d372bb7b9a34a"
        );
        let mut engine = Engine::load(Path::new("run/pb/model"), None).unwrap();
        let data = std::fs::read("run/ref10.json").unwrap();
        let texts: Value = serde_json::from_slice(&std::fs::read("golden.json").unwrap()).unwrap();
        let mut render = |rounded: bool| {
            if rounded {
                engine
                    .model
                    .talk
                    .load_residual(&engine.pool, &small)
                    .unwrap();
            }
            let v = engine.voice_with_prebaked(&data, "de", None, true).unwrap();
            assert_eq!(v.prompt.prefix.pos, 174);
            let mut wav = vec![];
            let st = engine
                .say(
                    &v,
                    texts["v_light"].as_str().unwrap(),
                    1,
                    &AtomicBool::new(false),
                    &mut |pcm| wav.extend(pcm.iter().map(|x| (32767. * x).round() as i16)),
                )
                .unwrap();
            assert!(st.stopped);
            eprintln!(
                "rounded={rounded} frames={} samples={}",
                st.frames,
                wav.len()
            );
            wav
        };
        let orig = render(false);
        let other = render(true);
        eprintln!(
            "first changed sample {:?}",
            orig.iter().zip(&other).position(|(a, b)| a != b)
        );
        assert!(orig != other);
    }
}
