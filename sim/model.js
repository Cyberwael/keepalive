// keepalive — simulation of the carrier protocol (phase 2).
// No dependencies, no network: a world is passed from carrier to carrier,
// time step = 1 second. All assumptions are in DEFAULTS.

export const MiB = 1024 * 1024;

export const DEFAULTS = {
  days: 30,
  seed: 1,
  // Human visitors
  humansPerDay: 20,            // arrivals per day (Poisson)
  peak: null,                  // { day: 0, count: 500, hours: 6 }: a burst of arrivals, then nothing
  stopArrivalsAfterPeak: false,
  returnProb: 0.3,             // share of arrivals who are returning visitors
  sessionMedianMin: 6,         // session length: log-normal
  sessionSigma: 1.2,
  longTabProb: 0.1,            // tabs left open for a long time
  longTabMedianMin: 180,
  humanUpMbps: [5, 20],        // upload bandwidth, drawn uniformly
  humanDownMbps: [20, 100],
  // 24/7 server
  server: false,
  serverUpMbps: 100,
  serverDownMbps: 100,
  // World and snapshots (phase 0 measurements: 41 MiB, freeze 0.9 s, resume 1.1 s)
  snapshotMiB: 41,
  compression: 0.5,            // ASSUMPTION: compressed size / raw size
  deltaPerMin: 0.05,           // ASSUMPTION: share of the snapshot that changes per minute of life
  freezeS: 0.9,
  restoreS: 1.1,
  latencyS: 0.15,
  // Protocol
  leaseMin: 30,                // lease of the primary carrier
  backups: 2,                  // target number of backup carriers
  syncS: 30,                   // interval between snapshots sent to backups
  heartbeatS: 5,
  timeoutS: 20,                // delay before declaring the primary gone
  splitProb: 0.02,             // probability that an election after a disappearance causes a schism
  resurrection: true,          // a visitor who comes back with a seed can resurrect the world
  serverYields: true,          // a server gives up its place as soon as a human is present
};

// Reproducible pseudo-random generator (mulberry32)
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function simulate(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const R = rng(o.seed);
  const gauss = () => Math.sqrt(-2 * Math.log(R() || 1e-12)) * Math.cos(2 * Math.PI * R());
  const uni = ([a, b]) => a + (b - a) * R();
  const T = Math.round(o.days * 86400);
  const fullBytes = o.snapshotMiB * MiB * o.compression;

  let nextId = 1;
  const peers = new Map();          // id -> online peer
  const pool = [];                  // past visitors (for returns)
  const seeds = new Map();          // id -> world age (s) when the peer kept its seed
  const ev = [];                    // event log for tests
  const m = {
    deaths: 0, resurrections: 0, schisms: 0, handoffs: 0, elections: 0,
    humanAge: 0, machineAge: 0, downtime: 0, gaps: 0, amnesia: 0,
    maxTenure: 0, uploadedBytes: 0, arrivals: 0, violations: 0, pauseS: 0,
    firstBirth: null, lastDeath: null, aliveAtEnd: false,
  };

  // World state
  let world = null;                 // { age, primary, since, pausedUntil }
  let gapStart = null;              // start of the period with no carrier (world alive but paused)
  let partitionUntil = -1;          // during a schism, two peers believe they are primary

  function makePeer(t, kind, returning) {
    const id = returning ?? nextId++;
    const human = kind === "human";
    let dur = Infinity;
    if (human) {
      const long = R() < o.longTabProb;
      const med = (long ? o.longTabMedianMin : o.sessionMedianMin) * 60;
      dur = Math.max(20, med * Math.exp(o.sessionSigma * gauss()));
    }
    return {
      id, kind, human,
      up: human ? uni(o.humanUpMbps) : o.serverUpMbps,
      down: human ? uni(o.humanDownMbps) : o.serverDownMbps,
      leaveAt: t + dur,
      snapAge: null,                // world age of the snapshot held
      snapAt: null,                 // time received
      backup: false,
      believesPrimary: false,       // what the peer believes about itself (to check the invariant)
    };
  }

  const transferS = (bytes, src, dst) => o.latencyS + (bytes * 8) / (Math.min(src.up, dst.down) * 1e6);

  function rankCandidates(exclude) {
    // Preference: human > server, then freshest snapshot, then best bandwidth
    return [...peers.values()]
      .filter((p) => p.id !== exclude)
      .sort((a, b) => (b.human - a.human) || ((b.snapAge ?? -1) - (a.snapAge ?? -1)) || (b.up - a.up));
  }

  function chooseBackups() {
    if (!world) return;
    const want = [...peers.values()].filter((p) => p.id !== world.primary)
      .sort((a, b) => ((b.snapAge !== null) - (a.snapAge !== null)) || (b.up - a.up))
      .slice(0, o.backups);
    for (const p of peers.values()) p.backup = false;
    for (const p of want) p.backup = true;
  }
  const backupCount = () => [...peers.values()].filter((p) => p.backup).length;
  function setPrimary(p) {
    for (const q of peers.values()) if (q.id !== p.id && !(q.believesPrimary && partitionUntil > 0 && q.partition)) q.believesPrimary = false;
    p.believesPrimary = true; p.backup = false;
  }

  function birth(t, p, age = 0) {
    world = { age, primary: p.id, since: t, pausedUntil: t + o.restoreS };
    setPrimary(p);
    if (m.firstBirth === null) m.firstBirth = t;
    p.snapAge = age; p.snapAt = t;
    ev.push({ t, e: age === 0 ? "birth" : "resurrect", id: p.id });
    chooseBackups();
  }

  function die(t, why) {
    m.deaths++; m.lastDeath = t;
    ev.push({ t, e: "death", why });
    if (gapStart !== null) { m.downtime += t - gapStart; gapStart = null; }
    world = null;
  }

  // The primary vanished abruptly: election among the backups after a timeout.
  function elect(t) {
    m.elections++;
    const cands = [...peers.values()].filter((p) => p.snapAge !== null).sort((a, b) => b.snapAge - a.snapAge || a.id - b.id);
    if (cands.length === 0) return die(t, "no carriers left");
    const winner = cands[0];
    m.amnesia += Math.max(0, world.age - winner.snapAge);
    world.age = winner.snapAge;
    if (cands.length > 1 && R() < o.splitProb) {
      // Two backups each take over the world: a schism. We follow the branch
      // with the most support; the other becomes a separate world (counted).
      m.schisms++;
      const other = cands[1];
      other.believesPrimary = true; other.partition = true;
      partitionUntil = t + 60;     // the partition lasts one minute, then the minority branch goes off on its own
      ev.push({ t, e: "schism", a: winner.id, b: other.id, partition: true });
    }
    world.primary = winner.id; world.since = t; world.pausedUntil = t + o.restoreS;
    setPrimary(winner);
    ev.push({ t, e: "elected", id: winner.id });
    chooseBackups();
  }

  // Handoff when the lease expires: freeze, transfer, resume.
  function handoff(t, from) {
    const to = rankCandidates(from.id).find((p) => p.human) ?? rankCandidates(from.id)[0];
    if (!to) return false;
    const staleMin = to.snapAge === null ? Infinity : (world.age - to.snapAge) / 60;
    const bytes = Math.min(fullBytes, staleMin === Infinity ? fullBytes : fullBytes * o.deltaPerMin * Math.max(staleMin, 0.1));
    const pause = o.freezeS + transferS(bytes, from, to) + o.restoreS;
    m.uploadedBytes += bytes;
    to.snapAge = world.age; to.snapAt = t;
    from.snapAge = world.age; from.snapAt = t;   // the former primary keeps the state it just froze
    m.handoffs++;
    ev.push({ t, e: "handoff", from: from.id, to: to.id, pause });
    world.primary = to.id; world.since = t; world.pausedUntil = t + pause;
    setPrimary(to);
    chooseBackups();
    return true;
  }

  let nextArrival = 0;
  const arrivalRate = (t) => {
    const day = t / 86400;
    if (o.peak) {
      const inPeak = day >= o.peak.day && day < o.peak.day + o.peak.hours / 24;
      if (inPeak) return o.peak.count / (o.peak.hours * 3600);
      if (o.stopArrivalsAfterPeak && day >= o.peak.day) return 0;
    }
    return o.humansPerDay / 86400;
  };
  function scheduleArrival(t) {
    const r = arrivalRate(t);
    nextArrival = r > 0 ? t + Math.max(1, -Math.log(R() || 1e-12) / r) : t + 3600; // re-evaluate every hour
  }
  scheduleArrival(0);

  if (o.server) {
    const s = makePeer(0, "server");
    peers.set(s.id, s);
  }

  for (let t = 0; t < T; t++) {
    // Arrivals
    while (t >= nextArrival) {
      if (arrivalRate(t) > 0) {
        m.arrivals++;
        const ret = pool.length && R() < o.returnProb ? pool[Math.floor(R() * pool.length)] : null;
        if (ret === null || !peers.has(ret)) {
          const p = makePeer(t, "human", ret ?? undefined);
          if (ret !== null && seeds.has(ret)) { p.snapAge = seeds.get(ret); }
          peers.set(p.id, p);
          if (ret === null) pool.push(p.id);
          if (!world) {
            if (m.firstBirth === null) birth(t, p, 0);
            else if (o.resurrection && p.snapAge !== null) { m.resurrections++; birth(t, p, p.snapAge); }
          } else if (world && backupCount() < o.backups) chooseBackups();
        }
      }
      scheduleArrival(t);
    }
    if (o.server && m.firstBirth === null) birth(t, [...peers.values()][0], 0);

    // Departures (closed tabs: abrupt, no delay)
    for (const p of [...peers.values()]) {
      if (t < p.leaveAt) continue;
      if (p.snapAge !== null) seeds.set(p.id, p.snapAge);
      peers.delete(p.id);
      if (world && world.primary === p.id) {
        world.lost = t;
        if (gapStart === null) gapStart = t;
      } else if (world && p.backup) chooseBackups();
    }

    if (!world) continue;

    // Primary gone: election after the detection delay
    if (world.lost !== undefined) {
      if (t - world.lost >= o.timeoutS) {
        delete world.lost;
        elect(t);
        if (world) { m.downtime += t + o.restoreS - gapStart; m.gaps++; gapStart = null; }
      }
      continue;
    }

    const prim = peers.get(world.primary);
    // End of partition: the minority branch becomes a separate world
    if (partitionUntil >= 0 && t >= partitionUntil) {
      for (const q of peers.values()) if (q.partition) { q.partition = false; if (q.id !== world.primary) q.believesPrimary = false; }
      partitionUntil = -1;
    }
    // Invariant: only one peer believes it is primary, except during a reported partition
    const believers = [...peers.values()].filter((p) => p.believesPrimary).length;
    if (believers !== 1 && partitionUntil < 0) m.violations++;

    // The world lives (except during a handoff pause)
    if (t >= world.pausedUntil) {
      world.age += 1;
      if (prim.human) m.humanAge += 1; else m.machineAge += 1;
    } else {
      m.pauseS += 1;
    }

    // Snapshots to the backups
    if ((t - world.since) % o.syncS === 0 && t >= world.pausedUntil) {
      for (const b of peers.values()) {
        if (!b.backup) continue;
        const staleMin = b.snapAge === null ? Infinity : (world.age - b.snapAge) / 60;
        const bytes = staleMin === Infinity ? fullBytes : Math.min(fullBytes, fullBytes * o.deltaPerMin * staleMin);
        const dt = transferS(bytes, prim, b);
        if (t + dt < b.leaveAt) { b.snapAge = world.age; b.snapAt = t + dt; m.uploadedBytes += bytes; }
      }
    }

    // A server hands over to a human as soon as there is one
    if (o.serverYields && !prim.human && t >= world.pausedUntil && [...peers.values()].some((p) => p.human)) {
      handoff(t, prim);
      continue;
    }

    // Lease: forced rotation if another carrier exists
    const tenure = t - world.since;
    if (tenure > m.maxTenure) m.maxTenure = tenure;
    if (tenure >= o.leaseMin * 60) {
      if (!handoff(t, prim)) world.since = t; // nobody else: lease renewed
    }
  }
  if (world) { m.aliveAtEnd = true; if (gapStart !== null) m.downtime += T - gapStart; }

  const life = m.firstBirth === null ? 0 : (world ? T : m.lastDeath) - m.firstBirth;
  return {
    opts: o, events: ev,
    worldLifeDays: life / 86400,
    aliveAtEnd: m.aliveAtEnd,
    deaths: m.deaths, resurrections: m.resurrections, schisms: m.schisms,
    handoffs: m.handoffs, elections: m.elections,
    worldAgeDays: (m.humanAge + m.machineAge) / 86400,
    humanShare: m.humanAge + m.machineAge ? m.humanAge / (m.humanAge + m.machineAge) : 0,
    meanGapS: m.gaps ? m.downtime / m.gaps : 0,
    gaps: m.gaps, pauseS: m.pauseS,
    amnesiaS: m.amnesia,
    maxTenureMin: m.maxTenure / 60,
    uploadedMiBPerHour: m.uploadedBytes / MiB / (o.days * 24),
    arrivals: m.arrivals, violations: m.violations,
  };
}
