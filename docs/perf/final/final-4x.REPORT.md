# Dune perf — final-new-4x

- Created: 2026-12-04T05:41:24.078Z
- URL: http://127.0.0.1:4766/
- Commit: e18a4567919e66b607f24c714be1839859835933
- Runtime: c4fc9e18b395eeadaf660494aa993214d52300f251aa0bb90972e1f407b79364
- Viewport: 390x844, DPR 3, CPU throttle 4×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.714 | 58.8 | 16.67 | 51.0 | 0.0 | 0.0 | 0.0 | 6.0 | 184.2 | 156.5 | 8.4 | 3 |
| map-idle | 0.952 | 59.1 | 16.67 | 0.0 | 30.2 | 3611.7 | 126.7 | 0.0 | 250.3 | 601.4 | 179.4 | 5 |
| map-pan | 0.997 | 34.8 | 33.34 | 0.0 | 35.7 | 3337.9 | 79.9 | 0.0 | 176.4 | 507.4 | 211.8 | 7 |
| map-audio-off | 0.913 | 59.6 | 16.67 | 0.0 | 30.2 | 3521.5 | 120.9 | 0.0 | 8.4 | 602.3 | 179.4 | 7 |

## Top CPU profile frames (first scenario)

- 2100 — (idle) @ :-1
- 584 — update @ http://127.0.0.1:4766/native-ui.mjs?v=c8833eb25623:124
- 375 — (program) @ :-1
- 336 — wasm-function[361] @ wasm://wasm/00374ba2:0
- 320 — wasm-function[358] @ wasm://wasm/00374ba2:0
- 305 — wasm-function[476] @ wasm://wasm/00374ba2:0
- 300 — wasm-function[451] @ wasm://wasm/00374ba2:0
- 298 — wasm-function[300] @ wasm://wasm/00374ba2:0
- 140 — wasm-function[485] @ wasm://wasm/00374ba2:0
- 139 — drawImage @ :-1
- 115 — wasm-function[88] @ wasm://wasm/00d8dd26:0
- 111 — wasm-function[364] @ wasm://wasm/00374ba2:0
- 107 — wasm-function[475] @ wasm://wasm/00374ba2:0
- 102 — wasm-function[362] @ wasm://wasm/00374ba2:0
- 99 — wasm-function[474] @ wasm://wasm/00374ba2:0

Raw runs and profiles are in `report.json` / `profile.json`.
