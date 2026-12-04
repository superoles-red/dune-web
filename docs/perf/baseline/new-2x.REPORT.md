# Dune perf — baseline-new-2x

- Created: 2026-12-04T03:25:00.807Z
- URL: http://127.0.0.1:4833/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| map-idle | 0.625 | 59.8 | 16.67 | 0.0 | 59.6 | 4100.8 | 237.5 | 0.0 | 104.2 | 1586.0 | 354.0 | 2 |
| map-pan | 0.624 | 60.0 | 16.67 | 0.0 | 58.9 | 3185.7 | 191.7 | 0.0 | 59.0 | 1254.3 | 349.9 | 2 |

## Top CPU profile frames (first scenario)

- 3976 — (idle) @ :-1
- 950 — wasm-function[247] @ wasm://wasm/003744e2:0
- 499 — wasm-function[475] @ wasm://wasm/003744e2:0
- 465 — wasm-function[451] @ wasm://wasm/003744e2:0
- 407 — wasm-function[1299] @ wasm://wasm/003744e2:0
- 346 — wasm-function[448] @ wasm://wasm/003744e2:0
- 315 — wasm-function[361] @ wasm://wasm/003744e2:0
- 306 — (program) @ :-1
- 215 — wasm-function[358] @ wasm://wasm/003744e2:0
- 200 — wasm-function[300] @ wasm://wasm/003744e2:0
- 147 — wasm-function[38] @ wasm://wasm/00d8dd26:0
- 130 — wasm-function[453] @ wasm://wasm/003744e2:0
- 95 — wasm-function[484] @ wasm://wasm/003744e2:0
- 88 — wasm-function[1300] @ wasm://wasm/003744e2:0
- 87 — wasm-function[500] @ wasm://wasm/003744e2:0

Raw runs and profiles are in `report.json` / `profile.json`.
