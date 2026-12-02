# Audio latency, sync and button feedback (host playback)

Status: **working** — the player's own ROM runs on the path-A runtime and the
host mixes its audio through an `AudioWorklet`.  This document records the
audible defects that were measured on the shipped build, the root causes, the
new playback/feedback design, and the measured acceptance numbers.

Scope: host-only files (`web/host/host.mjs`, `web/host/audio.mjs`,
`web/host/audio-worklet.js`, `web/host/ui-cue.mjs`, `web/byop-boot.mjs`).  The
shipped `runtime/wasm/runtime.wasm`, its ABI, the Z80 translation and the
`DSAV v2` save layout are unchanged.

---

## 1. What the player reported

* Button sounds do not match the press — late, much later, or a different sound;
  it affects every button.
* Occasionally the sound "just starts lagging out of nowhere" and stays late.
* Music sometimes starts to crackle/ripple.

All three were reproduced and measured; they had different causes.

---

## 2. Baseline (pre-fix) measurements

Independent rig: `test-results/audio-fix/rig/` (phone profile 390×844 DPR3,
headless Chrome 158, `AudioContext` 48 kHz, `baseLatency+outputLatency =
37.8 ms`).  Frozen baseline = commit `bc7ded6` (`rig/baseline-web/`).

| measurement | pre-fix |
|---|---|
| Device output backlog (home / map, idle) | **798 / 795 ms** median, max **955 ms** |
| Backlog behaviour | starts 250–330 ms and **grows +277…+407 ms/min** for ~40 s until the native ring saturates; never recovers |
| Native ring dropped frames (`AUDIO_RING_FRAMES` trim) | **39 008 frames = 813 ms in 81.6 s** (continuous crackle source) |
| Emulated clock vs wall clock | **1.01785×** (54.65 M master cycles/s instead of 53.69 M) |
| Host press → `_dune_web_ui_sound()` | 0.3–0.8 ms |
| Native cue request → consumed at the safe poll | 12–32 ms (30 Hz menu poll) |
| **Press → audible device sound** | best class **228–347 ms**, menu route **819–911 ms** |
| HTML-only buttons (`#new-campaign`, BACK, house pick) | first press after boot **played 26.3 s later**; next 6–7 presses coalesced and silent |
| Cue identity | cue 12 for the first **16 presses**, then a sticky flip to cue 25 (a different, much quieter sound) |
| Worklet underruns / overflow | 0 / 0 — the classic counters were green while audio was ~0.8 s late |
| Device-output step p99 (crackle detector) | 9 056–10 440 i16 (0.28–0.32 FS) in the same content bursts where the native ring was trimmed |

Cue-path probe (`test-results/audio-fix/cue/`, Node, no browser): requests are
coalesced into a single flag; a request made before the first main-menu safe
poll is consumed **35.7 s** later on another screen; the cue id is chosen by a
Z80-RAM heuristic (`$1B48..$1B4A`) that flips after 16 playbacks.  The cue is
SFX-class (survives a music-only mute) and is 105–155 ms long, peak ≈ 6 400 i16.

---

## 3. Root causes

1. **Unbounded playback backlog with no rate control.** The old bridge posted
   PCM until a 192 ms high-water mark and reacted on ~100 ms stale worklet
   stats; the emulated machine also advanced **1.78 % faster than the device
   clock** because the host frame loop assumed 32 master cycles per translated
   68000 instruction while the core averages ~76.  Every frame overshot its
   master-cycle budget, the surplus filled the native 32 768-frame ring until
   frames were dropped (audible splices), and the backlog random-walked upwards
   to ~0.8–1.0 s.
2. **One pending cue, no expiry.** `uiSound()` only set a flag that the runtime
   consumed at the next hardcoded "safe poll".  On HTML-only screens there is no
   such poll, so presses coalesced or were replayed seconds later when a native
   poll finally appeared; the cue id heuristic could also flip to a different
   sound.
3. **Transition ducking cut the music before fading.** The old `setTurbo(true)`
   dropped the worklet ring immediately and then ramped the output gain, so the
   music disappeared on the first quantum (audible cut at screen switches).

---

## 4. New design

### 4.1 Host clock (web/host/host.mjs)

The rAF loop now plans instruction batches from a running **real
cycles-per-instruction estimate** (`web/host/step-planner.mjs::planStepBlock`),
steps a single instruction near the frame target, and pays any
instruction-boundary overshoot out of the next frame (`clockCarry`).  Measured in the browser: emulation/wall =
**0.99993** (was 1.01785), native-ring drops **0** in 8 s.

### 4.2 Playback bridge (web/host/audio.mjs + audio-worklet.js)

* 16 384-frame Float32 ring (0.34 s capacity) but the bridge keeps only
  `targetFrames` (**base 2048 frames = 42.7 ms**) queued.
* `pump()` posts only enough PCM to hold the backlog; audio produced faster than
  the device clock (test fast-forward, a stall followed by catch-up) is drained
  and dropped, never queued.  A per-frame `frameMs` hint raises the cushion
  *before* a slow/throttled display starves the worklet, up to a bounded
  8 192 frames (170 ms), and walks it back to the base when healthy.
* The worklet's queue-depth **servo** adjusts the resampling ratio by at most
  ±0.3 % (pitch-invisible) to hold the backlog at the target, so producer/device
  clock drift no longer accumulates as latency.
* 5 ms fade-in on (re)prime, 2.7 ms fade-out on a real underrun, crossfade after
  a producer discontinuity; the device gain node fades turbo/flush transitions.
  `setTurbo(true)` now ducks the output first and only then tells the worklet
  that starvation is intended.
* Telemetry on every render-clock report: `receivedFrames`, `consumedFrames`,
  `queued`, `underruns`, `overflowFrames`, `sfxFrames`, `rateAdjust`.
  `audio.stats()` exposes `queueFrames`, `targetFrames`, `queueMs`, `latencyMs`,
  `droppedFrames`, `underruns`, `overflows`.

### 4.3 Instant, consistent button feedback (web/host/ui-cue.mjs)

The game's own menu cue (SFX-class, from the player's ROM) is captured **once on
the device**: the bridge waits for the native main-menu input poll (menu theme
start), mutes *music only* for ~0.8 s, plays the original wrapper cue through the
native synth, records the 48 kHz PCM out of the runtime ring, trims it with a
fade-in/out, and stores it in OPFS next to the generated core (keyed by
ROM+core SHA; never committed or uploaded — it is the player's own ROM audio
data on their own device).  Later launches load the cached sample immediately.

Every button then plays that sample from the worklet's mixer
(`playSfx()` → `{type:'sfx'}` → mixed in the current render quantum), which
**bypasses the PCM queue entirely**:

* `pointerdown` on a button → one cue in ≤ ~1 audio quantum;
* the legacy `_dune_web_ui_sound()` on the following `click` is de-duplicated
  (`DEDUPE_MS = 160`), so one press = one sound (keyboard activation also works);
* the host SOUND level is respected (0 = silent, 50 = half gain);
* the cue is byte-identical on every press (no heuristic, no drift);
* until the capture exists (first-ever session only) the original request path
  is used **only** in scenes where it is consumed within 1–2 native frames;
  elsewhere the press is silent instead of scheduling a sound for a later
  screen.

---

## 5. Results (candidate build, independent rig)

`test-results/audio-fix/rig/FIXED-REPORT.md` (round 1, snapshot
`fixed-web/` 08:51) and round 2 after the host-clock/strategy fixes.

| criterion | pre-fix | after fix |
|---|---|---|
| Press → device sound (menu/pause buttons) | 228–347 ms | **9.1 ms median, 11.8 ms p90, 13.9 ms max** (88 presses; +37.8 ms reported output latency = 46.9 ms audible) |
| Press → device sound (HTML frontend routes) | 820–911 ms | same **~9-14 ms** (worklet SFX path, bypasses the queue) |
| Missing / coalesced cues | 7 of 8 presses on home | **0 / 88** |
| Stale cue after another action | 26.3 s | **0 / 88** |
| Cue identity across presses | flips after 16 presses | **78/78 bit-identical, correlation 1.000000** |
| Idle output backlog | 798–955 ms, growing | **~55–100 ms, no growth** (host clock now wall-locked, native drops 0) |
| Native-ring dropped frames | 39 008 / 81.6 s | **0** |
| Underruns at 4× CPU throttle | n/a (saturated) | 0 (6×: further tuning in round 2) |
| Music after capture | — | audible, levels restored (`rms ≈ 0.09`) |
| Cached cue after reload | — | loaded from OPFS (`captures: 0`), first press ~16 ms |

Verification assets (not committed): `test-results/audio-fix/rig/REPORT.md`
(baseline), `FIXED-REPORT.md` (fix), `test-results/audio-fix/cue/REPORT.md`
(cue path), raw JSON + WAV samples.

### Automated tests

* `node --test tests/host/audio-latency.test.mjs` — worklet priming, servo
  convergence, underrun fade/recovery, overflow trimming, flush/mute, SFX
  mixing, bridge backlog bounding, adaptive cushion, turbo drain.
* `node --test tests/host/ui-cue.test.mjs` — capture analysis, cache format,
  one-cue-per-press dedupe, native fallback gating, capture level restore.
* `node --test tests/host/host-clock.test.mjs` — host frame-loop clock
  accounting (measured emulation/wall ≈ 1.000 and the old bug >1 %).
* Browser: `DUNE_ROM=... node --test tests/host/audio.test.mjs`,
  `node tests/browser/menu-transitions.mjs`, plus the rig A/B above.

---

## 6. Known limitations

* **First-ever session**: the original cue can only be captured when the native
  main menu reaches its input poll (a few seconds into the intro; the rig
  measured the first safe poll at ~36 s of emulated time on a fresh boot).
  Until then HTML-button presses are silent (by design: a queued native cue can
  otherwise play 30 s later).  Once captured, the sample is cached in OPFS and
  later launches are instant from the first press.
* Capture needs one native menu cue: if the player disabled SOUND in the game's
  native options, or uses an unknown ROM revision whose menu never exposes a
  clean cue, the code keeps the prompt-poll fallback (and gives up after 6
  attempts instead of flushing audio forever).
* The cue sample is 48 kHz (same as the runtime); the worklet resamples it to the
  device rate like the PCM stream.
* The rig is headless Chrome on a desktop; the real-device numbers (iPhone
  Safari/OPFS, Android Chrome) still need a device check.
* 6× CDP CPU throttling is an extreme, synthetic slowdown of the main thread; it
  is used as a stress bound, not as a phone model.
