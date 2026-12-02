// Phase 0, test 0.7: does Unkernel hold up for several hours with a living world?
// Usage: node phase0/stability.mjs [hours]   (log: phase0/stability.log)
import { createKernel } from "unkernel";
import { readFileSync, appendFileSync } from "node:fs";

const hours = Number(process.argv[2] ?? 3);
const LOG = new URL("./stability.log", import.meta.url);
const log = (m) => appendFileSync(LOG, `${new Date().toISOString()} ${m}\n`);
const BIN = readFileSync(new URL("../build/world-aarch64", import.meta.url));
const vm = await createKernel({ mounts: { "/ka": { world: BIN } }, memoryMiB: 1024 });
await vm.exec("sh", ["-c", "cp /ka/world /tmp/world && chmod +x /tmp/world"], { user: "root" });
const secs = Math.round(hours * 3600);
log(`start: ${secs} s world, capacity 100`);
const sh = await vm.spawn("sh", ["-c", `KA_NO_SANDBOX_OK=1 KA_FOOD=4000 /tmp/world ${secs} 100`]);
let buf = "", last = Date.now();
const dec = new TextDecoder();
sh.output.pipeTo(new WritableStream({ write: (b) => {
  buf += dec.decode(b);
  const lines = buf.split("\n"); buf = lines.pop();
  for (const l of lines) if (l.includes("STATS") || Date.now() - last > 300000) { log(l.trim()); last = Date.now(); }
} })).catch((e) => log(`stream closed: ${e}`));
vm.exited.then((e) => log(`kernel stopped: ${JSON.stringify(e)}`));
const end = await Promise.race([sh.ended, vm.exited]);
log(`end: ${JSON.stringify(end)}; ${JSON.stringify(vm.stats?.() ?? {}).slice(0, 300)}`);
await vm.exec("poweroff", [], { user: "root" }).catch(() => {});
process.exit(0);
