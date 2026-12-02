// keepalive — the page: a map of territories, the world's story, and gestures.
// Carrier mode (default where the browser can do it): boots a real Linux kernel in
// the tab (Unkernel) and the world lives there. Spectator mode (fallback, or ?replay):
// replays a real recorded world.
import {
  LineBuffer, WorldModel, speciesLook, speciesColor, speciesName, decodeGenome, formatAge,
  territoryItems, partition, hitTerritory, streamSeries,
} from "./model.js";

const PARAMS = new URLSearchParams(location.search);
const FORCE_LIVE = PARAMS.has("live"), FORCE_REPLAY = PARAMS.has("replay") && !FORCE_LIVE;
const BOOT_TIMEOUT_MS = 90000;   // past this, give up on the live world and show the replay
const WORLD_CMD = "KA_NO_SANDBOX_OK=1 KA_FOOD=4000 KA_EVENTS=1 KA_SEASON_SECS=60 KA_GOD_FILE=/tmp/god /tmp/world 100000 100";
const $ = (id) => document.getElementById(id);
const model = new WorldModel();
let started = false, vm = null;
let followed = null;          // followed species (hash)
let xraySpecies = null;       // species shown under the hood

function status(text) { $("status").textContent = text; }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]); }
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? word : many}`;

// ---------------------------------------------------------------------------
// Startup

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
// The total is the size on the wire: with a compressed transfer, the bytes received can pass it.
const progress = (n, t) => `${mb(n)}${t && n <= t ? ` of ${mb(t)}` : ""}`;
function setPowers(on) {
  document.querySelectorAll("[data-god]").forEach((b) => {
    if (on) { b.removeAttribute("aria-disabled"); b.title = ""; }
    else { b.setAttribute("aria-disabled", "true"); b.title = "Available when you carry a living world"; }
  });
}

async function replay(why = "") {
  setPowers(false);
  status(`${why}Loading the recording of a real world…`);
  const res = await fetch("./replay.txt");
  if (!res.ok) throw new Error(`recording not found (${res.status})`);
  const evs = new LineBuffer().push((await res.text()) + "\n");
  const end = evs.at(-1)?.t ?? 0;
  status(`${why}This is a replay of a real world that lived for ${formatAge(end)}, recorded on November 30.`);
  started = true;
  const t0 = performance.now();
  let i = 0;
  const tick = () => {
    const now = performance.now() - t0;
    while (i < evs.length && (evs[i].t ?? 0) <= now) model.apply(evs[i++]);
    if (i < evs.length) setTimeout(tick, 50);
    else status("End of the recording: this world stopped here. Reload the page to watch it again.");
  };
  tick();
}

/** Downloads a file, reporting progress as it arrives. */
async function download(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} not found (${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader(), parts = [];
  let loaded = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length; onBytes(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function boot() {
  if (FORCE_REPLAY) return replay();
  status("Checking that this browser can carry a world…");
  let sdk, support;
  try {
    sdk = await import("./vendor/unkernel/web.mjs");
    support = await sdk.checkSupport();
  } catch (e) {
    support = { ok: false, problems: [String(e.message ?? e)] };
  }
  if (!support.ok) {
    if (FORCE_LIVE) {
      $("unsupported").hidden = false;
      $("problems").innerHTML = (support.problems || []).map((p) => `<li>${escapeHtml(p)}</li>`).join("");
      $("stage").hidden = true;
      return;
    }
    console.warn("live world unavailable:", support.problems);
    return replay("This browser cannot carry a living world yet (it needs WebAssembly JSPI, as in recent Chrome or Edge). ");
  }
  try {
    await live(sdk);
  } catch (e) {
    console.error(e);
    if (vm) throw e;   // the world was already running: say so, do not swap it for a replay
    return replay(`The living world could not start here (${e.message ?? e}). `);
  }
}

async function live({ createKernel }) {
  const t0 = performance.now();
  const world = await download("./world-aarch64", (n, t) => status(`Downloading the world: ${progress(n, t)}…`));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error(`no answer after ${BOOT_TIMEOUT_MS / 1000} s`)), BOOT_TIMEOUT_MS);
  const onProgress = (p) => {
    if (p.stage === "download") status(`Downloading the Linux kernel: ${progress(p.loaded, p.total)}…`);
    else if (p.stage === "compile") status("Preparing the Linux kernel…");
    else if (p.stage === "memory" || p.stage === "instantiate") status("Giving the kernel its memory…");
    else if (p.stage === "start") status("Linux is booting in this tab…");
  };
  let k;
  try {
    k = await createKernel({ mounts: { "/ka": { world } }, memoryMiB: 1024, memoryFallbackMiB: [768, 512], onProgress, signal: abort.signal });
    status("Linux is up. The world is waking up…");
    await k.exec("sh", ["-c", "cp /ka/world /tmp/world && chmod +x /tmp/world && : > /tmp/god"], { user: "root" });
  } finally { clearTimeout(timer); }
  vm = k;
  const secs = Math.round((performance.now() - t0) / 100) / 10;
  status(`The world woke up in ${secs} seconds, in this tab. You are carrying it: as long as this tab stays open, it lives.`);
  started = true;
  setPowers(true);
  const proc = await vm.spawn("sh", ["-c", WORLD_CMD], { pty: false });
  proc.stderr?.cancel?.().catch(() => {});
  readEvents(proc.stdout ?? proc.output).catch((e) => status(`The world's stream was interrupted: ${e.message ?? e}`));
  vm.exited?.then(() => status("The world has stopped."));
  window.keepalive = { vm, model, bootSeconds: secs };
}

async function readEvents(stream) {
  const reader = stream.getReader();
  const dec = new TextDecoder(), buf = new LineBuffer();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const ev of buf.push(dec.decode(value, { stream: true }))) model.apply(ev);
  }
}
window.keepalive = { model };

// ---------------------------------------------------------------------------
// The territory map

const canvas = $("map");
const ctx = canvas.getContext("2d");
let W = 0, H = 0, dpr = 1;
const regions = new Map();     // key → { key, name, value, x, y, w, h, alpha }: the current frame's partition
const weights = new Map();     // key → { key, name, target, v }: animated values that drive the partition
const MAP_MARGIN = 8, MAP_GAP = 6;   // MAP_MARGIN: border never covered (click = help); MAP_GAP: gaps between cells
const DISPLAY = '"Young Serif", Georgia, serif', TEXT = '"Atkinson Hyperlegible", system-ui, sans-serif';
const order = new Map();       // order of species arrival: stable borders
const creatures = new Map();   // id → { sp, u, v, du, dv, born, dying, cause, phase }
const particles = [];          // sparks
const food = [];               // falling food grains
let lastCensusT = -1, lastFoodIn = 0, foodPerSec = 0, lastWorldT = 0, foodBudget = 0;
let hoverKey = null, flash = 0;

function resize() {
  dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  W = r.width; H = r.height;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  layoutRegions(1);
}
new ResizeObserver(resize).observe(canvas);

function relayout() {
  for (const c of model.census) if (!order.has(c.hash)) order.set(c.hash, order.size);
  const items = territoryItems(model.census, 8);
  const keep = new Set();
  for (const it of items) {
    keep.add(it.key);
    const w = weights.get(it.key);
    if (w) Object.assign(w, { name: it.name, target: it.value });
    else weights.set(it.key, { key: it.key, name: it.name, target: it.value, v: regions.size ? 0 : it.value });
  }
  for (const [k, w] of weights) if (!keep.has(k)) w.target = 0;
  // Some deaths may be missing from the log (rate-limited): remove the extra creatures, oldest first.
  const alive = model.censusAlive;
  if (Number.isFinite(alive)) for (const [id, c] of creatures) { if (creatures.size <= alive + 10) break; if (!c.dying) creatures.delete(id); }
}

/** Recomputes the partition from the animated values: never any overlap, even mid-animation. */
function layoutRegions(ease = 0.08) {
  for (const [k, w] of weights) {
    w.v += (w.target - w.v) * ease;
    if (w.target === 0 && w.v < 0.05) weights.delete(k);
  }
  const orderOf = (k) => (k === "others" ? 1e9 : order.get(k) ?? 1e8);
  const cells = partition([...weights.values()].map((w) => ({ key: w.key, name: w.name, value: w.v, target: w.target })), W, H,
    { gap: MAP_GAP, margin: MAP_MARGIN }, orderOf);
  regions.clear();
  for (const c of cells) regions.set(c.key, { ...c, value: Math.round(c.target), alpha: Math.min(1, 0.25 + c.value / Math.max(1, c.target)), gone: c.target === 0 });
}

function regionFor(sp) {
  const r = regions.get(sp);
  if (r && !r.gone) return r;
  const other = regions.get("others");
  if (other && !other.gone) return other;
  let best = null;
  for (const r2 of regions.values()) if (!r2.gone && (!best || r2.w * r2.h > best.w * best.h)) best = r2;
  return best;
}
function creaturePos(c) {
  const r = regionFor(c.sp);
  if (!r) return null;
  const pad = 10;
  return { x: r.x + pad + c.u * Math.max(0, r.w - 2 * pad), y: r.y + pad + c.v * Math.max(0, r.h - 2 * pad), r };
}

function burst(x, y, color, n, speed = 2.5) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = 0.4 + Math.random() * speed;
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, color });
  }
}

function consumeEffects() {
  for (const fx of model.takeEffects()) {
    if (fx.kind === "birth") {
      if (creatures.size < 450) creatures.set(fx.id, { sp: fx.sp, u: Math.random(), v: Math.random(), du: 0, dv: 0, born: performance.now(), dying: 0, cause: null, phase: Math.random() * 6.28 });
    } else if (fx.kind === "death") {
      const c = creatures.get(fx.id);
      if (!c) continue;
      c.dying = performance.now(); c.cause = fx.cause;
      const p = creaturePos(c);
      if (p && (fx.cause === "segv" || fx.cause === "ill")) burst(p.x, p.y, "rgba(255,80,70,1)", 14);
      if (p && fx.cause === "meteor") burst(p.x, p.y, "rgba(255,170,60,1)", 5, 4);
    } else if (fx.kind === "god") {
      flash = performance.now();
      if (fx.act === "feast") for (let i = 0; i < 80; i++) food.push(newGrain(true));
      toast(fx.act === "meteor" ? "Boom! A meteorite just hit the world." : fx.act === "feast" ? "A feast falls from the sky." : "Famine strikes the world.", W / 2, 40);
    }
  }
}

function newGrain(golden = false) {
  // food goes to each species in proportion to how much it actually eats
  let target = null, x = Math.random();
  const list = [...regions.values()].filter((r) => !r.gone);
  if (model.foodShare.size) {
    for (const r of list) { x -= model.foodShare.get(r.key) ?? 0; if (x <= 0) { target = r; break; } }
  }
  if (!target && list.length) target = list[Math.floor(Math.random() * list.length)];
  const tx = target ? target.x + 8 + Math.random() * Math.max(0, target.w - 16) : Math.random() * W;
  const ty = target ? target.y + 8 + Math.random() * Math.max(0, target.h - 16) : H * Math.random();
  return { x: tx + (Math.random() - 0.5) * 30, y: -6, tx, ty, golden };
}

function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawRegion(r) {
  if (r.w < 2 || r.h < 2 || r.alpha <= 0.01) return;
  const other = r.key === "others";
  const on = r.key === followed, hov = r.key === hoverKey;
  ctx.globalAlpha = r.alpha;
  roundRect(r.x, r.y, r.w, r.h, 14);
  // a colony: lighter at its heart, denser at its edges
  const g = ctx.createRadialGradient(r.x + r.w / 2, r.y + r.h / 2, 0, r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) * 0.7);
  if (other) { g.addColorStop(0, "rgba(156,181,168,0.06)"); g.addColorStop(1, "rgba(156,181,168,0.14)"); }
  else { const k = on ? 1.6 : hov ? 1.3 : 1; g.addColorStop(0, speciesColor(r.key, 0.07 * k)); g.addColorStop(1, speciesColor(r.key, 0.22 * k)); }
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = on ? 3 : hov ? 2 : 1.2;
  ctx.strokeStyle = other ? "rgba(156,181,168,0.35)" : speciesColor(r.key, on || hov ? 0.95 : 0.5);
  if (other) ctx.setLineDash([4, 5]);
  ctx.stroke();
  ctx.setLineDash([]);
  // label: name, population, food share. A name that does not fit whole is not truncated:
  // it is hidden, and the tooltip shows it on hover.
  const share = model.foodShare.get(r.key);
  const lines = [[r.name, `400 16px ${DISPLAY}`, 16]];
  if (r.h > 60) lines.push([plural(r.value, "creature"), `400 13px ${TEXT}`, 13]);
  if (r.h > 82 && share != null && !other) lines.push([`eats ${Math.round(share * 100)}% of the food`, `400 13px ${TEXT}`, 13]);
  let y = r.y + 26;
  for (const [i, [text, font, size]] of lines.entries()) {
    ctx.font = font;
    if (ctx.measureText(text).width > r.w - 24 || y > r.y + r.h - 8) break;
    ctx.fillStyle = i === 0 ? "rgba(234,242,234,0.96)" : "rgba(196,214,204,0.85)";
    ctx.fillText(text, r.x + 12, y);
    y += size + 6;
  }
  ctx.globalAlpha = 1;
}

function drawCreature(c, now) {
  const p = creaturePos(c);
  if (!p) return;
  const look = speciesLook(c.sp || "0");
  let alpha = Math.min(1, (now - c.born) / 300), scale = 0.4 + 0.6 * alpha;
  if (c.dying) { const k = (now - c.dying) / 800; alpha = Math.max(0, 1 - k); if (c.cause !== "reaped") scale *= 1 + k; }
  const r = 3.2 + look.size * 0.18 * scale;
  ctx.beginPath();
  for (let i = 0; i <= 16; i++) {
    const th = (i / 16) * Math.PI * 2;
    const rr = r * (1 + look.wobble * 0.7 * Math.sin(look.spikes * th + c.phase + now / 500));
    const px = p.x + Math.cos(th) * rr, py = p.y + Math.sin(th) * rr;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.fillStyle = c.dying && c.cause === "reaped" ? `rgba(150,155,165,${alpha * 0.8})` : speciesColor(c.sp || "0", alpha * 0.95);
  ctx.fill();
  if (!c.dying && r > 4) {   // eyes: these are creatures, not dots
    ctx.fillStyle = `rgba(10,30,32,${alpha * 0.85})`;
    const e = r * 0.28;
    if (look.eyes === 2) { ctx.fillRect(p.x - e - 0.6, p.y - 0.8, 1.4, 1.4); ctx.fillRect(p.x + e - 0.6, p.y - 0.8, 1.4, 1.4); }
    else ctx.fillRect(p.x - 0.7, p.y - 0.8, 1.6, 1.6);
  }
}

function frame(now) {
  consumeEffects();
  if (model.history.length && model.history.at(-1).t !== lastCensusT) { lastCensusT = model.history.at(-1).t; relayout(); }
  // food: at the real rate the world pours it in
  if (model.world.food_in !== lastFoodIn) {
    const dt = Math.max(0.2, (model.t - lastWorldT) / 1000);
    if (lastFoodIn) foodPerSec = Math.max(0, (model.world.food_in - lastFoodIn) / dt);
    lastFoodIn = model.world.food_in; lastWorldT = model.t;
  }
  foodBudget += Math.min(2, foodPerSec / 4000);       // ≈ 1 grain per frame at 4,000 units/s
  while (foodBudget >= 1 && food.length < 160) { food.push(newGrain()); foodBudget -= 1; }

  ctx.clearRect(0, 0, W, H);
  layoutRegions();
  for (const r of regions.values()) drawRegion(r);
  for (let i = food.length - 1; i >= 0; i--) {
    const g = food[i];
    g.y += 2.2; g.x += (g.tx - g.x) * 0.03;
    if (g.y >= g.ty) { food.splice(i, 1); particles.push({ x: g.tx, y: g.ty, vx: 0, vy: -0.3, life: 0.6, color: g.golden ? "rgba(243,185,74,1)" : "rgba(233,217,168,1)" }); continue; }
    ctx.fillStyle = g.golden ? "rgba(243,185,74,0.95)" : "rgba(233,217,168,0.7)";
    ctx.fillRect(g.x - 1, g.y - 1, 2.5, 2.5);
  }
  for (const [id, c] of creatures) {
    c.du += (Math.random() - 0.5) * 0.002; c.dv += (Math.random() - 0.5) * 0.002;
    c.du *= 0.96; c.dv *= 0.96; c.u = Math.min(1, Math.max(0, c.u + c.du)); c.v = Math.min(1, Math.max(0, c.v + c.dv));
    drawCreature(c, now);
    if (c.dying && now - c.dying > 800) creatures.delete(id);
  }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx; p.y += p.vy; p.vx *= 0.93; p.vy *= 0.93; p.life -= 0.03;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    ctx.fillStyle = p.color.replace(/[\d.]+\)$/, `${p.life})`);
    ctx.fillRect(p.x - 1, p.y - 1, 2.5, 2.5);
  }
  if (flash && now - flash < 500) { ctx.fillStyle = `rgba(243,185,74,${0.25 * (1 - (now - flash) / 500)})`; ctx.fillRect(0, 0, W, H); }
  if (!regions.size) {
    ctx.fillStyle = "rgba(196,214,204,0.85)"; ctx.font = `400 18px ${DISPLAY}`;
    ctx.fillText("The first creatures are arriving…", 24, 40);
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// Gestures: hover, tap, follow

function localPoint(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function liveRegions() { return [...regions.values()].filter((r) => !r.gone && r.w > 4 && r.h > 4); }

let toastTimer = 0;
function toast(text, x, y) {
  const t = $("toast");
  t.textContent = text; t.hidden = false;
  t.style.left = `${Math.max(8, Math.min(W - 260, x - 120))}px`;
  t.style.top = `${Math.max(8, Math.min(H - 50, y - 50))}px`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

canvas.addEventListener("pointermove", (e) => {
  const { x, y } = localPoint(e);
  const r = hitTerritory(liveRegions(), x, y);
  hoverKey = r?.key ?? null;
  canvas.style.cursor = r ? "pointer" : "default";
  const tip = $("tip");
  if (r && e.pointerType === "mouse") {
    const share = model.foodShare.get(r.key);
    tip.hidden = false; tip.style.left = `${Math.min(W - 220, x + 14)}px`; tip.style.top = `${y + 12}px`;
    tip.textContent = r.key === "others" ? `${plural(r.value, "creature")} from species too small to have a territory`
      : `${r.name} · ${plural(r.value, "creature")}${share != null ? ` · eats ${Math.round(share * 100)}% of the food` : ""} — click to follow`;
  } else tip.hidden = true;
});
canvas.addEventListener("pointerleave", () => { hoverKey = null; $("tip").hidden = true; });
canvas.addEventListener("pointerdown", (e) => {
  const { x, y } = localPoint(e);
  const r = hitTerritory(liveRegions(), x, y);
  $("tip").hidden = true;
  if (!r) { toast("Click a colored territory to follow a species.", x, y); return; }
  if (r.key === "others") { toast("Small species live here, too few to have a territory of their own. Click a large color.", x, y); return; }
  followSpecies(r.key);
  burst(x, y, speciesColor(r.key, 1), 16, 2);
});

function followSpecies(hash) {
  followed = hash;
  const panel = $("follow");
  panel.hidden = false;
  updateFollow();
  panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
function unfollow() { followed = null; $("follow").hidden = true; }
$("unfollow").addEventListener("click", unfollow);
// Tapping anywhere other than the sheet or the map stops following (on mobile,
// the sheet used to cover the god buttons; caught by test-browser/click.mjs).
document.addEventListener("pointerdown", (e) => {
  if ($("follow").hidden) return;
  if (e.target.closest?.("#follow") || e.target === canvas) return;
  unfollow();
}, true);
$("follow-dna").addEventListener("click", () => { if (followed) { xraySpecies = followed; openXray(true); } });

function updateFollow() {
  if (!followed) return;
  const f = model.follow(followed);
  if (!f) return;
  const pop = model.censusAlive || 1;
  $("follow-dot").style.background = speciesColor(followed);
  $("follow-name").textContent = `The ${f.name}`;
  $("follow-status").textContent = f.extinct ? "Extinct species." : f.dominant ? "The most numerous in the world." : `${Math.round((f.count / pop) * 100)}% of the world`;
  $("follow-facts").innerHTML = [
    ["Creatures", f.extinct ? "none" : f.count.toLocaleString("en-US")],
    ["Food", f.share != null && !f.extinct ? `${Math.round(f.share * 100)}%` : "–"],
    ["Peak", `${f.peak.toLocaleString("en-US")}, at ${formatAge(f.peakAt)}`],
    ["First noticed", `${formatAge(Math.max(0, f.age))} ago`],
  ].map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("");
  drawPortrait($("follow-portrait"), followed);
  drawSpark($("follow-spark"), f.series, speciesColor(followed));
}

// The species portrait: the same creature as on the map, enlarged.
function drawPortrait(c, hash) {
  const d = window.devicePixelRatio || 1, S = 72;
  if (c.width !== S * d) { c.width = S * d; c.height = S * d; }
  const g = c.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, S, S);
  const look = speciesLook(hash), t = performance.now();
  const R = 20 + look.size * 1.2;
  g.beginPath();
  for (let i = 0; i <= 48; i++) {
    const th = (i / 48) * Math.PI * 2, rr = R * (1 + look.wobble * 0.55 * Math.sin(look.spikes * th + t / 900));
    const px = S / 2 + Math.cos(th) * rr * 0.8, py = S / 2 + Math.sin(th) * rr * 0.8;
    i ? g.lineTo(px, py) : g.moveTo(px, py);
  }
  g.fillStyle = speciesColor(hash, 0.95); g.fill();
  g.fillStyle = "rgba(10,30,32,0.9)";
  const e = R * 0.26;
  if (look.eyes === 2) { g.beginPath(); g.arc(S / 2 - e, S / 2 - 3, 3, 0, 7); g.arc(S / 2 + e, S / 2 - 3, 3, 0, 7); g.fill(); }
  else { g.beginPath(); g.arc(S / 2, S / 2 - 3, 3.6, 0, 7); g.fill(); }
}

function drawSpark(c, series, color) {
  const r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  if (!r.width) return;
  c.width = Math.round(r.width * d); c.height = Math.round(r.height * d);
  const g = c.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height);
  if (series.length < 2) return;
  const max = Math.max(1, ...series.map((p) => p[1]));
  g.beginPath();
  series.forEach(([, v], i) => { const x = (i / (series.length - 1)) * r.width, y = r.height - 2 - (v / max) * (r.height - 6); i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.strokeStyle = color; g.lineWidth = 2; g.stroke();
  g.lineTo(r.width, r.height); g.lineTo(0, r.height); g.closePath(); g.fillStyle = color.replace(/[\d.]+\)$/, "0.15)"); g.fill();
}

// ---------------------------------------------------------------------------
// Playing god

document.querySelectorAll("[data-god]").forEach((b) => b.addEventListener("click", async () => {
  const act = b.dataset.god;
  const rb = b.getBoundingClientRect(), rc = canvas.getBoundingClientRect();
  const x = rb.left - rc.left + rb.width / 2, y = rb.top - rc.top - 30;
  if (!vm) { toast("Available when you carry a living world. Here, you are watching a replay.", x, y); return; }
  b.disabled = true; setTimeout(() => { b.disabled = false; }, 3000);
  try { await vm.exec("sh", ["-c", `echo ${act} > /tmp/god`], { user: "root" }); }
  catch (e) { toast(`The action could not be sent: ${e.message ?? e}`, x, y); }
}));

// ---------------------------------------------------------------------------
// "Who rules the world"

const stream = $("stream"), sctx = stream.getContext("2d");
function drawStream() {
  const r = stream.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  if (!r.width) return;
  if (stream.width !== Math.round(r.width * d)) { stream.width = Math.round(r.width * d); stream.height = Math.round(r.height * d); }
  sctx.setTransform(d, 0, 0, d, 0, 0); sctx.clearRect(0, 0, r.width, r.height);
  const { keys, rows } = streamSeries(model.history, 8);
  if (rows.length < 2) { sctx.fillStyle = "rgba(196,214,204,0.8)"; sctx.font = `400 14px ${TEXT}`; sctx.fillText("History is being written… the chart appears after a few seconds.", 8, r.height / 2); return; }
  const maxTot = Math.max(1, ...rows.map((x) => x.total));
  const X = (i) => (i / (rows.length - 1)) * r.width, scale = (r.height - 10) / maxTot, mid = r.height / 2;
  const layers = [...keys.map((k, j) => ({ k, get: (row) => row.vals[j] })), { k: "others", get: (row) => row.other }];
  const base = rows.map((row) => mid - (row.total * scale) / 2);
  let lower = base.slice();
  const labels = [];
  for (const L of layers) {
    const upper = rows.map((row, i) => lower[i] + L.get(row) * scale);
    sctx.beginPath();
    rows.forEach((_, i) => (i ? sctx.lineTo(X(i), upper[i]) : sctx.moveTo(X(i), upper[i])));
    for (let i = rows.length - 1; i >= 0; i--) sctx.lineTo(X(i), lower[i]);
    sctx.closePath();
    sctx.fillStyle = L.k === "others" ? "rgba(156,181,168,0.3)" : speciesColor(L.k, L.k === followed ? 0.95 : 0.7);
    sctx.fill();
    let bi = 0, bv = 0;
    rows.forEach((row, i) => { const v = L.get(row); if (v > bv) { bv = v; bi = i; } });
    if (L.k !== "others" && bv * scale > 16) labels.push({ x: X(bi), y: (upper[bi] + lower[bi]) / 2, text: speciesName(L.k) });
    lower = upper;
  }
  sctx.font = `400 13px ${DISPLAY}`; sctx.textBaseline = "middle";
  for (const l of labels) {
    const w = sctx.measureText(l.text).width, x = Math.min(r.width - w - 4, Math.max(4, l.x - w / 2));
    sctx.fillStyle = "rgba(8,26,28,0.8)"; sctx.fillText(l.text, x + 1, l.y + 1);
    sctx.fillStyle = "rgba(240,246,252,0.95)"; sctx.fillText(l.text, x, l.y);
  }
  sctx.textBaseline = "alphabetic";
}

// ---------------------------------------------------------------------------
// Text: header, chronicle, season, under the hood

function openXray(open) {
  $("xray").hidden = !open;
  if (open) { $("xray-close").focus(); updateXray(); }
}
$("toggle-xray").addEventListener("click", () => openXray(true));
$("xray-close").addEventListener("click", () => openXray(false));
$("xray").addEventListener("click", (e) => { if (e.target === $("xray")) openXray(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") openXray(false); });
$("species").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-sp]");
  if (b) { xraySpecies = b.dataset.sp; updateXray(); }
});

function updateXray() {
  if ($("xray").hidden) return;
  const w = model.world;
  $("counters").innerHTML = [
    ["Births", w.births], ["Deaths by segfault", model.deaths.segv], ["Deaths of old age (reaper)", model.deaths.reaped],
    ["Deaths by meteorite", model.deaths.meteor], ["Raw system calls", w.syscalls], ["Food poured in", w.food_in],
    ["Food eaten", w.eaten], ["World capacity", w.cap], ["Living species (all, even with a single member)", model.speciesTotal ?? model.census.length], ["Species never seen before", w.novel ?? 0],
  ].map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${Number(v || 0).toLocaleString("en-US")}</dd></div>`).join("");
  $("species").innerHTML = model.census.map((c) =>
    `<li><button data-sp="${escapeHtml(c.hash)}" class="${c.hash === xraySpecies ? "on" : ""}"><span class="dot" style="background:${speciesColor(c.hash)}"></span>${escapeHtml(c.name)}<span class="n">${c.count}</span></button></li>`).join("");
  if (!xraySpecies && model.census[0]) xraySpecies = model.census[0].hash;
  const s = xraySpecies && model.species.get(xraySpecies);
  $("genome-title").textContent = s ? `Genome of the ${s.name} (${xraySpecies}, ${plural(s.genome.length / 2, "byte")} executed)` : "Genome";
  $("genome").innerHTML = s ? decodeGenome(s.genome).map((g) =>
    `<tr class="op-${g.mnemonic.toLowerCase()}"><td>${g.pos}</td><td><code>${g.byte}</code></td><td><b>${g.mnemonic}</b></td><td>${escapeHtml(g.text)}</td></tr>`).join("") : "";
  $("raw").textContent = model.raw.slice(0, 40).map((e) => "EV " + JSON.stringify(e)).join("\n");
}

const ICON = { species: "sprout", big: "eye", dominant: "crown", death: "fade", first: "spark", milestone: "flag", season: "season", god: "bolt", minor: "dots" };
const MAJOR = new Set(["big", "dominant", "god", "season", "first"]);
let lastBirths = 0;
function updateVital() {
  if (!started) return;
  const pop = model.censusAlive ?? model.alive?.size ?? 0, k = model.mainSpecies();
  $("vital-age").textContent = `Alive for ${formatAge(model.t)}`;
  $("vital-pop").textContent = `${plural(pop, "creature")}, ${k} main species`;
  const births = model.world.births ?? 0;
  if (births > lastBirths && !REDUCED) { const p = $("pulse"); p.classList.remove("beat"); void p.offsetWidth; p.classList.add("beat"); }
  lastBirths = births;
}
const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function updateText() {
  updateVital();
  $("dominance").textContent = model.dominanceSentence();
  const season = $("season");
  if (model.season) { season.hidden = false; season.textContent = `Season: ${model.season.label}`; }
  $("chronicle").innerHTML = model.chronicle.slice(0, 14).map((c) =>
    `<li class="k-${c.kind}${MAJOR.has(c.kind) ? " major" : ""}${followed && c.sp === followed ? " k-follow" : ""}"><svg aria-hidden="true"><use href="#i-${ICON[c.kind] ?? "dots"}"/></svg><time>at ${formatAge(c.t)}</time><span class="txt">${escapeHtml(c.text)}</span></li>`).join("") || `<li class="empty">Nothing has happened yet.</li>`;
  updateFollow();
  drawStream();
  updateXray();
}

// For automated tests (test-browser/click.mjs): the map geometry.
window.__regions = () => liveRegions().map((r) => ({ key: r.key, x: r.x, y: r.y, w: r.w, h: r.h }));
// The "empty" spot: the map border is never covered (MAP_MARGIN); take the middle of the left edge.
window.__emptyPoint = () => { const p = { x: MAP_MARGIN / 2, y: H / 2 }; return hitTerritory(liveRegions(), p.x, p.y) ? null : p; };

// ---------------------------------------------------------------------------
// Three-step onboarding: shown once, skippable, tucked behind "How does it work?".
// It closes by itself after 15 s without interaction, and on the first tap on the map.
const STEPS = [
  "Each color is a species of creatures. The bigger its territory, the more numerous it is.",
  "The falling grains are food. Creatures eat, copy themselves, and a small copying error sometimes gives birth to a new species.",
  "Tap a territory to follow a species. And remember: this world only lives as long as someone keeps it open.",
];
let step = 0, onboardTimer = 0;
function showStep(i) {
  step = i;
  $("onboard").hidden = false;
  $("onboard-step").textContent = `Step ${i + 1} of ${STEPS.length}`;
  $("onboard-text").textContent = STEPS[i];
  $("onboard-next").textContent = i === STEPS.length - 1 ? "Let's go" : "Next";
  clearTimeout(onboardTimer); onboardTimer = setTimeout(closeOnboard, 15000);
}
function closeOnboard() {
  clearTimeout(onboardTimer);
  $("onboard").hidden = true;
  try { localStorage.setItem("keepalive.onboarded", "1"); } catch {}
}
$("onboard-next").addEventListener("click", () => (step < STEPS.length - 1 ? showStep(step + 1) : closeOnboard()));
$("onboard-skip").addEventListener("click", closeOnboard);
$("howto-open").addEventListener("click", () => showStep(0));
canvas.addEventListener("pointerdown", () => { if (!$("onboard").hidden) closeOnboard(); }, true);
let seen = false;
try { seen = localStorage.getItem("keepalive.onboarded") === "1"; } catch {}
if (!seen) showStep(0);

// Until a living world runs, the powers are visibly inactive (a click explains why).
setPowers(false);

requestAnimationFrame(frame);
setInterval(updateText, 300);
boot().catch((e) => { console.error(e); status(`Could not start the world: ${e.message ?? e}`); });
