# Third-party software

## Unkernel (shipped in `web/vendor/unkernel/`)

- **What:** the browser build of [Unkernel](https://github.com/pithings/unkernel), by Pooya Parsa (pithings): Linux compiled to WebAssembly, with its JavaScript SDK.
- **Exact version:** npm package `unkernel` **0.3.0-261129-61519ce** (built from commit `61519ce` of https://github.com/pithings/unkernel; also at https://www.npmjs.com/package/unkernel/v/0.3.0-261129-61519ce).
- **License:** `MIT AND GPL-2.0-only`. The JavaScript SDK (`web.mjs`, `_chunks/*.mjs`) is MIT. The kernel bundle `unkernel.wasm` (the Linux 7.3 kernel and its base initramfs with BusyBox) is **GPL-2.0-only**. Unkernel's own notes on every part it carries, and their licenses, are in its `THIRD-PARTY.md`.
- **Unmodified.** The files are copied byte for byte from the package's `dist/` folder: `web.mjs`, `unkernel.wasm`, `_chunks/core.mjs`, `_chunks/client.mjs`, `_chunks/vk-host.mjs`, `_chunks/vk-shader.mjs`. The GPU parts the page does not use (`virgl.*`, `kwvk-naga.wasm`) are left out.
- **License texts and notices** travel with the files, in `web/vendor/unkernel/`: `LICENSE` (GPL-2.0), `LICENSE-MIT` and `THIRD-PARTY.md`, as shipped in the package.
- **Source code:** the complete corresponding source of the kernel bundle, and how it is built, is at https://github.com/pithings/unkernel (the version above). If it ever stops being available there, open an issue in this repository to get it.

## `web/world-aarch64`

Not third-party code: a static aarch64 Linux binary of keepalive's own world engine, built without changes from [`proto/world.c`](proto/world.c) (MIT, see [LICENSE](LICENSE)) with:

```sh
aarch64-linux-gnu-gcc -O2 -Wall -Wextra -static -o web/world-aarch64 proto/world.c
```

(the cross compiler of Ubuntu 24.04, packages `gcc-aarch64-linux-gnu` and `libc6-dev-arm64-cross`; on an aarch64 machine, `make build/world-aarch64` does the same with the native `gcc`). Being statically linked, it contains parts of the GNU C Library 2.39 (LGPL-2.1-or-later, source at https://www.gnu.org/software/libc/ and in Ubuntu's `glibc` source package). Since `proto/world.c` is in this repository, anyone can rebuild and relink the binary with the command above.

## Replay mode

The replay mode of the page (`web/?replay`, and the fallback for browsers that cannot boot the kernel) uses no third-party code.
