// keepalive — the page's pure logic (no dependency on the browser or on Unkernel).
// Tested by `node --test web/model.test.js`.

// ---------------------------------------------------------------------------
// Reading the stream: "EV {json}" lines mixed in with other output.

/** Parses one line; returns the event, or null if it is not one. */
export function parseEV(line) {
  const l = line.replace(/\r$/, "");
  if (!l.startsWith("EV ")) return null;
  try {
    const ev = JSON.parse(l.slice(3));
    return ev && typeof ev === "object" && typeof ev.e === "string" ? ev : null;
  } catch {
    return null;
  }
}

/** Accumulates chunks of text and returns the events of complete lines. */
export class LineBuffer {
  constructor() { this.rest = ""; }
  push(text) {
    const parts = (this.rest + text).split("\n");
    this.rest = parts.pop();
    if (this.rest.length > 65536) this.rest = ""; // runaway line: drop it
    const out = [];
    for (const p of parts) { const ev = parseEV(p); if (ev) out.push(ev); }
    return out;
  }
}

// ---------------------------------------------------------------------------
// A species' visual identity, derived from its hash (stable, deterministic).

function hashToInt(hash) {
  const n = parseInt(String(hash).slice(0, 8), 16);
  return Number.isFinite(n) ? n >>> 0 : 0;
}

/** Small deterministic pseudo-random generator (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ONSETS = ["b", "br", "c", "d", "dr", "f", "g", "gl", "k", "l", "m", "n", "p", "pr", "qu", "r", "s", "st", "t", "tr", "v", "z"];
const VOWELS = ["a", "e", "i", "o", "u", "ou", "ai", "é", "y"];
const CODAS = ["", "", "", "n", "r", "s", "l", "x", "m"];
const ENDINGS = ["ix", "on", "a", "é", "us", "ine", "or", "is", "ane", "o"];

/** A stable, pronounceable species name: "Velorix", "Tumbalé"... */
export function speciesName(hash) {
  const r = rng(hashToInt(hash) ^ 0x9e3779b9);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const syllables = 1 + Math.floor(r() * 2); // 1 or 2 syllables + an ending
  let name = "";
  for (let i = 0; i < syllables; i++) name += pick(ONSETS) + pick(VOWELS) + (i === syllables - 1 ? "" : pick(CODAS));
  name += pick(ONSETS.filter((o) => o.length === 1)) + pick(ENDINGS);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A species' color and shape. */
export function speciesLook(hash) {
  const r = rng(hashToInt(hash));
  return {
    hue: Math.floor(r() * 360),
    sat: 55 + Math.floor(r() * 30),
    light: 52 + Math.floor(r() * 14),
    spikes: 3 + Math.floor(r() * 6),      // number of lobes
    wobble: 0.15 + r() * 0.35,            // depth of the lobes
    size: 5 + r() * 4,                    // base radius (px)
    eyes: r() < 0.6 ? 2 : 1,
  };
}

export function speciesColor(hash, alpha = 1) {
  const l = speciesLook(hash);
  return `hsla(${l.hue}, ${l.sat}%, ${l.light}%, ${alpha})`;
}

// ---------------------------------------------------------------------------
// Genome decoding (instruction set from proto/README.md).

const OPS = [
  ["NOP", () => "does nothing"],
  ["INC", (r) => `r${r} += 1`],
  ["DEC", (r) => `r${r} -= 1`],
  ["ZERO", (r) => `r${r} = 0`],
  ["SHL", (r) => `r${r} <<= 1`],
  ["MOV", (r) => `r${r} = r0`],
  ["ADD", (r) => `r0 += r${r}`],
  ["SKIPZ", (r) => `skip the next one if r${r} = 0`],
  ["JMPB", (r, x) => `jump back ${x + 2}`],
  ["SYSCALL", () => "raw system call: r0 = syscall(r0 % 512, r1, r2, r3)"],
  ["LOAD", (r) => `r${r} = memory[r1] (may segfault)`],
  ["ADDR", (r, x, b) => `r${r} = address of the ${(b >> 6) ? "genome" : "stomach"}`],
  ["FORK", () => "reproduces (costs 32 energy)"],
  ["DUP", (r) => `r1 = r${r}`],
  ["NOT", (r) => `r${r} = ~r${r}`],
  ["NOP2", () => "does nothing"],
];

/** Decodes a hexadecimal genome into readable instructions. */
export function decodeGenome(hex) {
  const clean = String(hex || "").replace(/[^0-9a-f]/gi, "");
  const out = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const b = parseInt(clean.slice(i, i + 2), 16);
    const op = b & 15, r = (b >> 4) & 3, x = b >> 4;
    const [mn, desc] = OPS[op];
    out.push({ pos: i / 2, byte: clean.slice(i, i + 2).toLowerCase(), op, mnemonic: mn, text: desc(r, x, b) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The world model: aggregates events and writes the chronicle.

/** "a Velorix", "an Ozine". */
function withArticle(name) { return `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`; }

const DEATH_WORDS = { segv: "segfault", ill: "illegal instruction", reaped: "old age", meteor: "meteorite", other: "unknown cause" };

export function formatAge(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d} d ${h} h ${m} min`;
  if (h) return `${h} h ${m} min ${sec} s`;
  if (m) return `${m} min ${sec} s`;
  return `${sec} s`;
}

// ---------------------------------------------------------------------------
// The world model: aggregates the event stream and tells the story.
//
// The chronicle is curated: a species is only announced if it really matters
// (>= 5 individuals for >= 3 s), short-lived variants are grouped together,
// the dominant species only changes with a margin, and ordinary announcements
// are at least 5 s apart. Major events always get through.

export const SEASON_WORDS = {
  // keys are the season names sent by the engine (proto/world.c)
  abondance: { label: "Plenty", text: "The season of plenty begins: food rains down." },
  famine: { label: "Famine", text: "Famine begins: food is getting scarce." },
  cherte: { label: "Hard times", text: "Hard times: having children costs twice as much energy." },
  mutagene: { label: "Strange", text: "A strange season: copies make many more mistakes. Expect new species." },
};
export const GOD_WORDS = {
  meteor: "A meteorite strikes: most creatures die on the spot.",
  feast: "A feast falls from the sky: food is multiplied by five for 10 seconds.",
  famine: "A famine strikes: food is divided by five for 10 seconds.",
};
const BIG_KINDS = new Set(["big", "god", "season", "first"]);
export const RULES = {
  announceMin: 5, announceShare: 0.08, announceHoldMs: 3000,   // a species matters: >= 5 individuals and >= 8% of the world, for >= 3 s
  minorEveryMs: 20000,                       // minor variants are grouped together
  dominanceMargin: 1.2, dominanceHoldMs: 5000,
  normalGapMs: 5000, staleMs: 15000,         // at most one ordinary announcement every 5 s; stale after 15 s
  historyMax: 600,                           // censuses kept (10 min at 1/s)
  mainMin: 3,                                // a "main" species has at least 3 members (headline)
};

export class WorldModel {
  constructor({ maxRaw = 200, maxChronicle = 60 } = {}) {
    this.t = 0;
    this.alive = new Map();        // id → { sp, born }
    this.species = new Map();      // hash → { name, count, genome, firstSeen, peak, peakAt, announced, … }
    this.census = [];              // latest census: [{ hash, count, genome, name, ate }]
    this.history = [];             // [{ t, alive, top: [[hash, count], …] }]
    this.world = { cap: 0, food_in: 0, eaten: 0, births: 0, syscalls: 0, dropped: 0 };
    this.deaths = { segv: 0, ill: 0, reaped: 0, meteor: 0, other: 0 };
    this.raw = [];
    this.chronicle = [];           // { t, text, kind, sp? }
    this.queue = [];               // ordinary announcements waiting
    this.lastNormal = -Infinity;
    this.effects = [];             // to be consumed by the display
    this.maxRaw = maxRaw; this.maxChronicle = maxChronicle;
    this.dominant = null; this.dominantSince = 0; this.leader = null; this.leaderSince = 0; this.challenger = null; this.challengerSince = 0;
    this.milestones = [100, 1000, 10000, 100000, 1000000];
    this.firsts = new Set();
    this.minorNew = new Set(); this.lastMinorFlush = 0;
    this.season = null;
    this.foodShare = new Map();    // hash → share of the food eaten at the latest census (0..1)
  }

  say(text, kind = "info", sp = null) {
    const item = { t: this.t, text, kind, sp };
    if (BIG_KINDS.has(kind)) this.push(item);
    else { this.queue.push(item); if (this.queue.length > 4) this.queue.shift(); this.flushQueue(); }
  }
  push(item) {
    item.t = this.t;
    this.chronicle.unshift(item);
    if (this.chronicle.length > this.maxChronicle) this.chronicle.length = this.maxChronicle;
  }
  flushQueue() {
    // news that waited more than 15 s is no longer news: drop it
    this.queue = this.queue.filter((q) => this.t - q.t <= RULES.staleMs);
    while (this.queue.length && this.t - this.lastNormal >= RULES.normalGapMs) {
      this.push(this.queue.shift()); this.lastNormal = this.t;
    }
  }

  speciesEntry(hash) {
    let s = this.species.get(hash);
    if (!s) {
      s = { name: speciesName(hash), count: 0, genome: "", firstSeen: this.t, peak: 0, peakAt: 0, announced: false, aboveSince: null };
      this.species.set(hash, s);
    }
    return s;
  }

  apply(ev) {
    if (typeof ev.t === "number" && ev.t > this.t) this.t = ev.t;
    this.raw.unshift(ev);
    if (this.raw.length > this.maxRaw) this.raw.length = this.maxRaw;
    switch (ev.e) {
      case "birth": this.onBirth(ev); break;
      case "death": this.onDeath(ev); break;
      case "census": this.onCensus(ev); break;
      case "world": this.onWorld(ev); break;
      case "season": this.onSeason(ev); break;
      case "god": this.onGod(ev); break;
    }
    this.flushQueue();
  }

  onBirth(ev) {
    this.alive.set(ev.id, { sp: ev.sp, born: ev.t });
    this.effects.push({ kind: "birth", id: ev.id, sp: ev.sp, parent: ev.p });
    if (!this.firsts.has("birth")) { this.firsts.add("birth"); this.say("The world wakes up: the first creature has just been born.", "big"); }
  }

  onDeath(ev) {
    const who = this.alive.get(ev.id);
    this.alive.delete(ev.id);
    const cause = DEATH_WORDS[ev.cause] ? ev.cause : "other";
    this.deaths[cause]++;
    this.effects.push({ kind: "death", id: ev.id, sp: who?.sp, cause });
    if (cause === "segv" && !this.firsts.has("segv")) {
      this.firsts.add("segv");
      const name = who?.sp ? withArticle(this.speciesEntry(who.sp).name) : "a creature";
      this.say(`First fatal accident: ${name} touched something forbidden.`, "first", who?.sp ?? null);
    }
    if (cause === "ill" && !this.firsts.has("ill")) { this.firsts.add("ill"); this.say("A creature got tangled up in its own instructions, and died of it.", "first"); }
  }

  onWorld(ev) {
    const prevBirths = this.world.births;
    Object.assign(this.world, ev);
    for (const m of this.milestones) {
      if (prevBirths < m && ev.births >= m) this.say(`${m.toLocaleString("en-US")} births since the world began.`, "milestone");
    }
  }

  onSeason(ev) {
    const w = SEASON_WORDS[ev.name];
    this.season = { name: ev.name, label: w?.label ?? ev.name, since: ev.t };
    this.say(w?.text ?? `New season: ${ev.name}.`, "season");
    this.effects.push({ kind: "season", name: ev.name });
  }

  onGod(ev) {
    this.say(GOD_WORDS[ev.act] ?? `The gods intervene (${ev.act}).`, "god");
    this.effects.push({ kind: "god", act: ev.act });
  }

  onCensus(ev) {
    const list = (ev.species || []).map(([hash, count, genome, ate]) => {
      const s = this.speciesEntry(hash);
      if (genome) s.genome = genome;
      s.count = count;
      if (count > s.peak) { s.peak = count; s.peakAt = this.t; }
      return { hash, count, genome: s.genome, name: s.name, ate: Number.isFinite(ate) ? ate : null };
    });
    this.censusAlive = Number.isFinite(ev.alive) ? ev.alive : null;
    this.speciesTotal = Number.isFinite(ev.n) ? ev.n : list.length;
    const complete = Number.isFinite(ev.n) ? ev.n <= list.length : list.length < 12;
    const before = new Set(this.census.map((c) => c.hash));
    const now = new Set(list.map((c) => c.hash));

    // Food share (if the engine provides it)
    const totalAte = list.reduce((a, c) => a + (c.ate ?? 0), 0);
    this.foodShare = new Map(totalAte > 0 ? list.map((c) => [c.hash, (c.ate ?? 0) / totalAte]) : []);

    // Species that really matter: >= 5 individuals for >= 3 s
    const alivePop = this.censusAlive ?? list.reduce((a, c) => a + c.count, 0);
    const bar = Math.max(RULES.announceMin, Math.ceil(RULES.announceShare * alivePop));
    for (const c of list) {
      const s = this.species.get(c.hash);
      if (!this.history.length && c.count >= RULES.announceMin) s.announced = true;   // founders are not "new"
      if (!before.has(c.hash) && !s.announced && this.history.length) this.minorNew.add(c.hash);
      if (c.count >= bar) { if (s.aboveSince == null) s.aboveSince = this.t; }
      else s.aboveSince = null;
      if (!s.announced && s.aboveSince != null && this.t - s.aboveSince >= RULES.announceHoldMs) {
        s.announced = true; this.minorNew.delete(c.hash);
        if (this.history.length) this.say(`New species: the ${c.name}, born from a small copying error, already have ${c.count} members.`, "species", c.hash);
      }
    }
    // Short-lived variants, grouped together
    if (this.t - this.lastMinorFlush >= RULES.minorEveryMs) {
      const n = [...this.minorNew].filter((h) => !this.species.get(h)?.announced).length;
      if (n > 0) this.say(`${n} small variant${n === 1 ? "" : "s"} appeared but failed to take hold.`, "minor");
      this.minorNew.clear(); this.lastMinorFlush = this.t;
    }
    // Extinction: only for a species that mattered, and only if the list is complete
    const gone = [];
    for (const h of complete ? before : []) {
      if (!now.has(h)) {
        const s = this.species.get(h);
        if (s && s.announced && !s.extinct) { s.extinct = true; gone.push([h, s]); }
      }
    }
    if (gone.length === 1) this.say(`The ${gone[0][1].name} have died out, after reaching ${gone[0][1].peak} members at their peak.`, "death", gone[0][0]);
    else if (gone.length > 1) {
      const names = gone.map(([, s]) => s.name);
      this.say(`${gone.length} species die out at once: the ${names.slice(0, -1).join(", the ")} and the ${names.at(-1)}.`, "death");
    }
    for (const h of now) { const s = this.species.get(h); if (s) s.extinct = false; }

    // Dominance, with a margin to avoid a burst of announcements
    const top = list[0];
    const domCount = this.dominant ? (list.find((c) => c.hash === this.dominant)?.count ?? 0) : 0;
    if (top && !this.dominant && top.count >= RULES.announceMin) {
      this.dominant = top.hash; this.dominantSince = this.t;
      this.say(`The ${top.name} are the most numerous.`, "dominant", top.hash);
    } else if (top && this.dominant && top.hash !== this.dominant && top.count >= Math.max(RULES.announceMin, domCount * RULES.dominanceMargin)) {
      if (this.challenger !== top.hash) { this.challenger = top.hash; this.challengerSince = this.t; }
      else if (this.t - this.challengerSince >= RULES.dominanceHoldMs) {
        const prev = this.species.get(this.dominant)?.name;
        this.dominant = top.hash; this.dominantSince = this.t; this.challenger = null;
        this.say(`The ${top.name} take over from the ${prev}.`, "dominant", top.hash);
      }
    } else this.challenger = null;
    // What the page shows: the most numerous RIGHT NOW (the margin only applies to the chronicle)
    if (top) {
      const lc = list.find((c) => c.hash === this.leader)?.count ?? -1;
      if (this.leader !== top.hash && top.count > lc) { this.leader = top.hash; this.leaderSince = this.t; }
    } else this.leader = null;

    this.census = list;
    this.history.push({ t: this.t, alive: this.censusAlive ?? list.reduce((a, c) => a + c.count, 0), top: list.map((c) => [c.hash, c.count]) });
    if (this.history.length > RULES.historyMax) this.history.shift();
  }

  /** The "wow" sentence at the top of the page: species that matter (>= 3 members), not momentary variants. */
  headline() {
    const pop = this.censusAlive ?? (this.census.length ? this.census.reduce((a, c) => a + c.count, 0) : this.alive.size);
    const k = this.mainSpecies();
    return `This world has been alive for ${formatAge(this.t)}. ${pop} creature${pop === 1 ? "" : "s"}, ${k} main species.`;
  }

  /** Number of species with at least `min` members (the full total stays in speciesTotal, under the hood). */
  mainSpecies(min = RULES.mainMin) { return this.census.filter((c) => c.count >= min).length; }

  /** The sentence that explains the "who rules" chart. */
  dominanceSentence() {
    const d = this.leader && this.species.get(this.leader);
    if (!d) return "No species dominates yet.";
    const pop = this.censusAlive || 1;
    const pct = Math.round((d.count / pop) * 100);
    return `The ${d.name} have been the most numerous for ${formatAge(Math.max(0, this.t - this.leaderSince))}: ${pct}% of all creatures.`;
  }

  /** What we know about a followed species. */
  follow(hash) {
    const s = this.species.get(hash);
    if (!s) return null;
    const series = this.history.map((h) => [h.t, h.top.find((x) => x[0] === hash)?.[1] ?? 0]);
    return {
      hash, name: s.name, count: s.extinct ? 0 : s.count, peak: s.peak, peakAt: s.peakAt, age: this.t - s.firstSeen,
      extinct: !!s.extinct, share: this.foodShare.get(hash) ?? null, dominant: this.leader === hash, series,
    };
  }

  takeEffects() { const e = this.effects; this.effects = []; return e; }
}

// ---------------------------------------------------------------------------
// The map: each important species has a territory whose area follows its
// population. Stable binary split (in order of species arrival), so that
// borders move smoothly instead of jumping.

/** The map items: the top `max` species + "others". */
export function territoryItems(census, max = 8) {
  const items = census.filter((c) => c.count > 0).slice(0, max).map((c) => ({ key: c.hash, name: c.name, value: c.count }));
  const rest = census.slice(max).reduce((a, c) => a + c.count, 0);
  if (rest > 0) items.push({ key: "others", name: "Other species", value: rest });
  return items;
}

/**
 * Strict partition of a rectangle: each item gets a cell whose area is
 * proportional to its value, with no overlap at all. `margin` leaves a border
 * that is never covered (the "empty" space where a click shows help);
 * `gap` separates the cells. Called on every frame with animated values,
 * it moves the borders of a single partition instead of sliding
 * independent rectangles around.
 */
export function partition(items, w, h, { gap = 6, margin = 0 } = {}, order = null) {
  const list = items.filter((it) => it.value > 0);
  const W0 = w - 2 * margin, H0 = h - 2 * margin;
  if (!list.length || W0 <= 0 || H0 <= 0) return [];
  if (order) list.sort((a, b) => (order(a.key) - order(b.key)) || (a.key < b.key ? -1 : 1));
  const out = [];
  (function split(l, x, y, ww, hh) {
    if (l.length === 1) {
      const gx = Math.min(gap / 2, ww / 2), gy = Math.min(gap / 2, hh / 2);   // a cell thinner than the gap stays inside it
      out.push({ ...l[0], cell: { x, y, w: ww, h: hh }, x: x + gx, y: y + gy, w: Math.max(0, ww - gap), h: Math.max(0, hh - gap) });
      return;
    }
    const total = l.reduce((a, it) => a + it.value, 0);
    let acc = 0, k = 1, best = Infinity;
    for (let i = 0; i < l.length - 1; i++) {          // the cut that best balances the two halves
      acc += l[i].value;
      const d = Math.abs(total / 2 - acc);
      if (d < best) { best = d; k = i + 1; }
    }
    const a = l.slice(0, k), b = l.slice(k);
    const fa = a.reduce((s, it) => s + it.value, 0) / total;
    if (ww >= hh) { split(a, x, y, ww * fa, hh); split(b, x + ww * fa, y, ww * (1 - fa), hh); }
    else { split(a, x, y, ww, hh * fa); split(b, x, y + hh * fa, ww, hh * (1 - fa)); }
  })(list, margin, margin, W0, H0);
  return out;
}

export function territories(census, w, h, { max = 8, gap = 6, margin = 0 } = {}, order = null) {
  return partition(territoryItems(census, max), w, h, { gap, margin }, order);
}

/** The territory under a point (or null). */
export function hitTerritory(regions, x, y) {
  return regions.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) ?? null;
}

/** Series for the "who rules" chart: the species that have been in the top `max`. */
export function streamSeries(history, max = 8) {
  const score = new Map();
  for (const h of history) for (const [k, c] of h.top) score.set(k, Math.max(score.get(k) ?? 0, c));
  const keys = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map((e) => e[0]);
  const rows = history.map((h) => {
    const m = new Map(h.top);
    const vals = keys.map((k) => m.get(k) ?? 0);
    const other = Math.max(0, h.alive - vals.reduce((a, v) => a + v, 0));
    return { t: h.t, vals, other, total: h.alive };
  });
  return { keys, rows };
}
