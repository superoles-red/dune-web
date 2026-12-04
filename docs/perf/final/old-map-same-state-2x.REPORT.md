# Dune perf — old-map-same-state-2x (old reference)

- Created: 2026-12-04T05:28:24.129Z
- URL: http://127.0.0.1:4768/
- Commit: 14dfa01eaf310ff3014f55d72b1d644e5f9b05f2
- Runtime: c4fc9e18b395eeadaf660494aa993214d52300f251aa0bb90972e1f407b79364
- Viewport: 390x844, DPR 3, CPU throttle 2×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| map-idle | 0.444 | 59.8 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |
| map-pan | 0.458 | 60.0 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |

## Top CPU profile frames (first scenario)

- 5876 — (idle) @ :-1
- 928 — wasm-function[248] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 510 — wasm-function[381] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 433 — wasm-function[260] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 402 — wasm-function[378] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 368 — wasm-function[372] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 221 — (program) @ :-1
- 217 — wasm-function[313] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 196 — wasm-function[371] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 144 — wasm-function[401] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 114 — wasm-function[419] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 94 — wasm-function[435] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 89 — __emscripten_memcpy_js @ http://127.0.0.1:4768/engine/dune_web.js?v=20261123-map-safe-area:0
- 79 — wasm-function[390] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 79 — wasm-function[389] @ http://127.0.0.1:4768/engine/dune_web.wasm?v=6a8da54436ec0946:0

Raw runs and profiles are in `report.json` / `profile.json`.
