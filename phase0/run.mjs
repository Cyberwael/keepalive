// Phase 0: does the keepalive engine run inside Unkernel?
// Usage (from the repository root, with the `unkernel` npm package installed):
//   node --experimental-wasm-jspi phase0/run.mjs [test...]
// Tests: segv, crowd, snapshot (default: all three).
import { createKernel, decodeSnapshot, encodeSnapshot } from "unkernel";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

const BIN = readFileSync(new URL("../build/world-aarch64", import.meta.url));
const LOG = new URL("./results.log", import.meta.url);
const ENV = { KA_NO_SANDBOX_OK: "1" };
const want = process.argv.slice(2);
const run = (name) => want.length === 0 || want.includes(name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (text) => Object.fromEntries([...(text.match(/STATS (.*)/)?.[1] ?? "").matchAll(/(\w+)=(-?\d+)/g)].map((m) => [m[1], Number(m[2])]));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  const line = `${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`;
  console.log(line); appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
}

async function boot(extra = {}) {
  const t0 = Date.now();
  const vm = await createKernel({ mounts: { "/ka": { world: BIN } }, memoryMiB: 1024, ...extra });
  if (!extra.restore) await vm.exec("sh", ["-c", "cp /ka/world /tmp/world && chmod +x /tmp/world"], { user: "root" });
  return { vm, bootMs: Date.now() - t0 };
}

const { vm, bootMs } = await boot();
console.log(`kernel booted in ${bootMs} ms`);
const uname = await vm.exec("uname", ["-a"]);
console.log(uname.stdout.trim());

if (run("segv")) {
  // A null pointer kills the organism with a segfault; a forbidden call does not kill it.
  const r = await vm.exec("/tmp/world", ["-g", "130a", "2", "10"], { env: { ...ENV, KA_FOOD: "0" } });
  const s = stats(r.stdout);
  check("segfault: 1 birth, 1 death by segfault", s.births === 1 && s.segv === 1 && s.alive === 0, JSON.stringify(s));
}

if (run("crowd")) {
  // 100 organisms for 20 s. Native reference (aarch64 VM, 4 cores): ~2,500 births, ~12 M syscalls/s.
  const t0 = Date.now();
  const r = await vm.exec("/tmp/world", ["20", "100"], { env: { ...ENV, KA_FOOD: "4000" } });
  const s = stats(r.stdout), secs = (Date.now() - t0) / 1000;
  check("crowd: peak >= 90 organisms", s.peak >= 90, `peak=${s.peak} births=${s.births} species=${s.species}`);
  check("crowd: the world finished on time", secs < 40, `${secs.toFixed(1)} s for 20 s requested`);
  console.log(`  throughput: ${(s.syscalls / 20 / 1e6).toFixed(2)} M system calls/s (native ≈ 12)`);
}

if (run("snapshot")) {
  // A living world is frozen, saved to a file, then resurrected in a new kernel.
  const sh = await vm.spawn("sh", ["-c", "KA_NO_SANDBOX_OK=1 KA_FOOD=4000 /tmp/world 30 100"], { detachable: true });
  let before = ""; const dec = new TextDecoder();
  sh.output.pipeTo(new WritableStream({ write: (b) => { before += dec.decode(b); } })).catch(() => {});
  await sleep(10000);
  const file = new URL("./world.snap", import.meta.url);
  await vm.snapshot({ commit: (snap) => writeFileSync(file, encodeSnapshot(snap)) });
  const size = readFileSync(file).length;
  console.log(`  snapshot: ${(size / 1048576).toFixed(1)} MiB, output before freezing: ${before.split("\n").filter(Boolean).length} lines`);
  const snap = decodeSnapshot(readFileSync(file));
  const { vm: again } = await boot({ restore: snap });
  const tty = await again.attach(snap.ttys[0]);
  let after = "";
  const done = tty.output.pipeTo(new WritableStream({ write: (b) => { after += dec.decode(b); } })).catch(() => {});
  for (let i = 0; i < 60 && !after.includes("STATS"); i++) await sleep(1000);
  const s = stats(after);
  check("snapshot: the world resumes and finishes after resurrection", !!s.births && s.births > 100, JSON.stringify(s));
  await again.exec("poweroff", [], { user: "root" }).catch(() => {});
  void done;
}

const failed = results.filter((r) => !r.ok).length;
console.log(`Phase 0: ${results.length - failed} ok, ${failed} failed`);
process.exit(failed ? 1 : 0);
