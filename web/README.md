# keepalive — the page (phase 1)

A static page that boots a real Linux kernel (Unkernel) in the browser tab, starts the world in it, and shows it: the aquarium for everyone, the X-ray view one click away.

## Modes
- **Live (default).** If the browser can run Unkernel (`checkSupport()`: WebAssembly with JSPI, as in recent desktop Chrome or Edge), the page downloads the kernel (`vendor/unkernel/unkernel.wasm`, 13.5 MB) and the world (`world-aarch64`, 0.8 MB), about 6 MB in all over the wire (GitHub Pages compresses them), boots Linux in the tab with a single CPU and starts the world. The status line shows the bytes downloaded and each boot step. On a desktop, booting takes about a second once the files are downloaded.
- **Replay (fallback).** The page replays a real recorded world from `replay.txt` when the browser cannot run the kernel, when anything fails while booting (or takes more than 90 s), or when the URL has `?replay`.
- `?live` forces live mode: an unsupported browser then gets an explanation instead of the replay.

The kernel gets 1024 MiB of memory, or 768 or 512 MiB if the browser cannot allocate that much. A single CPU needs no special headers, so GitHub Pages serves the page as is (no `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` needed).

## Files
- `index.html`, `style.css`: the page.
- `main.js`: mode choice, Unkernel startup, reading the world's stream, the aquarium (canvas), text.
- `model.js`: pure logic, no browser needed: parsing `EV {json}` lines, species names and colors, the world model, the chronicle, genome decoding.
- `model.test.js`: `make web-test` (or `node --test web/model.test.js`).
- `vendor/unkernel/`: an unmodified copy of the files Unkernel's browser build needs at run time, with its license texts. Version, source and licenses: see [`../THIRD-PARTY.md`](../THIRD-PARTY.md).
- `world-aarch64`: the world engine, `proto/world.c` built as a static aarch64 binary (see `../THIRD-PARTY.md` for the command).
- `test-browser/`: checks in a real headless browser (see its README).

## Serving the page locally
Everything the page needs is in the repository:

```sh
cd web && python3 -m http.server 8080      # then open http://localhost:8080
```

## Updating Unkernel or the world
```sh
npm install unkernel@<version>
U=node_modules/unkernel
cp $U/dist/web.mjs $U/dist/unkernel.wasm web/vendor/unkernel/
cp $U/dist/_chunks/{core,client,vk-host,vk-shader}.mjs web/vendor/unkernel/_chunks/
cp $U/LICENSE $U/LICENSE-MIT $U/THIRD-PARTY.md web/vendor/unkernel/
aarch64-linux-gnu-gcc -O2 -Wall -Wextra -static -o web/world-aarch64 proto/world.c
```
Then update the version in `THIRD-PARTY.md`.

For the SMP kernel (`cpus: 4`, `worker: true`), the page would have to be cross-origin isolated: served with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which GitHub Pages cannot do. The page uses one CPU.

## Stream format read by the page
The world is started with `KA_EVENTS=1` and writes `EV {json}` lines:
`birth` (t, id, p, sp), `death` (t, id, cause, age), `census` (t, alive, n, species: [hash, count, genome, food eaten]), `world` (t, cap, food_in, eaten, births, syscalls, novel, dropped), `season` (t, name), `god` (t, act). Any other line is ignored. See `proto/README.md` for details.
