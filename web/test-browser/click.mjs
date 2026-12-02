// Checks that the map responds to clicks (regression: "clicking does nothing").
// Prerequisite: the page served at http://127.0.0.1:8080/ (replay mode), see README.
// Usage: node click.mjs [seconds to wait=20] [screenshot folder=.]
import { chromium } from "playwright";
const wait = Number(process.argv[2] ?? 20), out = process.argv[3] ?? ".";
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`); };

for (const vp of [{ name: "desktop", width: 1280, height: 800, touch: false }, { name: "mobile", width: 390, height: 844, touch: true }]) {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await p.goto("http://127.0.0.1:8080/?replay");
  await p.waitForTimeout(wait * 1000);
  const map = await p.locator("#map").boundingBox();
  // The largest territory (excluding "others"), in map coordinates
  const regions = await p.evaluate(() => window.__regions?.() ?? []);
  check(`[${vp.name}] territories are drawn`, regions.length > 0, `${regions.length}`);
  // Click on empty space: a gap between territories, or a corner if the map is full
  const empty = await p.evaluate(() => window.__emptyPoint?.() ?? null);
  if (empty) {
    vp.touch ? await p.touchscreen.tap(map.x + empty.x, map.y + empty.y) : await p.mouse.click(map.x + empty.x, map.y + empty.y);
    await p.waitForTimeout(300);
    const t = await p.evaluate(() => { const el = document.getElementById("toast"); return el && !el.hidden ? el.textContent : null; });
    check(`[${vp.name}] click on empty space → help message`, !!t, t ?? "");
  } else check(`[${vp.name}] empty point found`, false);
  const big = regions.filter((r) => r.key !== "others").sort((a, b2) => b2.w * b2.h - a.w * a.h)[0];
  if (big) {
    const x = map.x + big.x + big.w / 2, y = map.y + big.y + big.h / 2;
    vp.touch ? await p.touchscreen.tap(x, y) : await p.mouse.click(x, y);
    await p.waitForTimeout(800);
    const panel = await p.evaluate(() => {
      const el = document.getElementById("follow");
      if (!el || el.hidden) return { visible: false };
      const r = el.getBoundingClientRect();
      return { visible: true, inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && r.width > 0,
        name: document.getElementById("follow-name").textContent };
    });
    check(`[${vp.name}] click on a territory → follow panel visible`, panel.visible, panel.name ?? "");
    check(`[${vp.name}] the panel is on screen`, !!panel.inViewport);
    await p.screenshot({ path: `${out}/click-${vp.name}-follow.png` });
  }
  // Tapping outside the sheet closes it, then a god button in replay mode → explanation
  await p.click("h1");
  await p.waitForTimeout(300);
  check(`[${vp.name}] tapping elsewhere stops following`, await p.evaluate(() => document.getElementById("follow").hidden));
  // "Physical" click at the button's coordinates: Playwright refuses p.click() on an
  // aria-disabled button, whereas a real browser does fire the click.
  { const gb = await p.locator("[data-god=meteor]").boundingBox();
    vp.touch ? await p.touchscreen.tap(gb.x + gb.width / 2, gb.y + gb.height / 2) : await p.mouse.click(gb.x + gb.width / 2, gb.y + gb.height / 2); }
  await p.waitForTimeout(300);
  const g = await p.evaluate(() => { const el = document.getElementById("toast"); return el && !el.hidden ? el.textContent : null; });
  check(`[${vp.name}] "Meteorite" in replay mode → explanation`, !!g && /replay|living world/.test(g), g ?? "");
  // Under the hood: opens visibly
  await p.click("#toggle-xray");
  await p.waitForTimeout(300);
  const x = await p.evaluate(() => { const el = document.getElementById("xray"); if (el.hidden) return false; const r = el.querySelector(".xray").getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; });
  check(`[${vp.name}] "under the hood" opens on screen`, x);
  await p.screenshot({ path: `${out}/click-${vp.name}-hood.png` });
  check(`[${vp.name}] no JavaScript errors`, errors.length === 0, errors.slice(0, 3).join(" | "));
  await b.close();
}
const fail = results.filter((r) => !r).length;
console.log(`Click: ${results.length - fail} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
