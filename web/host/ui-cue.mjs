/* Instant, consistent button feedback for the BYOP shell.
 *
 * The legacy shell calls ``Module._dune_web_ui_sound()`` on every HTML button
 * click.  Inside the runtime that only queues a request, and the original game
 * plays the cue at the next native menu poll: 0-33 ms of emulated time, plus the
 * playback queue -- and the cue id is chosen by a heuristic that can flip while
 * the machine runs, so the player heard clicks arrive late or with a different
 * sound.
 *
 * This module captures the game's own cue once from the player's ROM (native
 * YM2612/PSG audio, on the device, never committed) and replays it from the
 * AudioWorklet immediately on pointerdown.  Nothing game-derived leaves the
 * device; the cached sample lives next to the generated core in OPFS.
 *
 * Capture strategy:
 *   1. already cached for this ROM/core -> use it;
 *   2. first launch: wait until the native main menu actually reaches its input
 *      poll (that is when the menu theme starts), then mute *music only* for
 *      ~0.8 s, trigger the original cue once, record it and restore the level.
 *      The menu theme starts about a second later; no mid-track cut;
 *   3. if the audio bridge was unlocked long after the menu appeared, or the
 *      main poll is not usable, wait for a naturally quiet native screen
 *      (briefing, pause, tutorial) and capture there without touching levels;
 *   4. never found one -> keep the original request path, restricted to scenes
 *      whose poll consumes it in 1-2 frames (a request queued during the intro
 *      can otherwise play 30+ s later on another screen).
 */
const CUE_MAGIC = 0x31435544; // "DUC1" little-endian
const CUE_VERSION = 1;
const CUE_MAX_FRAMES = 48000 * 0.5; // never cache more than 0.5 s
const CUE_MIN_FRAMES = 48000 * 0.04; // 40 ms minimum for a click
const CAPTURE_MS = 1100;
const CAPTURE_PREROLL_MS = 250;
const DEDUPE_MS = 160;
const HEADER_BYTES = 16; // magic u32, version u16, flags u16, rate u32, frames u32

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

/** Little-endian header: magic, version, flags, rate, frames. */
export function encodeCue(cue, rate = 48000) {
  const bytes = new Uint8Array(HEADER_BYTES + cue.length * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, CUE_MAGIC, true);
  view.setUint16(4, CUE_VERSION, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, rate, true);
  view.setUint32(12, cue.length / 2, true);
  bytes.set(new Uint8Array(cue.buffer, cue.byteOffset, cue.byteLength), HEADER_BYTES);
  return bytes;
}

/** Returns an Int16Array (interleaved stereo) or null for an invalid cache. */
export function decodeCue(bytes, expectedRate = 48000) {
  if (!bytes || bytes.byteLength < HEADER_BYTES + CUE_MIN_FRAMES * 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== CUE_MAGIC) return null;
  if (view.getUint16(4, true) !== CUE_VERSION) return null;
  if (view.getUint32(8, true) !== expectedRate) return null;
  const count = view.getUint32(12, true);
  if (!Number.isFinite(count) || count < CUE_MIN_FRAMES || count > CUE_MAX_FRAMES) return null;
  if (bytes.byteLength < HEADER_BYTES + count * 2) return null;
  const cue = new Int16Array(count * 2);
  const source = new Uint8Array(bytes.buffer, bytes.byteOffset + HEADER_BYTES, count * 2);
  new Uint8Array(cue.buffer).set(source);
  return cue;
}

/** Find the cue inside a captured PCM stream and trim it to a click sample. */
export function analyzeCapturedCue(chunks, { rate = 48000 } = {}) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  if (total < rate * 0.15 * 2) return null;
  const all = new Int16Array(total);
  let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.length; }
  const frames = total >> 1;
  const block = Math.round(rate * 0.005); // 5 ms analysis blocks
  const blockCount = Math.floor(frames / block);
  const rms = new Float64Array(blockCount);
  let maxRms = 0;
  for (let b = 0; b < blockCount; b += 1) {
    let sum = 0;
    const start = b * block * 2;
    for (let i = 0; i < block * 2; i += 1) { const s = all[start + i]; sum += s * s; }
    rms[b] = Math.sqrt(sum / (block * 2));
    if (rms[b] > maxRms) maxRms = rms[b];
  }
  if (maxRms < 120) return null; // nothing audible in the capture window
  const threshold = Math.max(120, maxRms * 0.12);
  let onset = -1;
  for (let b = 3; b < blockCount; b += 1) { if (rms[b] >= threshold) { onset = b; break; } }
  if (onset < 0) return null;
  // Trailing edge: stop after the cue has been quiet for ~20 ms, cap 350 ms.
  let last = onset;
  let quiet = 0;
  const cap = Math.min(blockCount, onset + Math.round(0.35 * rate / block));
  for (let b = onset + 1; b < cap; b += 1) {
    if (rms[b] >= threshold * 0.6) { last = b; quiet = 0; } else if (++quiet >= Math.round(0.02 * rate / block)) break;
  }
  // A clean cue decays back to silence inside the capture window. Continuous
  // energy (music/SFX leak while the capture mutes only one class) must be
  // rejected instead of baked into the button sound.
  if (last >= blockCount - 3) return null;
  let from = Math.max(0, (onset - 1) * block);
  let to = Math.min(frames, (last + 2) * block);
  if (to - from < rate * 0.035) to = Math.min(frames, from + Math.round(rate * 0.035));
  const out = new Int16Array((to - from) * 2);
  out.set(all.subarray(from * 2, to * 2));
  // 3 ms fade in/out: the captured start may be mid-waveform; the player must
  // never hear a click from the click.
  const fade = Math.min(Math.round(rate * 0.003), (out.length >> 1) - 1);
  for (let i = 0; i < fade; i += 1) {
    const gain = i / fade;
    out[i * 2] = Math.round(out[i * 2] * gain);
    out[i * 2 + 1] = Math.round(out[i * 2 + 1] * gain);
    const j = (out.length >> 1) - 1 - i;
    out[j * 2] = Math.round(out[j * 2] * gain);
    out[j * 2 + 1] = Math.round(out[j * 2 + 1] * gain);
  }
  if (out.length / 2 < CUE_MIN_FRAMES) return null;
  if (out.length / 2 > CUE_MAX_FRAMES) return out.slice(0, CUE_MAX_FRAMES * 2);
  return out;
}

/**
 * Owns the captured cue: cache, capture state machine and the shell hook.
 *
 * ``cache`` is ``{load: async () => Uint8Array|null, save: async (bytes) => void}``
 * so the shell keeps its OPFS/IndexedDB layout; ``module`` is the Module facade
 * whose ``_dune_web_ui_sound`` is wrapped.
 */
export class UiCue {
  constructor({
    host,
    audio,
    module,
    exports = null,
    cache = null,
    rate = 48000,
    log = () => {},
    now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    captureMs = CAPTURE_MS,
    prerollMs = CAPTURE_PREROLL_MS,
    captureLimit = 256,
    quietWindowMs = 900,
    deferredMs = 20000,
  } = {}) {
    this.host = host;
    this.audio = audio;
    this.module = module;
    this.exports = exports || host?.exports || null;
    this.cache = cache;
    this.rate = rate;
    this.log = log;
    this.now = now;
    // Capture timing must use the real wall clock even when tests inject a
    // deterministic ``now`` for the dedupe logic.
    this.wallNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.captureMs = captureMs;
    this.prerollMs = prerollMs;
    this.captureLimit = captureLimit;
    this.quietWindowMs = quietWindowMs;
    this.deferredMs = deferredMs;
    this.cue = null;
    this.installed = false;
    this.capturing = false;
    this.attempts = 0;
    this.lastPressAt = -1e9;
    this.lastPlayAt = -1e9;
    this.timer = 0;
    this.realUiSound = null;
    this.introMusicMuted = false;
    this.campaign = null;
    this.initAt = this.now();
    this.nextAttemptAt = 0;
    this.deferredSince = 0;
    this.quietSince = 0;
    this.captureStats = { loaded: false, captures: 0, failures: 0, lastError: null, mode: null };
  }

  get ready() {
    return Boolean(this.cue && this.cue.length);
  }

  /** Install the instant-feedback hooks. Idempotent. */
  install() {
    if (this.installed || !this.module) return this;
    this.installed = true;
    const previous = this.module._dune_web_ui_sound;
    this.realUiSound = typeof previous === 'function'
      ? previous
      : () => this.exports?.dune_web_ui_sound?.();
    this.module._dune_web_ui_sound = () => {
      const at = this.now();
      // The pointerdown hook already played this press; do not double it.
      if (this.ready && at - this.lastPressAt < DEDUPE_MS) return 1;
      if (this.play()) return 1;
      // Before the cue is captured, fall back to the original request only
      // where it is consumed at the next menu poll (~1-2 native frames). A
      // request queued during the intro/map can otherwise be played many
      // seconds later (measured: 35.7 s of emulated time at boot), which the
      // player hears as a click arriving with the wrong screen/sound.
      if (!this.#fallbackPrompt(this.campaign || this.#campaign())) return 0;
      try { return this.realUiSound(); } catch { return 0; }
    };
    this.pointerListener = (event) => {
      if (event?.isPrimary === false) return;
      if (event?.button !== undefined && event.button > 0) return;
      const target = event?.target?.closest?.('button');
      if (!target || target.disabled) return;
      this.play();
    };
    try { globalThis.addEventListener?.('pointerdown', this.pointerListener, { capture: true, passive: true }); } catch { /* non-browser */ }
    return this;
  }

  /** Play the captured cue now; returns false when the native path must be used. */
  play({ gain = null } = {}) {
    if (!this.ready || !this.audio?.enabled) return false;
    if ((this.audio.sound ?? 100) <= 0) return false;
    if (this.audio.context && this.audio.context.state !== 'running') return false;
    const at = this.now();
    if (at - this.lastPlayAt < 30) return true; // a fast double-tap is one cue
    this.lastPlayAt = at;
    this.lastPressAt = at;
    const level = gain === null ? (this.audio.sound ?? 100) / 100 : gain;
    return this.audio.playSfx(this.cue, { gain: level });
  }

  /** Load the cached cue and start looking for a capture opportunity. */
  async init() {
    this.install();
    await this.#loadCache();
    this.#startPolling();
    return this.ready;
  }

  async destroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
    try { globalThis.removeEventListener?.('pointerdown', this.pointerListener, { capture: true }); } catch { /* ignore */ }
    if (this.module && this.realUiSound) this.module._dune_web_ui_sound = this.realUiSound;
  }

  #startPolling() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.ready) { clearInterval(this.timer); this.timer = 0; return; }
      this.#tick().catch((error) => { this.captureStats.lastError = String(error?.message ?? error); });
    }, 250);
  }

  /** True where the native cue request is consumed at the next 33 ms poll. */
  #fallbackPrompt(campaign) {
    if (!campaign || campaign.fault) return false;
    if (campaign.sceneReady !== true || campaign.inputKind === 'transition') return false;
    return ['main', 'options', 'pause'].includes(campaign.scene);
  }

  #campaign() {
    try {
      const pointer = this.exports?.dune_web_campaign_json?.();
      if (!pointer) return null;
      const text = typeof this.host?.readCString === 'function'
        ? this.host.readCString(pointer)
        : (typeof this.module?.UTF8ToString === 'function' ? this.module.UTF8ToString(pointer) : '');
      return text ? JSON.parse(text) : null;
    } catch { return null; }
  }

  async #loadCache() {
    if (!this.cache?.load) return false;
    try {
      const bytes = await this.cache.load();
      const cue = decodeCue(bytes, this.rate);
      if (cue) {
        this.audio?.setSfxSample?.(cue);
        this.cue = cue;
        this.captureStats.loaded = true;
        this.log('loaded cached UI cue', cue.length / 2, 'frames');
        return true;
      }
    } catch (error) { this.captureStats.lastError = `cache: ${error?.message ?? error}`; }
    return false;
  }

  /** Public single poll step (also used by the browser acceptance probe). */
  tick() {
    return this.#tick();
  }

  /** Capture once, now (also used by the browser acceptance probe). */
  captureNow(options = {}) {
    return this.#capture(options);
  }

  async #tick() {
    if (this.ready || this.capturing || !this.audio?.enabled) return;
    // SOUND=0: the player asked for no feedback; do not capture (or mute/flush)
    // and do not fall back to the native cue either.
    if ((this.audio.sound ?? 100) <= 0) return;
    // A single capture is enough. If the native menu never gives a clean cue
    // (odd ROM revision, muted native SFX option), stop trying and keep the
    // prompt-poll native fallback instead of flushing the audio every second.
    if (this.attempts >= 6) return;
    const at = this.now();
    if (at < this.nextAttemptAt) return;
    const campaign = this.#campaign();
    this.campaign = campaign;
    if (!campaign || campaign.fault) return;
    const scene = campaign.scene || 'unknown';
    // Exactly the state where the original cue request is consumed at the next
    // 33 ms poll (also the moment the native main-menu theme starts).
    const mainReady = scene === 'main' && campaign.sceneReady === true && campaign.inputKind === 'main';
    if (mainReady) {
      const audible = this.audio.audibleRecently?.(700) === true;
      if (!audible) {
        await this.#capture({ muteMusic: false, mode: 'main-silent' });
        return;
      }
      // Audio unlocked long after the menu appeared (iOS gesture after a long
      // build): do not cut whatever is playing; wait for a quiet screen, with a
      // one-time deferred fallback if the player just sits on the home screen.
      if (at - this.initAt > 45000) {
        this.deferredSince ||= at;
        if (at - this.deferredSince > this.deferredMs && at - this.lastPressAt > 4000) {
          await this.#capture({ muteMusic: true, mode: 'main-deferred-muted' });
        }
        return;
      }
      // First launch: mute only the music (the cue is SFX-class) for the short
      // recording; the menu theme then starts ~0.8 s late instead of being cut.
      await this.#capture({ muteMusic: true, mode: 'main-muted' });
      return;
    }
    // A naturally quiet screen is a free capture window (no level change).
    const quietScenes = ['pause', 'briefing', 'house_briefing', 'campaign', 'tutorial', 'results', 'options'];
    if (quietScenes.includes(scene) && this.audio.audibleRecently?.(800) !== true) {
      this.quietSince ||= at;
      if (at - this.quietSince > this.quietWindowMs) {
        this.quietSince = 0;
        await this.#capture({ muteMusic: false, mode: `quiet:${scene}` });
      }
    } else {
      this.quietSince = 0;
    }
  }

  #muteMusicForCapture() {
    if (!this.audio) return;
    this.previousLevels = { music: this.audio.music, sound: this.audio.sound };
    this.introMusicMuted = true;
    try { this.audio.setLevels(0, this.audio.sound); } catch { /* ignore */ }
  }

  #restoreLevels() {
    if (!this.audio || !this.introMusicMuted) return;
    this.introMusicMuted = false;
    const levels = this.previousLevels || { music: 100, sound: this.audio.sound };
    try { this.audio.setLevels(levels.music, levels.sound); } catch { /* ignore */ }
  }

  async #capture({ muteMusic = false, mode = 'capture' } = {}) {
    if (this.capturing) return false;
    this.capturing = true;
    this.attempts += 1;
    this.captureStats.mode = mode;
    const started = this.now();
    let capture = null;
    let previousLimit = null;
    let hadCaptureHook = false;
    let muteTimer = 0;
    const muteForCapture = muteMusic || this.introMusicMuted;
    try {
      if (muteForCapture) {
        if (!this.previousLevels) this.#muteMusicForCapture();
        else { this.introMusicMuted = true; }
        // The legacy shell re-applies the user's saved level from the native
        // settings poll; keep music muted until the recording is done or a
        // continuous music bed ends up in the captured "click".
        try { this.audio.setLevels(0, this.audio.sound); } catch { /* ignore */ }
        muteTimer = setInterval(() => {
          try { if (this.capturing) this.audio.setLevels(0, this.audio.sound); } catch { /* ignore */ }
        }, 100);
        await sleep(this.prerollMs);
      }
      // Drop queued music tail so the recording starts from silence.
      try { this.audio.flush({ smooth: false }); } catch { /* ignore */ }
      await sleep(this.prerollMs);
      capture = [];
      hadCaptureHook = '__DUNE_AUDIO_CAPTURE__' in globalThis;
      previousLimit = globalThis.__DUNE_AUDIO_CAPTURE_LIMIT__;
      globalThis.__DUNE_AUDIO_CAPTURE__ = capture;
      globalThis.__DUNE_AUDIO_CAPTURE_LIMIT__ = this.captureLimit;
      try { this.exports?.dune_web_ui_sound?.(); } catch { /* ignore */ }
      // Stop as soon as a complete transient (onset + tail silence) is in the
      // recording; a long fixed wait keeps the music muted longer than needed.
      const deadline = this.wallNow() + this.captureMs;
      let cue = null;
      while (this.wallNow() < deadline) {
        await sleep(60);
        cue = analyzeCapturedCue(capture, { rate: this.rate });
        if (cue) break;
      }
      globalThis.__DUNE_AUDIO_CAPTURE__ = null;
      globalThis.__DUNE_AUDIO_CAPTURE_LIMIT__ = previousLimit;
      if (!cue) {
        this.captureStats.failures += 1;
        this.captureStats.lastError = `no cue in ${capture.length} packets (${mode})`;
        this.log('capture failed', mode, this.captureStats.lastError);
      } else {
        this.cue = cue;
        this.audio?.setSfxSample?.(cue);
        this.captureStats.captures += 1;
        this.log('captured UI cue', cue.length / 2, 'frames in', Math.round(this.now() - started), 'ms', `(${mode})`);
        this.#persist();
      }
      return Boolean(cue);
    } finally {
      if (muteTimer) clearInterval(muteTimer);
      if (capture) {
        globalThis.__DUNE_AUDIO_CAPTURE__ = null;
        globalThis.__DUNE_AUDIO_CAPTURE_LIMIT__ = previousLimit;
        void hadCaptureHook;
      }
      this.#restoreLevels();
      this.previousLevels = null;
      this.capturing = false;
      // Never hammer the audio with repeated muted capture attempts.
      this.nextAttemptAt = this.wallNow() + (this.ready ? 0 : 3000);
    }
  }

  #persist() {
    if (!this.cache?.save || !this.ready) return;
    try {
      const bytes = encodeCue(this.cue, this.rate);
      this.cache.save(bytes).then(
        () => this.log('cached UI cue', bytes.byteLength, 'bytes'),
        (error) => this.log('cannot cache UI cue:', error?.message ?? error),
      );
    } catch (error) { this.log('cannot encode UI cue:', error?.message ?? error); }
  }

  snapshot() {
    return {
      ready: this.ready,
      frames: this.cue ? this.cue.length / 2 : 0,
      installed: this.installed,
      capturing: this.capturing,
      attempts: this.attempts,
      introMusicMuted: this.introMusicMuted,
      ...this.captureStats,
    };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
