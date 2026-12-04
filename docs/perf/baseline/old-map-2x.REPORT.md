# Dune perf — baseline-old-map-2x (old reference)

- Created: 2026-12-04T03:27:43.066Z
- URL: http://127.0.0.1:4781/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| map-idle | 0.480 | 59.8 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |
| map-pan | 0.483 | 60.0 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |

## Top CPU profile frames (first scenario)

- 6897 — (idle) @ :-1
- 1161 — wasm-function[248] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 599 — wasm-function[381] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 519 — wasm-function[378] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 482 — wasm-function[260] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 445 — wasm-function[372] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 271 — wasm-function[313] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 216 — wasm-function[371] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 190 — (program) @ :-1
- 157 — wasm-function[401] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 132 — __emscripten_memcpy_js @ http://127.0.0.1:4781/engine/dune_web.js?v=20261123-map-safe-area:0
- 128 — wasm-function[302] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 125 — wasm-function[419] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 94 — wasm-function[352] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 92 — wasm-function[435] @ http://127.0.0.1:4781/engine/dune_web.wasm?v=6a8da54436ec0946:0

Raw runs and profiles are in `report.json` / `profile.json`.
