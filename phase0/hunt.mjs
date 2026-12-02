// S.1 — a keepalive world hunts for bugs in the Unkernel kernel.
// Usage: node phase0/hunt.mjs <label> [seconds=150] [capacity=200] [food=20000] [novelty=0] [hex genome]
// Prints a RESULT {json} line; if anything looks wrong, keeps the logs in $HUNT_DIR/<date>-<label>/.
import { createKernel } from "unkernel";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const [label = "trial", secs = "150", cap = "200", food = "20000", novelty = "0", genome = ""] = process.argv.slice(2);
const BIN = readFileSync(process.env.WORLD_BIN ?? new URL("../build/world-aarch64", import.meta.url));
const OUT = process.env.HUNT_DIR ?? "./findings";
const dec = new TextDecoder();
const IMPORTANT = /(Oops|BUG[: ]|WARNING|WARN_ON|Kernel panic|soft lockup|hard LOCKUP|hung task|Out of memory|oom-kill|general protection|Unable to handle|Call trace|stack-protector|RCU stall|segfault at .* in (?!world))/i;

let kernel = "", world = "", worldLines = [];
const t0 = Date.now();
const vm = await createKernel({ mounts: { "/ka": { world: BIN } }, memoryMiB: 1024 });
vm.onOutput((b) => { kernel += dec.decode(b); if (kernel.length > 4e6) kernel = kernel.slice(-2e6); });
await vm.exec("sh", ["-c", "cp /ka/world /tmp/world && chmod +x /tmp/world"], { user: "root" });
const env = `KA_NO_SANDBOX_OK=1 KA_EVENTS=1 KA_SYSLOG=1 KA_NOVELTY=${novelty} KA_FOOD=${food} KA_SEASON_SECS=30`;
const args = genome ? `-g ${genome} ${secs} ${cap}` : `${secs} ${cap}`;
const proc = await vm.spawn("sh", ["-c", `${env} /tmp/world ${args}`], { pty: false, user: "root" });
proc.stderr?.cancel?.().catch(() => {});
const reading = (async () => {
  const r = (proc.stdout ?? proc.output).getReader();
  for (;;) { const { value, done } = await r.read(); if (done) break; world += dec.decode(value, { stream: true });
    if (world.length > 8e6) world = world.slice(-4e6); }
})().catch(() => {});
let exited = null;
vm.exited.then((e) => { exited = e; });
const deadline = t0 + (Number(secs) + 15) * 1000;
while (!exited && Date.now() < deadline && !/^STATS /m.test(world)) await new Promise((r) => setTimeout(r, 500));
const durationS = (Date.now() - t0) / 1000;
await new Promise((r) => setTimeout(r, 500));
if (!exited) { await vm.exec("poweroff", [], { user: "root" }).catch(() => {}); await Promise.race([vm.exited, new Promise((r) => setTimeout(r, 5000))]); }
void reading;

worldLines = world.split("\n");
const stat = (k) => Number(world.match(new RegExp(`STATS .*\\b${k}=(\\d+)`))?.[1] ?? NaN);
const hunt = world.match(/^HUNT pairs=(\d+) novelty_bonus=(\d+)/m);
const scn = worldLines.filter((l) => l.startsWith("SCN "));
const okNr = new Set(scn.map((l) => l.match(/nr=(\d+) cls=(\d+)/)).filter((m) => m && Number(m[2]) <= 1).map((m) => m[1]));
const important = kernel.split("\n").filter((l) => IMPORTANT.test(l));
const diedEarly = !!exited && !/^STATS /m.test(world);
const res = {
  label, secs: Number(secs), cap: Number(cap), food: Number(food), novelty: Number(novelty), genome: genome || null,
  duration_s: Math.round(durationS), finished: /^STATS /m.test(world),
  syscalls: stat("syscalls"), syscalls_ok: stat("ok"), births: stat("births"), segv: stat("segv"),
  pairs: hunt ? Number(hunt[1]) : scn.length, novelty_bonus: hunt ? Number(hunt[2]) : null,
  distinct_ok_nr: okNr.size, kernel_exit: exited ?? "poweroff", kernel_important_lines: important.length,
};
if (process.env.HUNT_KEEP || diedEarly || important.length || (exited && exited.code !== 0)) {
  const dir = `${OUT}/${new Date().toISOString().replace(/[:.]/g, "-")}-${label}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/kernel.log`, kernel.slice(-1e6));
  writeFileSync(`${dir}/important.txt`, important.join("\n"));
  writeFileSync(`${dir}/syscalls-tail.txt`, worldLines.filter((l) => l.startsWith("SC ")).slice(-4096).join("\n"));
  writeFileSync(`${dir}/pairs.txt`, scn.join("\n"));
  writeFileSync(`${dir}/last-census.txt`, worldLines.filter((l) => l.includes('"e":"census"')).slice(-1).join("\n"));
  writeFileSync(`${dir}/result.json`, JSON.stringify(res, null, 2));
  res.saved = dir;
}
console.log("RESULT " + JSON.stringify(res));
process.exit(0);
