# Dune perf — baseline-old-map (old reference)

- Created: 2026-12-04T03:21:42.052Z
- URL: http://127.0.0.1:4851/
- Commit: 3fde63b1d400294760a3a1d313d6f73c65b29a14
- Runtime: 1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81
- Viewport: 390x844, DPR 3, CPU throttle 4×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| map-idle | 0.920 | 58.7 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |
| map-pan | 0.913 | 59.8 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |

## Top CPU profile frames (first scenario)

- 2092 — wasm-function[248] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 1030 — wasm-function[381] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 955 — wasm-function[378] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 855 — wasm-function[260] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 802 — wasm-function[372] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 696 — (idle) @ :-1
- 425 — wasm-function[313] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 413 — wasm-function[371] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 399 — (program) @ :-1
- 332 — wasm-function[401] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 248 — __emscripten_memcpy_js @ http://127.0.0.1:4851/engine/dune_web.js?v=20261123-map-safe-area:0
- 224 — wasm-function[419] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 217 — wasm-function[302] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 188 — wasm-function[352] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 174 — wasm-function[389] @ http://127.0.0.1:4851/engine/dune_web.wasm?v=6a8da54436ec0946:0

Raw runs and profiles are in `report.json` / `profile.json`.
