// Does the same world, run twice in Unkernel (1 CPU), give exactly the same result?
// Usage: node phase0/det.mjs <hex genome> <seconds> <repetitions>
import { createKernel } from "unkernel";
import { readFileSync } from "node:fs";
const BIN = readFileSync(new URL("../build/world-aarch64", import.meta.url));
const [hex, secs = "4", reps = "3"] = process.argv.slice(2);
const stats = (t) => (t.match(/STATS (.*)/)?.[1] ?? "?");
for (let i = 0; i < +reps; i++) {
  const vm = await createKernel({ mounts: { "/ka": { world: BIN } }, memoryMiB: 512 });
  await vm.exec("sh", ["-c", `cp /ka/world /tmp/world && chmod +x /tmp/world && echo '1 ${hex} 10' > /tmp/s.seeds`], { user: "root" });
  const t0 = Date.now();
  const r = await vm.exec("/tmp/world", [secs, "100"], { env: { KA_NO_SANDBOX_OK: "1", KA_FOOD: "4000", KA_SEED_FILE: "/tmp/s.seeds" } });
  console.log(`run ${i} (${((Date.now() - t0) / 1000).toFixed(1)} s) ${stats(r.stdout)}`);
  await vm.close?.();
}
