// Phase 0, test 0.7 (adapted): a living world is passed from kernel to kernel.
// Each call runs one "leg": it resumes the world from phase0/relay.snap
// (or creates it on the first call), lets it live for N seconds, then freezes it again.
// Usage: node phase0/relay.mjs [seconds=150]      Log: phase0/relay.log
import { createKernel, decodeSnapshot, encodeSnapshot } from "unkernel";
import { readFileSync, writeFileSync, existsSync, appendFileSync, renameSync } from "node:fs";

const legSecs = Number(process.argv[2] ?? 150);
const SNAP = new URL("./relay.snap", import.meta.url);
const LOG = new URL("./relay.log", import.meta.url);
const log = (m) => { const l = `${new Date().toISOString()} ${m}`; console.log(l); appendFileSync(LOG, l + "\n"); };
const BIN = readFileSync(new URL("../build/world-aarch64", import.meta.url));
const mounts = { "/ka": { world: BIN } };
const dec = new TextDecoder();
let out = "";
const collect = (stream) => stream.pipeTo(new WritableStream({ write: (b) => { out += dec.decode(b); } })).catch(() => {});

let vm, t0 = Date.now(), leg;
if (!existsSync(SNAP)) {
  leg = 1;
  vm = await createKernel({ mounts, memoryMiB: 1024 });
  await vm.exec("sh", ["-c", "cp /ka/world /tmp/world && chmod +x /tmp/world"], { user: "root" });
  const sh = await vm.spawn("sh", ["-c", "KA_NO_SANDBOX_OK=1 KA_FOOD=4000 /tmp/world 100000 100"], { detachable: true });
  collect(sh.output);
  log(`leg 1: world created (boot ${Date.now() - t0} ms)`);
} else {
  const raw = readFileSync(SNAP);
  const snap = decodeSnapshot(raw);
  leg = (snap.meta?.leg ?? Number(readFileSync(new URL("./relay.leg", import.meta.url), "utf8"))) + 1;
  vm = await createKernel({ mounts, memoryMiB: 1024, restore: snap });
  const tty = await vm.attach(snap.ttys[0]);
  collect(tty.output);
  log(`leg ${leg}: world resurrected from ${(raw.length / 1048576).toFixed(1)} MiB in ${Date.now() - t0} ms`);
}

await new Promise((r) => setTimeout(r, legSecs * 1000));
const lines = out.split("\n").filter((l) => l.startsWith("t="));
log(`leg ${leg}: latest world state → ${lines.at(-1) ?? "(no line)"}`);

const t1 = Date.now();
await vm.snapshot({ commit: (snap) => { writeFileSync(new URL("./relay.snap.tmp", import.meta.url), encodeSnapshot(snap)); } });
renameSync(new URL("./relay.snap.tmp", import.meta.url), SNAP);
writeFileSync(new URL("./relay.leg", import.meta.url), String(leg));
log(`leg ${leg}: world frozen in ${Date.now() - t1} ms (${(readFileSync(SNAP).length / 1048576).toFixed(1)} MiB)`);
process.exit(0);
