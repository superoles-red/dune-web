# Dune perf — baseline-new-home-2x

- Created: 2026-12-04T03:28:44.461Z
- URL: http://127.0.0.1:4827/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.424 | 59.7 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 310.9 | 100.2 | 325.4 | 7.9 | 2 |

## Top CPU profile frames (first scenario)

- 4746 — (idle) @ :-1
- 364 — update @ http://127.0.0.1:4827/native-ui.mjs?v=8aedb45fdb2c:124
- 279 — (program) @ :-1
- 221 — wasm-function[361] @ wasm://wasm/003744e2:0
- 191 — wasm-function[475] @ wasm://wasm/003744e2:0
- 186 — wasm-function[358] @ wasm://wasm/003744e2:0
- 178 — drawFrame @ http://127.0.0.1:4827/host/host.mjs?v=8aedb45fdb2c:772
- 177 — wasm-function[300] @ wasm://wasm/003744e2:0
- 173 — wasm-function[451] @ wasm://wasm/003744e2:0
- 73 — putImageData @ :-1
- 70 — wasm-function[484] @ wasm://wasm/003744e2:0
- 62 — wasm-function[90] @ wasm://wasm/00d8dd26:0
- 61 — wasm-function[500] @ wasm://wasm/003744e2:0
- 61 — wasm-function[474] @ wasm://wasm/003744e2:0
- 59 — wasm-function[88] @ wasm://wasm/00d8dd26:0

Raw runs and profiles are in `report.json` / `profile.json`.
