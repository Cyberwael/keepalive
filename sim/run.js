// Phase 2 scenarios.  Usage: node sim/run.js [--sweep] [--seeds N]
import { simulate } from "./model.js";

const args = process.argv.slice(2);
const nSeeds = Number(args[args.indexOf("--seeds") + 1]) || 5;

export const SCENARIOS = {
  a: { name: "(a) 20 human visitors per day", opts: { humansPerDay: 20 } },
  b: { name: "(b) 20 visitors per day + a 24/7 server", opts: { humansPerDay: 20, server: true } },
  c: { name: "(c) a burst of 500 visitors in 6 h, then nobody", opts: { humansPerDay: 0, peak: { day: 0, count: 500, hours: 6 }, stopArrivalsAfterPeak: true, days: 3 } },
};

// Average over several random seeds
export function averaged(opts, seeds = nSeeds) {
  const runs = Array.from({ length: seeds }, (_, i) => simulate({ ...opts, seed: i + 1 }));
  const keys = ["pauseS", "worldAgeDays", "deaths", "resurrections", "schisms", "handoffs", "elections", "humanShare", "meanGapS", "amnesiaS", "maxTenureMin", "uploadedMiBPerHour", "arrivals", "violations"];
  const avg = Object.fromEntries(keys.map((k) => [k, runs.reduce((s, r) => s + r[k], 0) / runs.length]));
  avg.aliveAtEndShare = runs.filter((r) => r.aliveAtEnd).length / runs.length;
  avg.days = runs[0].opts.days;
  return avg;
}

const f = (x, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString("en-US");

function show(name, r) {
  console.log(`\n${name}   (${r.days} days, average over ${nSeeds} runs)`);
  console.log(`  world alive          : ${f(r.worldAgeDays)} d out of ${r.days}; alive at the end: ${f(r.aliveAtEndShare * 100, 0)}% of runs`);
  console.log(`  deaths / resurrections: ${f(r.deaths)} / ${f(r.resurrections)}; schisms: ${f(r.schisms)}`);
  console.log(`  handoffs / elections : ${f(r.handoffs, 0)} / ${f(r.elections, 0)}; mean gap without a carrier: ${f(r.meanGapS)} s; total amnesia: ${f(r.amnesiaS / 60)} min`);
  console.log(`  human age            : ${f(r.humanShare * 100, 0)}%; longest lease held: ${f(r.maxTenureMin)} min; upload: ${f(r.uploadedMiBPerHour)} MiB/h`);
  console.log(`  arrivals             : ${f(r.arrivals, 0)}; invariant violations: ${f(r.violations, 0)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const s of Object.values(SCENARIOS)) show(s.name, averaged(s.opts));

  if (args.includes("--sweep")) {
    console.log("\nParameter sweep (scenario b, 10 days)");
    const base = { humansPerDay: 20, server: true, days: 10 };
    console.log("  lease (min) → handoffs/day, human age, upload MiB/h");
    for (const leaseMin of [10, 30, 60, 120, 360]) {
      const r = averaged({ ...base, leaseMin });
      console.log(`    ${leaseMin}\t→ ${f(r.handoffs / r.days)}\t${f(r.humanShare * 100, 0)}%\t${f(r.uploadedMiBPerHour)}`);
    }
    console.log("  backups (scenario a, 30 d) → days alive, deaths, resurrections, amnesia (min)");
    for (const backups of [0, 1, 2, 3, 5]) {
      const r = averaged({ humansPerDay: 20, backups });
      console.log(`    ${backups}\t→ ${f(r.worldAgeDays)}\t${f(r.deaths)}\t${f(r.resurrections)}\t${f(r.amnesiaS / 60)}`);
    }
    console.log("  lease (scenario a, 30 d) → handoffs/day, total pause (min), upload MiB/h");
    for (const leaseMin of [5, 15, 30, 60, 120]) {
      const r = averaged({ humansPerDay: 20, leaseMin });
      console.log(`    ${leaseMin}\t→ ${f(r.handoffs / r.days)}\t${f(r.pauseS / 60)}\t${f(r.uploadedMiBPerHour)}`);
    }
    console.log("  snapshots (s, scenario a, 30 d) → amnesia (min), upload MiB/h");
    for (const syncS of [5, 15, 30, 60, 300]) {
      const r = averaged({ humansPerDay: 20, syncS });
      console.log(`    ${syncS}\t→ ${f(r.amnesiaS / 60)}\t${f(r.uploadedMiBPerHour)}`);
    }
  }
}
