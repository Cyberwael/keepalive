// Screenshots of spectator (replay) mode: node replay.mjs [seconds] [folder]
import { chromium } from "playwright";
const wait = Number(process.argv[2] ?? 40), out = process.argv[3] ?? ".";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
await p.goto("http://127.0.0.1:8080/?replay");
await p.waitForTimeout(wait * 1000);
await p.screenshot({ path: `${out}/replay.png` });
await p.setViewportSize({ width: 390, height: 844 });
await p.waitForTimeout(1500);
await p.screenshot({ path: `${out}/replay-mobile.png`, fullPage: false });
console.log(JSON.stringify({ headline: await p.textContent("#headline"), status: await p.textContent("#status"), errors: errs.slice(0, 10) }));
await b.close();
