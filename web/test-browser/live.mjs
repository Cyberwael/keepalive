import { chromium } from "playwright";
const wait = Number(process.argv[2] ?? 90), out = process.argv[3] ?? ".";
const b = await chromium.launch({ args: ["--enable-features=SharedArrayBuffer"] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const logs = [];
p.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`.slice(0, 300)));
p.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`.slice(0, 400)));
const t0 = Date.now();
await p.goto("http://127.0.0.1:8080/?live");
const state = () => p.evaluate(() => {
  const k = window.keepalive, m = k?.model;
  return { status: document.getElementById("status")?.textContent, headline: document.getElementById("headline")?.textContent,
    alive: m?.alive, species: m?.species?.size ?? m?.species?.length, chronicle: m?.chronicle?.length, raw: m?.raw?.length,
    world: m?.world ? JSON.stringify(m.world).slice(0, 200) : null, hasVm: !!k?.vm };
});
let shot = false, last;
while ((Date.now() - t0) / 1000 < wait) {
  await p.waitForTimeout(5000);
  last = await state().catch((e) => ({ err: String(e) }));
  console.log(`${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(last));
  if (!shot && Date.now() - t0 > 30000) { await p.screenshot({ path: `${out}/live-30s.png` }); shot = true; }
}
await p.screenshot({ path: `${out}/live-end.png` });
console.log("--- console ---\n" + logs.slice(0, 40).join("\n"));
await b.close();
