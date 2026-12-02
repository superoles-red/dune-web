// Host frame-loop clock accounting (no ROM, no browser).
//
// The rAF loop advances the emulated machine by a master-cycle budget derived
// from wall time.  The old batch planner assumed 32 master cycles per translated
// 68000 instruction while the Dune core actually averages ~76, so the tail batch
// of every frame overshot the budget by 1-2 %.  The emulated machine therefore
// ran ~1.8 % faster than the AudioContext device clock: the audio bridge had to
// drop ~830 frames/s of surplus audio and the backlog never settled.
//
// This test simulates the real planner with a realistic instruction-cost
// distribution and proves a frame now lands within one instruction of its
// budget, while the old planner is shown to overshoot by >1 %.
//
// Run: node --test tests/host/host-clock.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { planStepBlock } = await import(path.join(ROOT, 'web/host/step-planner.mjs'));

const MASTER_HZ = 53693175;
const FRAME_MS = 1000 / 60; // 16.667 ms of wall time per rAF
const FRAME_BUDGET = (MASTER_HZ * FRAME_MS) / 1000; // ~894 886 master cycles

/** Deterministic pseudo-random instruction cost (master cycles). */
function makeCosts(seed = 12345) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    const r = state / 0x100000000;
    // Most 68000 instructions cost 28-112 master cycles; occasionally a
    // division/DMA-heavy instruction costs much more. Mean ~76, like the core.
    if (r < 0.02) return 7 * (140 + Math.floor(r * 1000));
    return 7 * (4 + Math.floor(r * 12));
  };
}

function simulatePlanner({ frames, budget, seed, oldPlanner = false, useCarry = !oldPlanner }) {
  const cost = makeCosts(seed);
  const maxCatchUp = budget * 6; // host allows 0.1 s of catch-up per frame
  const margin = maxCatchUp / 2;
  let advanced = 0;
  let maxOvershoot = 0;
  let avg = 76;
  let carry = 0;
  let minCredit = Infinity;
  for (let frame = 0; frame < frames; frame += 1) {
    let credit = budget;
    if (useCarry) {
      if (carry > 0) { const pay = Math.min(credit, carry); credit -= pay; carry -= pay; }
      else if (carry < 0) { const borrow = Math.min(maxCatchUp - credit, -carry); if (borrow > 0) { credit += borrow; carry += borrow; } }
    }
    minCredit = Math.min(minCredit, credit);
    const target = advanced + Math.max(0, credit);
    let spent = 0;
    let guard = 0;
    while (advanced + spent < target && guard < 100000) {
      guard += 1;
      const remaining = target - (advanced + spent);
      const block = oldPlanner
        ? Math.min(512, Math.max(16, Math.ceil(remaining / 32)))
        : planStepBlock(remaining, avg);
      let frameSpent = 0;
      for (let i = 0; i < block; i += 1) {
        const used = cost();
        frameSpent += used;
        spent += used;
      }
      if (!oldPlanner && block > 1) {
        const observed = frameSpent / block;
        avg += (observed - avg) * 0.2;
        avg = Math.max(20, Math.min(400, avg));
      }
    }
    advanced += spent;
    maxOvershoot = Math.max(maxOvershoot, spent - credit);
    if (useCarry) carry = Math.max(-margin, Math.min(margin, carry + (advanced - target)));
  }
  return { advanced, target: frames * budget, ratio: advanced / (frames * budget), maxOvershoot, avg, minCredit };
}

test('planner: batches never blow past the remaining budget', () => {
  assert.equal(planStepBlock(10, 76), 1);
  assert.equal(planStepBlock(76 * 3, 76), 1);
  assert.equal(planStepBlock(8000, 76), 1); // one expensive instruction can still overshoot here
  const block = planStepBlock(100000, 76);
  assert.ok(block >= 8 && block <= 512, `block ${block}`);
  assert.ok(block * 76 * 1.06 <= 100000 * 1.02, 'planned batch must fit the budget with margin');
});

test('a 60 Hz frame lands within one instruction of the master-cycle budget', () => {
  // Mean cost ~76/instruction: one instruction is ~0.0085 % of a frame budget.
  const result = simulatePlanner({ frames: 2000, budget: FRAME_BUDGET, seed: 7 });
  assert.ok(Math.abs(result.ratio - 1) < 2e-5,
    `advanced ${(result.ratio * 100).toFixed(4)} % of the wall-clock budget`);
  assert.ok(result.maxOvershoot < 9000, `max overshoot ${result.maxOvershoot} cycles is more than one instruction`);
  assert.ok(result.avg > 50 && result.avg < 110, `cycles/instruction estimate drifted: ${result.avg}`);
  assert.ok(result.minCredit > FRAME_BUDGET * 0.9, `carry compensation must not starve a frame: ${result.minCredit}`);
});

test('the old 32-cycles-per-instruction planner overshoots by >1 % (regression rationale)', () => {
  const result = simulatePlanner({ frames: 2000, budget: FRAME_BUDGET, seed: 7, oldPlanner: true });
  assert.ok(result.ratio > 1.005, `old planner advanced ${(result.ratio * 100).toFixed(3)} % of real time`);
});

test('planner stays bounded for very expensive instructions and a slow machine', () => {
  // A halted/observer-held machine may not progress at all.
  assert.equal(planStepBlock(FRAME_BUDGET, 400), Math.min(512, Math.floor(FRAME_BUDGET / (400 * 1.06))));
  assert.equal(planStepBlock(9000, 76), Math.floor(9000 / (76 * 1.06)));
  for (const avg of [20, 76, 400]) {
    const result = simulatePlanner({ frames: 240, budget: FRAME_BUDGET, seed: avg, oldPlanner: false });
    assert.ok(Math.abs(result.ratio - 1) < 5e-5, `avg ${avg}: ratio ${result.ratio}`);
  }
});
