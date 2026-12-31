# qwen-engine

Qwen3-TTS 1.7B Base on the CPU: the speech engine `qwen` of `pi-speech`. Rust of its own, for AVX2 and AVX-VNNI. Its weights are
Qwen's, most of them rounded to 4 bits, in one file it maps (`model.qwen`), and a second one only for making voices of
recordings (`clone.qwen`).

`src/` is a copy: the library part of the engine's own repository at commit
`962665f4d2256c3e3c29956eb3419c210475bdc3`, only its name written `qwen_engine`. Change it there, then copy it again, so the two never drift apart.
The server uses `engine` only.

The files are made of Qwen's own, the same bytes each time:

```sh
# a folder with Qwen/Qwen3-TTS-12Hz-1.7B-Base as published
cargo run --release -p qwen-engine --example convert -- <that folder> <a new folder>
```
