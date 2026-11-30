# Tasks: Audio reliability, credits/support, map edge and order reticles

**Input**: specs/001-audio-credits-map/{spec.md,plan.md}

## Phase 1 — Audio

- [x] T001 Add saved-level audio enable/resume plus multi-gesture unlock in `web/byop-boot.mjs`.
- [x] T002 Add visible-page audio watchdog and PCM backpressure in `web/byop-boot.mjs`, `web/host/audio.mjs`.
- [x] T003 Widen native/worklet rings and run the runtime builder patch (`tools/build_runtime.py`, `vendor/rearrakis/genesis_recompiler/audio_state.h`).
- [x] T004 Version runtime/reference/py-package requests and validate cached/built cores against `reference.json` (`web/byop-boot.mjs`, `web/recompiler.worker.js`).

## Phase 2 — Credits and Support

- [x] T005 Move CREDITS from OPTIONS to FILES & OFFLINE; live language label (`web/game-ui.mjs`).
- [x] T006 Remove the duplicate `CREDITS→ТИТРЫ` override for our entry; keep native credits translation (`web/locale-ui-ru.mjs`).
- [x] T007 Implement SUPPORT dialog + project link; wire pause, platform, options, home (`web/game-ui.mjs`, `web/browser-features.mjs`).

## Phase 3 — Map and indicators

- [x] T008 Extend camera bounds with a limited overscan margin (`runtime/adapters/em_web_camera.h`).
- [x] T009 Extend order-feedback visibility to 620 ms and keep original reticle projection (`web/order-feedback.mjs`).
- [x] T010 Add MAP_PROBE coverage to `tests/browser/legacy-start.mjs` (reticle + camera pan evidence).

## Phase 4 — Verification and deploy

- [x] T011 Fresh-profile `LEGACY-START OK`; live Pages `LEGACY-START OK`.
- [x] T012 Capture evidence screenshots in `test-results/parity/`.
- [x] T013 Rebuild runtime after final camera change, refresh game reference, rerun CI/deploy.
