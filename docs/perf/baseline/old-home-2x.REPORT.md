# Dune perf — baseline-old-home-2x (old reference)

- Created: 2026-12-04T03:26:08.275Z
- URL: http://127.0.0.1:4782/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 0.260 | 59.8 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 135.6 | 7.3 | 0 |

## Top CPU profile frames (first scenario)

- 5118 — (idle) @ :-1
- 282 — update @ http://127.0.0.1:4782/native-ui.mjs?v=20261123-support:121
- 240 — wasm-function[372] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 157 — wasm-function[381] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 149 — wasm-function[313] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 141 — wasm-function[260] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 129 — wasm-function[371] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 93 — (program) @ :-1
- 73 — wasm-function[401] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 61 — wasm-function[419] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 48 — wasm-function[389] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 45 — wasm-function[390] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 42 — wasm-function[435] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 32 — wasm-function[373] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 28 — wasm-function[378] @ http://127.0.0.1:4782/engine/dune_web.wasm?v=6a8da54436ec0946:0

Raw runs and profiles are in `report.json` / `profile.json`.
