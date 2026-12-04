# Dune performance work

This directory holds the repeatable performance baseline and the optimization
audit for the Dune BYOP port. The task board is in the workspace
`TASKS.md` (T-016…T-021); decisions are D-029…D-032.

- `BASELINE.md` — frozen baseline, old/new comparison, target numbers.
- `AUDIT.md` — hot paths in the current build and the experiment order.
- `baseline/` — machine-readable reports used by BASELINE.md.
- `ROLLBACK.md` — how to return to `good-20261204`.

Run the probe (needs the pinned USA ROM):

```sh
DUNE_ROM="/path/to/Dune (USA).gen" node tests/perf/bench.mjs \
  --label after-stage2 --repeat 3 --throttle 2
DUNE_ROM="/path/to/Dune (USA).gen" node tests/perf/bench.mjs \
  --label after-stage2-4x --repeat 3 --throttle 4

# Old reference (read-only, served from its own web/):
node tests/perf/bench.mjs --legacy --label old-home --scenarios home --repeat 3 --throttle 2
node tests/perf/bench.mjs --legacy --label old-map --scenarios map-idle,map-pan --repeat 3 --throttle 2
```

The probe uses Chrome/Playwright (already a dev dependency) and writes
`test-results/perf/<run-id>/{report.json,REPORT.md,profile.json,screens/}`.
`report.json` is committed only as a compact summary in `baseline/`; raw CPU
profiles stay gitignored.

The 4× profile is the phone-like saturation check: pass means 60 fps on the
mission map and p95 ≈16.7 ms. The 2× profile is the relative-work check used for
the −35 % duty target.
