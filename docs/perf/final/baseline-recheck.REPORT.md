# Dune perf — baseline-recheck

- Created: 2026-12-04T05:34:28.940Z
- URL: http://127.0.0.1:4900/
- Commit: e18a4567919e66b607f24c714be1839859835933
- Runtime: c4fc9e18b395eeadaf660494aa993214d52300f251aa0bb90972e1f407b79364
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 1

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.409 | 59.7 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 298.6 | 90.0 | 324.3 | 7.8 | 1 |
| map-idle | 0.664 | 60.0 | 16.67 | 0.0 | 60.1 | 2789.6 | 171.3 | 0.0 | 93.7 | 1066.2 | 357.0 | 1 |
| map-pan | 0.678 | 60.0 | 16.67 | 0.0 | 59.3 | 2726.6 | 163.8 | 0.0 | 87.4 | 1052.0 | 352.2 | 1 |

## Top CPU profile frames (first scenario)

- 4820 — (idle) @ :-1
- 367 — update @ http://127.0.0.1:4900/native-ui.mjs?v=8aedb45fdb2c:124
- 244 — (program) @ :-1
- 198 — wasm-function[475] @ wasm://wasm/003744e2:0
- 186 — drawFrame @ http://127.0.0.1:4900/host/host.mjs?v=8aedb45fdb2c:772
- 180 — wasm-function[300] @ wasm://wasm/003744e2:0
- 180 — wasm-function[358] @ wasm://wasm/003744e2:0
- 163 — wasm-function[361] @ wasm://wasm/003744e2:0
- 152 — wasm-function[451] @ wasm://wasm/003744e2:0
- 104 — wasm-function[484] @ wasm://wasm/003744e2:0
- 64 — wasm-function[90] @ wasm://wasm/00d8dd26:0
- 59 — wasm-function[37] @ wasm://wasm/00d8dd26:0
- 59 — wasm-function[500] @ wasm://wasm/003744e2:0
- 59 — drawImage @ :-1
- 56 — putImageData @ :-1

Raw runs and profiles are in `report.json` / `profile.json`.
