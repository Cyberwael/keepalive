// Tests for the page's pure logic: node --test web/model.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEV, LineBuffer, speciesName, speciesLook, speciesColor, decodeGenome, WorldModel, formatAge, territories, partition, hitTerritory, streamSeries, RULES } from "./model.js";

test("parseEV reads EV lines and ignores everything else", () => {
  assert.deepEqual(parseEV('EV {"e":"birth","t":5,"id":2,"p":1,"sp":"0a1b2c3d"}'), { e: "birth", t: 5, id: 2, p: 1, sp: "0a1b2c3d" });
  assert.equal(parseEV("t= 2s alive= 90 births=214"), null);
  assert.equal(parseEV("EV {broken"), null);
  assert.equal(parseEV('EV {"no_e":1}'), null);
  assert.equal(parseEV('EV {"e":"world","t":1}\r').e, "world"); // terminal line ending
});

test("LineBuffer stitches together lines split across two chunks", () => {
  const b = new LineBuffer();
  assert.deepEqual(b.push('noise\nEV {"e":"bir'), []);
  const evs = b.push('th","t":1,"id":2,"p":1,"sp":"00000001"}\nEV {"e":"world","t":2}\nEV {"e":"cen');
  assert.equal(evs.length, 2);
  assert.equal(evs[0].e, "birth");
  assert.equal(evs[1].e, "world");
  assert.equal(b.push('sus","t":3,"alive":0,"species":[]}\n')[0].e, "census");
});

test("species names are stable, varied and pronounceable", () => {
  const hashes = ["cae64d81", "98c43dfd", "24aa3498", "4fd909cf", "ccfd7ce9", "00000000", "ffffffff"];
  const names = hashes.map(speciesName);
  assert.deepEqual(names, hashes.map(speciesName), "same hash → same name");
  assert.ok(new Set(names).size >= 6, `names too similar: ${names}`);
  for (const n of names) {
    assert.match(n, /^[A-Z][a-zéè]+$/, n);
    assert.ok(n.length >= 4 && n.length <= 14, n);
  }
});

test("a species' appearance derives from its hash", () => {
  const a = speciesLook("cae64d81"), b = speciesLook("cae64d81"), c = speciesLook("98c43dfd");
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.ok(a.hue >= 0 && a.hue < 360 && a.spikes >= 3);
  assert.match(speciesColor("cae64d81", 0.5), /^hsla\(\d+, \d+%, \d+%, 0\.5\)$/);
});

test("decodeGenome decodes the aarch64 ancestor", () => {
  const g = decodeGenome("030104010401040104010401131111112b333134343434090c");
  assert.equal(g.length, 25);
  assert.equal(g[0].mnemonic, "ZERO");
  assert.equal(g[0].text, "r0 = 0");
  assert.equal(g[16].mnemonic, "ADDR");
  assert.equal(g[16].text, "r2 = address of the stomach");
  assert.equal(g[23].mnemonic, "SYSCALL");
  assert.equal(g[24].mnemonic, "FORK");
  assert.equal(decodeGenome("38")[0].text, "jump back 5");
});

test("formatAge", () => {
  assert.equal(formatAge(42000), "42 s");
  assert.equal(formatAge(3 * 60000 + 5000), "3 min 5 s");
  assert.equal(formatAge(2 * 3600000 + 60000), "2 h 1 min 0 s");
  assert.equal(formatAge(41 * 86400000 + 3 * 3600000 + 12 * 60000), "41 d 3 h 12 min");
});

// A small simulated world: two species, a takeover, deaths, an extinction.
function simulate() {
  const m = new WorldModel();
  const A = "aaaa0001", B = "bbbb0002", C = "cccc0003";
  m.apply({ e: "birth", t: 0, id: 1, p: 0, sp: A });
  for (let i = 2; i <= 20; i++) m.apply({ e: "birth", t: i * 10, id: i, p: 1, sp: i < 15 ? A : B });
  m.apply({ e: "census", t: 1000, alive: 20, species: [[A, 13, "0c11"], [B, 6, "0c6c"], [C, 1, "00"]] });
  m.apply({ e: "world", t: 1000, cap: 100, food_in: 500, eaten: 480, births: 20, syscalls: 9000 });
  m.apply({ e: "death", t: 1100, id: 3, cause: "segv", age: 77 });
  m.apply({ e: "death", t: 1150, id: 4, cause: "reaped", age: 9000 });
  m.apply({ e: "census", t: 2000, alive: 18, species: [[B, 12, "0c6c"], [A, 6, "0c11"]] });
  m.apply({ e: "census", t: 3000, alive: 15, species: [[B, 15, "0c6c"]] });
  m.apply({ e: "world", t: 3000, cap: 100, food_in: 900, eaten: 880, births: 140, syscalls: 20000 });
  return { m, A, B, C };
}

test("the model aggregates births, deaths and censuses", () => {
  const { m, A, B } = simulate();
  assert.equal(m.alive.size, 18);
  assert.equal(m.deaths.segv, 1);
  assert.equal(m.deaths.reaped, 1);
  assert.equal(m.census.length, 1);
  assert.equal(m.census[0].hash, B);
  assert.equal(m.species.get(A).peak, 13);
  assert.equal(m.world.births, 140);
  assert.equal(m.t, 3000);
  assert.match(m.headline(), /^This world has been alive for 3 s\. 15 creatures, 1 main species\.$/);
  const fx = m.takeEffects();
  assert.equal(fx.filter((f) => f.kind === "birth").length, 20);
  assert.deepEqual(fx.filter((f) => f.kind === "death").map((f) => f.cause), ["segv", "reaped"]);
  assert.equal(fx.find((f) => f.cause === "segv").sp, A, "the death finds the organism's species");
  assert.equal(m.takeEffects().length, 0);
});

// A longer world: a census every second, a rising species, short-lived variants.
function longWorld() {
  const m = new WorldModel();
  const A = "aaaa0001", B = "bbbb0002";
  const census = (t, list, n) => m.apply({ e: "census", t, alive: list.reduce((s, x) => s + x[1], 0), n: n ?? list.length, species: list.map(([h, c]) => [h, c, "0c", c * 10]) });
  for (let s = 1; s <= 30; s++) {
    const t = s * 1000;
    const b = s < 2 ? 0 : Math.min(40, 3 + (s - 2) * 3);         // B rises from 3 to 40
    const a = s < 21 ? 20 : 0;                                    // A disappears at 21 s
    const minors = s % 4 === 0 ? [[`cccc00${String(s).padStart(2, "0")}`, 1]] : [];   // a single-individual variant
    census(t, [[A, a], [B, b], ...minors].filter((x) => x[1] > 0).sort((x, y) => y[1] - x[1]));
  }
  return { m, A, B };
}

test("curated chronicle: species that matter, grouped variants, dominance with a margin", () => {
  const { m, A, B } = longWorld();
  const chron = [...m.chronicle].reverse();
  const nA = speciesName(A), nB = speciesName(B);
  const texts = chron.map((c) => c.text);
  assert.ok(texts.includes(`The ${nA} are the most numerous.`));
  assert.ok(texts.some((x) => x.startsWith(`New species: the ${nB}`)), texts.join(" | "));
  assert.ok(!texts.some((x) => x.startsWith(`New species: the ${nA}`)), "the founder is not a new species");
  assert.ok(texts.includes(`The ${nB} take over from the ${nA}.`), texts.join(" | "));
  assert.ok(texts.some((x) => /small variants appeared but failed to take hold/.test(x)), texts.join(" | "));
  assert.ok(texts.some((x) => x === `The ${nA} have died out, after reaching 20 members at their peak.`), texts.join(" | "));
  assert.ok(!texts.some((x) => /cccc00/.test(x) || texts.filter((y) => y.startsWith("New species")).length > 1), "no isolated variant announced");
  // spacing: two ordinary announcements are at least 5 s apart
  const normal = chron.filter((c) => !["big", "god", "season", "first"].includes(c.kind)).map((c) => c.t);
  for (let i = 1; i < normal.length; i++) assert.ok(normal[i] - normal[i - 1] >= RULES.normalGapMs, `announcements too close together: ${normal}`);
  // the takeover only happens after the margin holds for 5 s (B >= 24 from 9 s → 14 s at the earliest)
  const takeover = chron.find((c) => c.text.startsWith(`The ${nB} take over`));
  assert.ok(takeover.t >= 14000, `takeover too early: ${takeover.t}`);
  assert.equal(takeover.sp, B, "the announcement carries the species, to highlight it when it is followed");
});

test("a species that does not hold 5 individuals for 3 s is not announced", () => {
  const m = new WorldModel();
  m.apply({ e: "census", t: 1000, alive: 20, species: [["aaaa0001", 20, "0c"]] });
  m.apply({ e: "census", t: 2000, alive: 26, species: [["aaaa0001", 20, "0c"], ["eeee0005", 6, "0c6c"]] });
  m.apply({ e: "census", t: 3000, alive: 26, species: [["aaaa0001", 20, "0c"], ["eeee0005", 6, "0c6c"]] });
  m.apply({ e: "census", t: 4000, alive: 22, species: [["aaaa0001", 20, "0c"], ["eeee0005", 2, "0c6c"]] });
  assert.ok(!m.chronicle.some((c) => c.kind === "species"));
});

test("major events always get through, in plain words", () => {
  const m = new WorldModel();
  m.apply({ e: "census", t: 1000, alive: 20, species: [["aaaa0001", 20, "0c"]] });
  m.apply({ e: "season", t: 1100, name: "famine" });
  m.apply({ e: "god", t: 1200, act: "meteor" });
  const texts = m.chronicle.map((c) => c.text);
  assert.ok(texts.includes("Famine begins: food is getting scarce."));
  assert.ok(texts.includes("A meteorite strikes: most creatures die on the spot."));
  assert.equal(m.season.label, "Famine");
  assert.deepEqual(m.takeEffects().map((e) => e.kind), ["season", "god"]);
  m.apply({ e: "death", t: 1300, id: 9, cause: "meteor", age: 5 });
  assert.equal(m.deaths.meteor, 1);
});

test("food share and following a species", () => {
  const { m, B } = longWorld();
  assert.ok(Math.abs(m.foodShare.get(B) - 1) < 1e-9, "B eats everything at the end");
  const f = m.follow(B);
  assert.equal(f.name, speciesName(B));
  assert.equal(f.count, 40);
  assert.equal(f.peak, 40);
  assert.ok(f.dominant);
  assert.equal(f.series.length, m.history.length);
  assert.match(m.dominanceSentence(), new RegExp(`^The ${speciesName(B)} have been the most numerous for .+: \\d+% of all creatures\\.$`));
});

test("the map: proportional areas, stable layout, clicking a territory", () => {
  const census = [{ hash: "a", name: "A", count: 30 }, { hash: "b", name: "B", count: 10 }];
  const r = territories(census, 400, 200, { gap: 0 });
  const area = (k) => { const x = r.find((z) => z.key === k); return x.w * x.h; };
  assert.equal(r.length, 2);
  assert.ok(Math.abs(area("a") / area("b") - 3) < 1e-6);
  assert.ok(Math.abs(area("a") + area("b") - 80000) < 1e-6);
  const many = Array.from({ length: 12 }, (_, i) => ({ hash: `s${i}`, name: `S${i}`, count: 12 - i }));
  const r2 = territories(many, 600, 400, { max: 8 });
  assert.equal(r2.length, 9, "8 species + \"others\"");
  assert.equal(r2.filter((z) => z.key === "others").length, 1);
  for (const z of r2) assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= 600 + 1e-6 && z.y + z.h <= 400 + 1e-6, "everything fits in the map");
  const order = (k) => ({ a: 0, b: 1 })[k] ?? 9;
  const r3 = territories([{ hash: "b", name: "B", count: 10 }, { hash: "a", name: "A", count: 30 }], 400, 200, { gap: 0 }, order);
  assert.equal(r3[0].key, "a", "the stable order does not depend on the current ranking");
  assert.equal(hitTerritory(r, 10, 10)?.key, "a");
  assert.equal(hitTerritory(r, 395, 190)?.key, "b");
  assert.equal(hitTerritory(r, 500, 500), null);
});

test("the \"who rules\" chart series", () => {
  const { m, A, B } = longWorld();
  const s = streamSeries(m.history, 8);
  assert.deepEqual(s.keys.slice(0, 2), [B, A]);
  assert.equal(s.rows.length, m.history.length);
  const last = s.rows.at(-1);
  assert.equal(last.vals[s.keys.indexOf(B)], 40);
  assert.equal(last.vals[s.keys.indexOf(A)], 0);
});

test("the raw stream is bounded", () => {
  const m = new WorldModel({ maxRaw: 5 });
  for (let i = 0; i < 20; i++) m.apply({ e: "world", t: i, births: i });
  assert.equal(m.raw.length, 5);
  assert.equal(m.raw[0].t, 19);
});

test("truncated census: species total, real population, no false extinction", () => {
  const m = new WorldModel();
  const sp = (k) => Array.from({ length: k }, (_, i) => [String(i).padStart(8, "a"), 20 - i, "0c"]);
  m.apply({ e: "census", t: 1000, alive: 300, n: 30, species: sp(12) });
  assert.match(m.headline(), /300 creatures, 12 main species/);
  assert.equal(m.speciesTotal, 30, "the full total stays available, under the hood");
  // Species #12 drops out of the top 12 but still exists: no extinction announced.
  m.apply({ e: "census", t: 2000, alive: 300, n: 30, species: sp(11) });
  assert.ok(!m.chronicle.some((c) => /have died out/.test(c.text)));
  // Complete census: the disappearance is a real extinction.
  m.apply({ e: "census", t: 3000, alive: 100, n: 5, species: sp(5) });
  m.apply({ e: "world", t: 9000, births: 0 });   // ordinary announcements are 5 s apart
  assert.ok(m.chronicle.some((c) => /6 species die out at once/.test(c.text)), m.chronicle.map((c) => c.text).join(" | "));
});

// --- Second pass: feedback from screenshots in a real browser ---

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

function checkPartition(cells, w, h, margin, label) {
  for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
    assert.ok(overlap(cells[i], cells[j]) < 1e-9, `${label}: ${cells[i].key} and ${cells[j].key} overlap`);
    assert.ok(overlap(cells[i].cell, cells[j].cell) < 1e-6, `${label}: cells ${cells[i].key}/${cells[j].key} overlap`);
  }
  const sum = cells.reduce((a, c) => a + c.cell.w * c.cell.h, 0);
  assert.ok(Math.abs(sum - (w - 2 * margin) * (h - 2 * margin)) < 1e-6, `${label}: the sum of the areas covers exactly the map (${sum})`);
  for (const c of cells) {
    assert.ok(c.x >= margin - 1e-9 && c.y >= margin - 1e-9 && c.x + c.w <= w - margin + 1e-9 && c.y + c.h <= h - margin + 1e-9, `${label}: ${c.key} spills over the margin`);
    assert.ok(c.x >= c.cell.x - 1e-9 && c.x + c.w <= c.cell.x + c.cell.w + 1e-9, `${label}: ${c.key} goes outside its cell`);
  }
}

test("the map is a strict partition, even mid-animation", () => {
  const W = 870, H = 430, M = 8, opts = { gap: 6, margin: M };
  const order = (k) => (k === "others" ? 1e9 : Number(k.slice(1)));
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let round = 0; round < 25; round++) {
    const n = 1 + Math.floor(rnd() * 9);
    const from = Array.from({ length: n }, (_, i) => ({ key: i === n - 1 && n > 3 ? "others" : `s${i}`, value: rnd() < 0.2 ? 0.01 + rnd() * 0.3 : 1 + rnd() * 40 }));
    const to = from.map((it) => ({ ...it, value: rnd() < 0.25 ? 0 : 1 + rnd() * 40 }));
    for (let s = 0; s <= 20; s++) {                      // values slide from "from" to "to", as in the page
      const items = from.map((it, i) => ({ key: it.key, value: it.value + (to[i].value - it.value) * (s / 20) }));
      const cells = partition(items, W, H, opts, order);
      if (items.every((it) => it.value <= 0)) { assert.equal(cells.length, 0, "empty world: no cells"); continue; }
      checkPartition(cells, W, H, M, `round ${round}, step ${s}`);
    }
  }
});

test("the map border is never covered: a click there shows help", () => {
  const cells = partition([{ key: "a", value: 5 }, { key: "b", value: 3 }], 400, 300, { gap: 6, margin: 8 });
  assert.equal(hitTerritory(cells, 4, 150), null);
  assert.equal(hitTerritory(cells, 396, 4), null);
  assert.ok(hitTerritory(cells, 100, 150));
});

test("the headline counts main species (>= 3 members), not momentary variants", () => {
  const m = new WorldModel();
  m.apply({ e: "census", t: 1000, alive: 90, n: 38, species: [["aaaa0001", 40, "0c"], ["aaaa0002", 30, "0c"], ["aaaa0003", 3, "0c"], ["aaaa0004", 2, "0c"], ["aaaa0005", 1, "0c"]] });
  assert.match(m.headline(), /90 creatures, 3 main species\.$/);
  assert.equal(m.mainSpecies(), 3);
  assert.equal(m.speciesTotal, 38);
});

test("\"dominant species\" reflects the present; the margin only applies to the chronicle", () => {
  const m = new WorldModel();
  const A = "bbbb0001", B = "bbbb0002";
  m.apply({ e: "census", t: 1000, alive: 20, n: 2, species: [[A, 12, "0c"], [B, 8, "0c"]] });
  m.apply({ e: "census", t: 2000, alive: 22, n: 2, species: [[B, 12, "0c"], [A, 10, "0c"]] }); // B moves ahead, without the 20% margin
  assert.equal(m.follow(B).dominant, true, "the most numerous right now is called dominant");
  assert.equal(m.follow(A).dominant, false, "the former one no longer is, even if the chronicle has not announced it yet");
  assert.equal(m.dominant, A, "the chronicle, on the other hand, waits for the margin");
  assert.match(m.dominanceSentence(), new RegExp(`^The ${speciesName(B)} have been the most numerous`));
});
