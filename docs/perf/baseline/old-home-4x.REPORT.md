# Dune perf — baseline-old-home (old reference)

- Created: 2026-12-04T03:20:05.504Z
- URL: http://127.0.0.1:4867/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 4×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.588 | 59.2 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 142.8 | 7.6 | 0 |

## Top CPU profile frames (first scenario)

- 3185 — (idle) @ :-1
- 552 — update @ http://127.0.0.1:4867/native-ui.mjs?v=20261123-support:121
- 468 — wasm-function[372] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 327 — wasm-function[381] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 288 — wasm-function[313] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 288 — wasm-function[371] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 275 — wasm-function[260] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 230 — (program) @ :-1
- 143 — wasm-function[401] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 133 — wasm-function[419] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 107 — wasm-function[390] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 105 — wasm-function[389] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 95 — wasm-function[435] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 90 — wasm-function[378] @ http://127.0.0.1:4867/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 82 — drawImage @ :-1

Raw runs and profiles are in `report.json` / `profile.json`.
