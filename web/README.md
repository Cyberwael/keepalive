# keepalive — the page (phase 1)

A static page that boots a real Linux kernel (Unkernel) in the browser tab, starts the world in it, and shows it: the aquarium for everyone, the X-ray view one click away.

By default the page is in spectator mode: it replays a real recorded world from `replay.txt`. Add `?live` to the URL to boot the kernel and run a living world in the tab.

## Files
- `index.html`, `style.css`: the page.
- `main.js`: Unkernel startup, reading the world's stream, the aquarium (canvas), text.
- `model.js`: pure logic, no browser needed: parsing `EV {json}` lines, species names and colors, the world model, the chronicle, genome decoding.
- `model.test.js`: `make web-test` (or `node --test web/model.test.js`).
- `test-browser/`: checks in a real headless browser (see its README).

## Serving the page locally
From the repository root, on a machine with the `unkernel` package installed (`npm install`) and the aarch64 binary (`make build/world-aarch64` on an aarch64 machine):

```sh
mkdir -p web/vendor/unkernel
cp -r node_modules/unkernel/dist/* web/vendor/unkernel/
cp build/world-aarch64 web/
cd web && python3 -m http.server 8080      # then open http://localhost:8080
```

`web/vendor/` and `web/world-aarch64` are not tracked (see `.gitignore`).

Headers: with a single CPU (the SDK default), no special headers are needed. For the SMP kernel (`cpus: 4`, `worker: true`), the page must be cross-origin isolated: serve it with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.

## Stream format read by the page
The world is started with `KA_EVENTS=1` and writes `EV {json}` lines:
`birth` (t, id, p, sp), `death` (t, id, cause, age), `census` (t, alive, n, species: [hash, count, genome, food eaten]), `world` (t, cap, food_in, eaten, births, syscalls, novel, dropped), `season` (t, name), `god` (t, act). Any other line is ignored. See `proto/README.md` for details.
