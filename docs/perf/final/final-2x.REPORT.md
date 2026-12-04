# Dune perf — final-new-2x

- Created: 2026-12-04T05:32:44.280Z
- URL: http://127.0.0.1:4873/
- Commit: 14dfa01eaf310ff3014f55d72b1d644e5f9b05f2
- Runtime: c4fc9e18b395eeadaf660494aa993214d52300f251aa0bb90972e1f407b79364
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.355 | 59.7 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 4.2 | 79.9 | 147.1 | 7.9 | 1 |
| map-idle | 0.472 | 60.0 | 16.67 | 0.0 | 30.1 | 1744.9 | 63.8 | 0.0 | 123.3 | 601.4 | 179.0 | 1 |
| map-pan | 0.610 | 60.0 | 16.67 | 0.0 | 60.5 | 2722.2 | 65.9 | 0.0 | 91.1 | 858.7 | 359.4 | 1 |
| map-audio-off | 0.449 | 60.0 | 16.67 | 0.0 | 30.1 | 1705.2 | 60.4 | 0.0 | 3.7 | 600.5 | 178.6 | 1 |

## Top CPU profile frames (first scenario)

- 4546 — (idle) @ :-1
- 284 — update @ http://127.0.0.1:4873/native-ui.mjs?v=c8833eb25623:124
- 205 — (program) @ :-1
- 176 — wasm-function[476] @ wasm://wasm/00374ba2:0
- 167 — wasm-function[361] @ wasm://wasm/00374ba2:0
- 132 — wasm-function[451] @ wasm://wasm/00374ba2:0
- 130 — wasm-function[358] @ wasm://wasm/00374ba2:0
- 126 — wasm-function[300] @ wasm://wasm/00374ba2:0
- 69 — wasm-function[485] @ wasm://wasm/00374ba2:0
- 62 — wasm-function[501] @ wasm://wasm/00374ba2:0
- 59 — drawImage @ :-1
- 56 — wasm-function[364] @ wasm://wasm/00374ba2:0
- 55 — wasm-function[475] @ wasm://wasm/00374ba2:0
- 55 — wasm-function[90] @ wasm://wasm/00d8dd26:0
- 46 — wasm-function[474] @ wasm://wasm/00374ba2:0

Raw runs and profiles are in `report.json` / `profile.json`.
