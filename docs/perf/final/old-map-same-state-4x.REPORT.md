# Dune perf — old-map-same-state-4x (old reference)

- Created: 2026-12-04T04:28:18.192Z
- URL: http://127.0.0.1:4716/
- Commit: 25bca33592d885a6462fb43a7302374e59db8ced
- Runtime: c5c35e0f7485cdac85fd44956101607130f8c3ddd488a81b364cf1aec2f79d28
- Viewport: 390x844, DPR 3, CPU throttle 4×
- Runs: 3

| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| map-idle | 0.791 | 59.3 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |
| map-pan | 0.807 | 59.9 | 16.67 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |

## Top CPU profile frames (first scenario)

- 2316 — (idle) @ :-1
- 1910 — wasm-function[248] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 1075 — wasm-function[381] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 859 — wasm-function[260] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 749 — wasm-function[372] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 637 — wasm-function[378] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 487 — wasm-function[313] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 414 — wasm-function[371] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 280 — wasm-function[401] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 233 — (program) @ :-1
- 215 — wasm-function[419] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 185 — wasm-function[435] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 184 — wasm-function[390] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 181 — wasm-function[389] @ http://127.0.0.1:4716/engine/dune_web.wasm?v=6a8da54436ec0946:0
- 179 — __emscripten_memcpy_js @ http://127.0.0.1:4716/engine/dune_web.js?v=20261123-map-safe-area:0

Raw runs and profiles are in `report.json` / `profile.json`.
