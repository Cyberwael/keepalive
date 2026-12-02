import { test } from "node:test";
import assert from "node:assert/strict";
import { simulate } from "./model.js";

const strip = (r) => { const { events, opts, ...rest } = r; return rest; };

test("never two primary carriers at once, outside a reported partition", () => {
  for (const seed of [1, 2, 3]) {
    for (const opts of [{ humansPerDay: 20 }, { humansPerDay: 20, server: true }, { humansPerDay: 200, splitProb: 0.5 }]) {
      const r = simulate({ ...opts, days: 5, seed });
      assert.equal(r.violations, 0, `seed ${seed}, ${JSON.stringify(opts)}`);
    }
  }
});

test("the lease forces rotation between two carriers that are always present", () => {
  const r = simulate({
    days: 1, seed: 1, server: true, serverYields: false, humansPerDay: 4,
    longTabProb: 1, longTabMedianMin: 1e6, sessionSigma: 0, leaseMin: 30,
  });
  assert.ok(r.maxTenureMin <= 30 + 1e-9, `lease held ${r.maxTenureMin} min`);
  assert.ok(r.handoffs >= 20, `only ${r.handoffs} handoffs in one day`);
});

test("the world dies when nobody is left", () => {
  const r = simulate({ days: 5, seed: 3, humansPerDay: 0, longTabProb: 0, peak: { day: 0, count: 100, hours: 2 }, stopArrivalsAfterPeak: true });
  assert.equal(r.aliveAtEnd, false);
  assert.ok(r.deaths >= 1);
});

test("a server alone keeps the world alive, but its age is not human", () => {
  const r = simulate({ days: 2, seed: 1, server: true, humansPerDay: 0 });
  assert.equal(r.aliveAtEnd, true);
  assert.equal(r.deaths, 0);
  assert.equal(r.humanShare, 0);
});

test("a server hands over to a human as soon as one arrives", () => {
  const yieldOn = simulate({ days: 10, seed: 2, server: true, humansPerDay: 20 });
  const yieldOff = simulate({ days: 10, seed: 2, server: true, humansPerDay: 20, serverYields: false });
  assert.ok(yieldOn.humanShare > yieldOff.humanShare, `${yieldOn.humanShare} <= ${yieldOff.humanShare}`);
});

test("the simulation is reproducible with the same seed", () => {
  assert.deepEqual(strip(simulate({ days: 2, seed: 7 })), strip(simulate({ days: 2, seed: 7 })));
});
