# Dune perf — final-recheck2

- Created: 2026-12-04T05:36:48.041Z
- URL: http://127.0.0.1:4901/
- Commit: e18a4567919e66b607f24c714be1839859835933
- Runtime: c4fc9e18b395eeadaf660494aa993214d52300f251aa0bb90972e1f407b79364
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 1

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.359 | 59.7 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 3.7 | 81.6 | 144.2 | 7.7 | 1 |
| map-idle | 0.469 | 60.0 | 16.67 | 0.0 | 30.1 | 1205.2 | 45.0 | 0.0 | 85.5 | 400.9 | 178.8 | 1 |
| map-pan | 0.610 | 60.0 | 16.67 | 0.0 | 60.3 | 2340.0 | 57.6 | 0.0 | 75.7 | 713.2 | 358.2 | 1 |

## Top CPU profile frames (first scenario)

- 5212 — (idle) @ :-1
- 363 — update @ http://127.0.0.1:4901/native-ui.mjs?v=c8833eb25623:124
- 303 — (program) @ :-1
- 195 — wasm-function[358] @ wasm://wasm/00374ba2:0
- 190 — wasm-function[476] @ wasm://wasm/00374ba2:0
- 178 — wasm-function[300] @ wasm://wasm/00374ba2:0
- 168 — wasm-function[451] @ wasm://wasm/00374ba2:0
- 156 — wasm-function[361] @ wasm://wasm/00374ba2:0
- 75 — wasm-function[485] @ wasm://wasm/00374ba2:0
- 67 — wasm-function[88] @ wasm://wasm/00d8dd26:0
- 64 — wasm-function[475] @ wasm://wasm/00374ba2:0
- 62 — drawImage @ :-1
- 61 — wasm-function[364] @ wasm://wasm/00374ba2:0
- 59 — wasm-function[90] @ wasm://wasm/00d8dd26:0
- 58 — wasm-function[37] @ wasm://wasm/00d8dd26:0

Raw runs and profiles are in `report.json` / `profile.json`.
