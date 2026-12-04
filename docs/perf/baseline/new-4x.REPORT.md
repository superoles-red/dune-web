# Dune perf — baseline-new

- Created: 2026-12-04T03:18:41.764Z
- URL: http://127.0.0.1:4831/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 4×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.812 | 58.7 | 16.67 | 56.0 | 0.0 | 0.0 | 0.0 | 631.8 | 184.4 | 334.9 | 8.4 | 3 |
| map-idle | 0.995 | 33.3 | 33.34 | 0.0 | 32.4 | 4661.2 | 273.5 | 0.0 | 167.0 | 862.2 | 192.4 | 10 |
| map-pan | 0.996 | 30.9 | 33.34 | 0.0 | 30.5 | 3461.7 | 207.5 | 0.0 | 132.5 | 649.3 | 181.2 | 14 |
| map-audio-off | 0.995 | 34.6 | 33.34 | 0.0 | 33.5 | 4780.4 | 283.0 | 0.0 | 7.3 | 890.6 | 198.8 | 14 |

## Top CPU profile frames (first scenario)

- 1737 — (idle) @ :-1
- 687 — update @ http://127.0.0.1:4831/native-ui.mjs?v=8aedb45fdb2c:124
- 417 — wasm-function[361] @ wasm://wasm/003744e2:0
- 397 — drawFrame @ http://127.0.0.1:4831/host/host.mjs?v=8aedb45fdb2c:772
- 394 — wasm-function[358] @ wasm://wasm/003744e2:0
- 372 — wasm-function[475] @ wasm://wasm/003744e2:0
- 359 — (program) @ :-1
- 354 — wasm-function[451] @ wasm://wasm/003744e2:0
- 336 — wasm-function[300] @ wasm://wasm/003744e2:0
- 198 — wasm-function[37] @ wasm://wasm/00d8dd26:0
- 176 — putImageData @ :-1
- 150 — wasm-function[484] @ wasm://wasm/003744e2:0
- 128 — wasm-function[474] @ wasm://wasm/003744e2:0
- 122 — wasm-function[364] @ wasm://wasm/003744e2:0
- 122 — drawImage @ :-1

Raw runs and profiles are in `report.json` / `profile.json`.
