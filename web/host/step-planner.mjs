/* Frame-loop batch planner for the translated 68000 core.
 *
 * The rAF loop advances the machine by a master-cycle budget derived from wall
 * time.  A translated Dune 68000 instruction is not 32 master cycles: the core
 * averages ~76 (10.9 CPU cycles × 7), and some instructions (division, DMA,
 * MOVEM) cost far more.  The original loop sized every batch as if 32 cycles
 * were exact, so the final batch of each animation frame overshot the
 * wall-clock budget by 1-2 % — the emulated machine ran ~1.78 % faster than the
 * AudioContext device clock, which forced the audio bridge to drop the surplus
 * (native-ring trims = crackle) and the output backlog never settled.
 *
 * planStepBlock() uses a live cycles/instruction estimate and single-steps when
 * the remaining budget is smaller than an instruction, so one frame can only
 * overshoot by at most one instruction; host.mjs additionally carries that
 * overshoot into the next frame (`clockCarry`), so the long-run rate is exactly
 * wall-locked.  Exported for the host-clock regression test (no wasm needed).
 */
export function planStepBlock(remainingCycles, avgCyclesPerInstruction) {
  const avg = Math.max(20, Math.min(400, Number(avgCyclesPerInstruction) || 76));
  // Near the target, and whenever an instruction could be expensive, step one
  // instruction at a time so the overshoot is at most that instruction.
  if (remainingCycles < 8192 || !(remainingCycles > avg * 4)) return 1;
  return Math.max(8, Math.min(512, Math.floor(remainingCycles / (avg * 1.06))));
}
