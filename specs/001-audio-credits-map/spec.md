# Feature Specification: Audio reliability, credits/support, map edge and order reticles

**Feature Branch**: `001-audio-credits-map`

**Created**: 2026-11-30

**Status**: Implemented

**Input**: User feedback: sound starts only sometimes; credits must live in
FILES & OFFLINE, be called «Благодарности» and translated; SUPPORT is needed in
the pause menu; the map edge margin and order indicators were not visible; use
the installed Spec Kit workflow.

## User Scenarios & Testing

### User Story 1 — Sound is always there when play starts (Priority: P1)

The player launches the game (possibly with an installed PWA and a warm core
cache) and starts a mission without extra taps. Music/SFX must be audible and
must honour the saved MUSIC/SOUND levels.

**Why this priority**: without sound the port is not a faithful replacement.

**Independent Test**: launch with saved levels 25/50, go straight to the map;
`audio.stats()` reports `enabled`, `contextState=running`, `music=25`,
`sound=50`; repeat after closing/reopening.

**Acceptance Scenarios**:
1. **Given** a suspended AudioContext after the in-browser build, **When** the
   player taps any control, **Then** the context resumes and audio mode is ON.
2. **Given** saved levels 25/50, **When** the game starts, **Then** the output
   uses those levels (never a forced 100/100).
3. **Given** a long menu/game session, **When** music plays for minutes,
   **Then** there is no periodic drop/ripple (overflow/underrun counters stay 0).

---

### User Story 2 — Credits and Support live in the right places (Priority: P2)

The player opens FILES & OFFLINE and finds «Благодарности» (CREDITS), fully
translated into Russian, and can open it from there. The pause menu and the
FILES & OFFLINE screen provide a working SUPPORT action.

**Independent Test**: in RU, FILES & OFFLINE shows «БЛАГОДАРНОСТИ»; opening it
shows a Russian overlay; pause shows «ПОДДЕРЖАТЬ», which opens the dialog and a
project page on confirm.

---

### User Story 3 — Edge units and orders are visible/selectable (Priority: P2)

At the map border the camera can move into a black overscan strip so units in
the edge row are not hidden under the HUD; selecting a destination shows the
original square/crosshair reticle and confirms an order with a visible pulse;
the armed Palace shows the original attack reticle.

**Independent Test**: reach an armed mission, order a unit: the original 26×26
move reticle appears at the destination (≥600 ms); pan to the border: a black
strip beyond the white map line is visible; arm the Palace: `attack-reticle`
appears at the target.

## Requirements (functional)

- **FR-001**: Audio enable/resume must run on pointerdown, pointerup, touchend,
  click and keydown, and must resume an already-enabled suspended/interrupted
  context without forcing a fixed 100 % level.
- **FR-002**: Cached game cores (OPFS/IndexedDB) must match the deployed
  `expected_game_sha256`; otherwise rebuild. `runtime.wasm`, `reference.json`
  and `py-package.zip` requests must be deploy-versioned.
- **FR-003**: OPTIONS must not contain the credits entry; FILES & OFFLINE must.
- **FR-004**: The credits screen title, intro, sections and close button must
  follow the selected UI language; the Russian word is «БЛАГОДАРНОСТИ», not
  «ТИТРЫ».
- **FR-005**: PAUSE and FILES & OFFLINE must offer a working SUPPORT action.
- **FR-006**: Order feedback duration must be long enough to see (≥600 ms) and
  the reticle must be the original move sprite projected to the destination.
- **FR-007**: Camera bounds must include a limited overscan margin outside the
  mission rectangle so edge units can be moved away from the HUD.

## Success criteria

- Cold/warm launch with immediate play: audio context running in ≥99 % of
  attempts on iPhone Safari and Chrome.
- RU credits screen contains no English strings (except proper names/repo).
- Pause/Files support buttons are visible and open the support dialog.
- Automated regression `tests/browser/legacy-start.mjs` stays green; live Pages
  deploy stays green.

## Assumptions

- SUPPORT opens the public project page (GitHub) — no payment provider is
  configured in the project.
- `ORDER_FEEDBACK_DURATION=620 ms` is enough for visual confirmation on a phone.
