import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const root = process.argv[2], port = Number(process.argv[3] ?? 8080);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".json": "application/json" };
createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  if (p.endsWith("/")) p += "index.html";
  const f = join(root, p);
  try {
    const st = await stat(f);
    const body = await readFile(f);
    const h = { "content-type": types[extname(f)] ?? "application/octet-stream", "content-length": st.size,
      "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cache-control": "no-store" };
    if (req.headers.range) { // range requests (lazy loading of images)
      const [a, b] = req.headers.range.replace("bytes=", "").split("-").map((x) => x === "" ? undefined : Number(x));
      const s = a ?? 0, e = b ?? st.size - 1;
      res.writeHead(206, { ...h, "content-range": `bytes ${s}-${e}/${st.size}`, "content-length": e - s + 1 });
      return res.end(body.subarray(s, e + 1));
    }
    res.writeHead(200, h); res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
}).listen(port, "127.0.0.1", () => console.log("server ready", port));
