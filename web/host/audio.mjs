/* Dune path-A audio bridge: runtime.wasm PCM -> AudioWorklet.
 *
 * The shipped ``runtime/wasm/runtime.wasm`` already contains the original
 * YM2612 (ymfm) + PSG synthesizer and the translated Z80 driver; this module
 * only turns audio mode ON and drains the native 48 kHz stereo ring into an
 * AudioWorklet (web/host/audio-worklet.js).  No emulation state is duplicated
 * in JS: samples, mixing, DC removal and voice levels stay native.
 *
 * Latency contract (this is what the player hears):
 *   - the worklet is kept at a small, *stable* backlog (``targetFrames``,
 *     default 4096 frames = 85.3 ms) and its queue-depth servo removes the
 *     slow producer/device clock drift that used to make the lag appear "out of
 *     nowhere" and stay;
 *   - the bridge posts only enough PCM to hold that backlog.  Audio produced
 *     faster than the device clock (main-thread catch-up after a stall, test
 *     fast-forward) is drained and dropped instead of being queued forever, so
 *     the output latency can never creep up;
 *   - the backlog target adapts only within a bounded window after real
 *     underruns (max ``maxTargetFrames``) and walks back down when the device
 *     is healthy again;
 *   - button/global UI cues are mixed by the worklet itself when a captured
 *     sample is available (``playSfx``), bypassing the queue entirely.
 *
 * The two runtime exports this bridge needs live in
 * ``tools/wasm_runtime/src/dune_rt_audio.inc``:
 *
 *   dune_rt_set_audio_mode(3)    -> AUDIO_ON (Z80 scheduler + synthesis)
 *   dune_rt_audio_pop(ptr, n)    -> drain up to n interleaved i16 stereo frames
 */

export const AUDIO_RATE = 48000;
export const MUSIC_LEVELS = Object.freeze([100, 50, 25, 10, 0]);

const DEFAULT_WORKLET_URL = new URL('./audio-worklet.js', import.meta.url);

/** Requested jitter cushion: 1024 frames per chunk, 2 chunks of backlog. */
const DEFAULT_CHUNK_FRAMES = 1024;
// 4096 frames (85.3 ms) still under-ran at a 4x CPU throttle when the map
// saturated the main thread; 6144 frames (128 ms) stays below the old SDL
// jitter buffer and survives a screenshot/GC-scale stall.
const DEFAULT_TARGET_FRAMES = 6144;
const MAX_TARGET_FRAMES = 8192;
const MIN_TARGET_FRAMES = 1024;

export class AudioUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AudioUnavailableError';
  }
}

function clampLevel(value) {
  const level = Number(value);
  return MUSIC_LEVELS.includes(level) ? level : 100;
}

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

/**
 * Native-runtime audio bridge.
 *
 * ``host`` is any object with ``exports`` (WebAssembly exports object) and
 * ``memory`` (the runtime's imported ``WebAssembly.Memory``); ``DuneHost`` from
 * host.mjs satisfies this.  It is attached lazily so tests can construct the
 * bridge before boot.
 */
export class DuneAudio {
  constructor({
    host = null,
    workletUrl = DEFAULT_WORKLET_URL,
    chunkFrames = DEFAULT_CHUNK_FRAMES,
    targetFrames = DEFAULT_TARGET_FRAMES,
    music = 100,
    sound = 100,
    audioContextFactory = null,
  } = {}) {
    this.host = host;
    this.workletUrl = workletUrl;
    this.chunkFrames = Math.max(256, Math.min(4096, Math.floor(chunkFrames)));
    this.baseTargetFrames = clamp(Math.floor(targetFrames), MIN_TARGET_FRAMES, MAX_TARGET_FRAMES);
    this.targetFrames = this.baseTargetFrames;
    this.maxTargetFrames = MAX_TARGET_FRAMES;
    this.music = clampLevel(music);
    this.sound = clampLevel(sound);
    this.audioContextFactory = audioContextFactory;
    this.context = null;
    this.node = null;
    this.outputGain = null;
    this.scratchPointer = 0;
    this.turbo = false;
    this.suspended = false;
    this.gainLevel = 1;
    this.unmuteTimer = 0;
    this.muteTimer = 0;
    this.pumpTimer = 0;
    this.moduleLoaded = false;
    this.enabled = false;
    this.workletReady = false;
    // Backlog accounting: ``postedFrames`` is cumulative host output,
    // ``receivedFrames``/``queued`` come from the worklet's render clock.
    this.postedFrames = 0;
    this.pendingDiscontinuity = false;
    this.workletStats = {
      frames: 0, // render-clock output frames (cumulative)
      receivedFrames: 0,
      consumedFrames: 0,
      queued: 0,
      targetFrames: this.baseTargetFrames,
      underruns: 0,
      underrunFrames: 0,
      overflowFrames: 0,
      flushes: 0,
      primed: false,
      muted: false,
      rateAdjust: 0,
      sampleRate: 0,
      sourceRate: AUDIO_RATE,
    };
    this.lastUnderruns = 0;
    this.lastUnderrunAt = 0;
    this.lastTargetBumpAt = -1e9;
    this.lastTargetDropAt = -1e9;
    this.lastFrameBumpAt = -1e9;
    this.lastFrameDropAt = -1e9;
    this.frameGapMs = 0;
    this.lastDropFrames = 0;
    this.sfx = { sample: null, gain: 1 }; // captured native UI cue, if any
    this.metrics = createMetrics();
    this.log = [];
  }

  /* ------------------------------------------------------------ runtime -- */

  /** True when the loaded runtime has the path-A audio exports. */
  get supported() {
    const exports = this.host?.exports;
    return Boolean(
      exports &&
        typeof exports.dune_rt_set_audio_mode === 'function' &&
        typeof exports.dune_rt_audio_pop === 'function',
    );
  }

  get reason() {
    if (!this.host) return 'no host attached';
    if (!this.host.exports) return 'host is not booted';
    if (!this.supported) {
      return 'runtime.wasm has no dune_rt_set_audio_mode/dune_rt_audio_pop exports';
    }
    return null;
  }

  attach(host) {
    this.host = host;
    return this;
  }

  #note(message) {
    this.log.push(message);
    if (this.log.length > 64) this.log.shift();
  }

  /* -------------------------------------------------------------- device -- */

  /** Create/resume the AudioContext and connect the worklet. User gesture only. */
  /** Respect the phone's silent switch: the default WebAudio session type is
   *  "ambient" on iOS, which is muted by the ringer switch and mixes with other
   *  apps.  Never force "playback" here. */
  #applyAudioSession() {
    try {
      if (globalThis.navigator?.audioSession) globalThis.navigator.audioSession.type = 'ambient';
    } catch { /* not supported (Android/older Safari) */ }
  }

  async enable({ music = this.music, sound = this.sound } = {}) {
    this.#applyAudioSession();
    if (this.enabled) {
      await this.#resume();
      return this.stats();
    }
    const reason = this.reason;
    if (reason) throw new AudioUnavailableError(reason);
    const factory = this.audioContextFactory ?? globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!factory) throw new AudioUnavailableError('AudioContext is not available');
    let context;
    try {
      context = factory === globalThis.AudioContext || factory === globalThis.webkitAudioContext
        ? new factory({ sampleRate: AUDIO_RATE, latencyHint: 'interactive' })
        : factory({ sampleRate: AUDIO_RATE, latencyHint: 'interactive' });
    } catch (error) {
      throw new AudioUnavailableError(`cannot create AudioContext: ${error.message}`);
    }
    // A page may hand over a context that was unlocked inside the very first
    // user gesture (before a long in-browser build). On Safari/iOS a context
    // created later, outside the activation window, stays suspended until the
    // next tap — that was the "sound hooks up only after a few seconds" delay.
    // Reuse the gesture-unlocked context whenever it is still usable.
    if (!context || typeof context.audioWorklet?.addModule !== 'function') {
      throw new AudioUnavailableError('AudioContext is not usable');
    }
    this.context = context;
    if (typeof context.resume === 'function' && context.state !== 'running') {
      try {
        await context.resume();
      } catch (error) {
        this.#note(`resume rejected: ${error.message}`);
      }
    }
    try {
      context.audioWorklet.addEventListener?.('processorerror', () => {
        this.#note('worklet processorerror');
      });
    } catch { /* older Safari */ }
    if (!this.moduleLoaded) {
      try {
        await context.audioWorklet.addModule(String(this.workletUrl));
      } catch (error) {
        await this.#close();
        throw new AudioUnavailableError(`cannot load audio-worklet.js: ${error.message}`);
      }
      this.moduleLoaded = true;
    }
    this.node = new AudioWorkletNode(context, 'dune-pcm', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: {
        targetFrames: this.targetFrames,
        chunkFrames: this.chunkFrames,
      },
    });
    this.node.port.onmessage = (event) => this.#onWorkletMessage(event.data);
    // A dedicated output gain lets the host duck/restore the device output
    // around fast-forwarded transitions and flushes without touching the ring.
    try {
      this.outputGain = context.createGain();
      this.outputGain.gain.value = this.gainLevel;
      this.node.connect(this.outputGain);
      this.outputGain.connect(context.destination);
    } catch (error) {
      this.outputGain = null;
      this.node.connect(context.destination);
      this.#note(`output gain unavailable: ${error.message}`);
    }

    const exports = this.host.exports;
    if (typeof exports.malloc === 'function') {
      this.scratchPointer = exports.malloc(this.chunkFrames * 4);
    }
    if (!this.scratchPointer) {
      await this.#close();
      throw new AudioUnavailableError('runtime malloc() failed for the PCM scratch buffer');
    }
    this.setLevels(music, sound);
    const mode = exports.dune_rt_set_audio_mode(3);
    if (!mode) {
      await this.#close();
      throw new AudioUnavailableError('dune_rt_set_audio_mode(AUDIO_ON) failed');
    }
    this.enabled = true;
    this.turbo = false;
    this.suspended = false;
    this.postedFrames = 0;
    this.pendingDiscontinuity = false;
    this.metrics = createMetrics();
    this.workletStats = { ...this.workletStats, frames: 0, receivedFrames: 0, consumedFrames: 0, queued: 0, underruns: 0, overflowFrames: 0, primed: false };
    this.lastUnderruns = 0;
    this.lastUnderrunAt = 0;
    this.lastTargetBumpAt = -1e9;
    this.#applyGain(1, 0);
    this.#startPumpTimer();
    this.#note(`audio ON (${AUDIO_RATE} Hz, ${this.chunkFrames}-frame packets, ${this.targetFrames}-frame target)`);
    return this.stats();
  }

  async #resume() {
    if (this.context && this.context.state !== 'running' && this.context.resume) {
      try {
        await this.context.resume();
      } catch (error) {
        this.#note(`resume rejected: ${error.message}`);
      }
    }
  }

  #startPumpTimer() {
    if (this.pumpTimer) return;
    // Feed audio between animation frames too: the legacy UI's canvas redraw can
    // make a frame longer than the 16 ms audio period.
    this.pumpTimer = setInterval(() => {
      if (!this.enabled) return;
      try { this.pump({ maxChunks: 1 }); } catch { /* audio is best effort */ }
    }, 10);
  }

  #stopPumpTimer() {
    if (this.pumpTimer) { clearInterval(this.pumpTimer); this.pumpTimer = 0; }
  }

  async #close() {
    this.#stopPumpTimer();
    this.#cancelUnmute();
    if (this.node) {
      try { this.node.port.postMessage({ type: 'playing', value: false }); } catch { /* ignore */ }
      try { this.node.disconnect(); } catch { /* already disconnected */ }
      this.node = null;
    }
    if (this.outputGain) {
      try { this.outputGain.disconnect(); } catch { /* already disconnected */ }
      this.outputGain = null;
    }
    this.turbo = false;
    this.suspended = false;
    this.gainLevel = 1;
    if (this.context) {
      try { await this.context.close(); } catch { /* already closed */ }
      this.context = null;
    }
    /* A new AudioContext has its own AudioWorkletGlobalScope: reload the module
       on the next enable() instead of assuming the processor is registered. */
    this.moduleLoaded = false;
    this.workletReady = false;
    this.enabled = false;
  }

  async disable() {
    if (!this.enabled) return;
    const exports = this.host?.exports;
    if (exports && typeof exports.dune_rt_set_audio_mode === 'function') {
      try { exports.dune_rt_set_audio_mode(1); } catch { /* ignore */ }
    }
    await this.#close();
    this.#note('audio OFF');
  }

  async suspend() {
    if (!this.enabled) return;
    this.suspended = true;
    this.#stopPumpTimer();
    this.#cancelUnmute();
    if (this.context && this.context.state === 'running') {
      try { await this.context.suspend(); } catch { /* ignore */ }
    }
  }

  async resume() {
    if (!this.enabled) return;
    // The shell calls resume() on EVERY gesture (pointerdown/touch/click/...)
    // to keep iOS's AudioContext unlocked.  If the context was already running
    // there is nothing to restore: flushing here dropped the playback ring and
    // the player heard the music dip on every tap ("провал в музыке при каждом
    // действии").  Only a real suspension/interruption needs the stale-ring
    // flush + fade-in.
    const context = this.context;
    const wasStopped = this.suspended || !context || context.state !== 'running';
    this.suspended = false;
    this.#applyAudioSession();
    await this.#resume();
    if (wasStopped) {
      // Anything produced while the device clock was stopped is stale by an
      // arbitrary amount: drop it and rebuild the low-latency cushion.
      this.flush({ smooth: false });
      this.#cancelUnmute();
      this.#applyGain(1, 0.06);
    }
    this.#startPumpTimer();
  }

  /* --------------------------------------------------------------- mixer -- */

  /** Independent music/SFX output levels (percent: 100/50/25/10/0). */
  setLevels(music, sound) {
    this.music = clampLevel(music);
    this.sound = clampLevel(sound);
    const exports = this.host?.exports;
    if (exports && typeof exports.dune_web_audio_levels === 'function') {
      return Boolean(exports.dune_web_audio_levels(this.music, this.sound));
    }
    return false;
  }

  /* ------------------------------------------------------------- latency -- */

  /** Frames queued in the worklet plus frames posted but not yet received. */
  backlogFrames() {
    const stats = this.workletStats;
    const inFlight = Math.max(0, this.postedFrames - (stats.receivedFrames || 0));
    return inFlight + (stats.queued || 0);
  }

  /** Estimated time from a sample entering the ring to the speaker, in ms. */
  latencyMs() {
    const base = (this.context?.baseLatency || 0) + (this.context?.outputLatency || 0);
    return (this.backlogFrames() * 1000) / AUDIO_RATE + base * 1000;
  }

  /* ----------------------------------------------------------------- pcm -- */

  /** Drain native PCM into the worklet, bounded by the target backlog.
   *
   * Returns the number of frames posted.  When the producer outruns the device
   * clock (fast-forwarded emulation / catch-up after a stalled frame), the
   * oldest excess is dropped rather than queued, so the playback latency stays
   * at the target instead of growing with the session. */
  pump({ maxChunks = 2, frameMs = 0 } = {}) {
    if (!this.enabled || !this.node) return 0;
    if (frameMs > 0) this.frameGapMs = frameMs > 1000 ? 1000 : frameMs;
    if (this.turbo || this.suspended || (this.context && this.context.state !== 'running')) {
      // Fast-forwarded emulation can generate several times real time; drain
      // aggressively so the native ring never becomes a second latency buffer.
      return this.#discardProduced(this.turbo ? Math.max(maxChunks, 64) : Math.max(maxChunks, 8));
    }
    const exports = this.host?.exports;
    const memory = this.host?.memory;
    if (!exports || !memory || !memory.buffer) return 0;
    // The native ring is a second producer buffer; keeping it near-empty is
    // what bounds the total latency.  Drop old audio if it accumulated while
    // the page (or the render loop) was stalled.
    const nativeCeiling = this.chunkFrames * 2 + 1024;
    let available = exports.dune_rt_audio_available();
    if (available > nativeCeiling) {
      let dropped = 0;
      while (available > nativeCeiling) {
        const n = exports.dune_rt_audio_pop(this.scratchPointer, Math.min(available - nativeCeiling, this.chunkFrames));
        if (!n) break;
        dropped += n;
        available -= n;
      }
      if (dropped) {
        this.metrics.droppedFrames += dropped;
        this.pendingDiscontinuity = true;
        this.#note(`dropped ${dropped} frames of catch-up audio`);
      }
    }
    const view = new Int16Array(memory.buffer, this.scratchPointer, this.chunkFrames * 2);
    let posted = 0;
    let framesPosted = 0;
    for (let chunk = 0; chunk < maxChunks; chunk += 1) {
      if (this.backlogFrames() >= this.targetFrames) break;
      available = exports.dune_rt_audio_available();
      if (!available) break;
      const want = Math.min(available, this.chunkFrames);
      const count = exports.dune_rt_audio_pop(this.scratchPointer, want);
      if (!count) break;
      /* Copy out of wasm memory (it must not be transferred) and accumulate
         host-side RMS/peak telemetry for the acceptance test/report. */
      const pcm = new Int16Array(count * 2);
      let packetSquares = 0;
      for (let i = 0; i < count * 2; i += 1) {
        const sample = view[i];
        pcm[i] = sample;
        const abs = sample < 0 ? -sample : sample;
        if (abs > this.metrics.peak) this.metrics.peak = abs;
        this.metrics.sumSquares += sample * sample;
        packetSquares += sample * sample;
      }
      if (count) {
        const packetRms = Math.sqrt(packetSquares / (count * 2));
        if (packetRms >= 120) this.recentAudioAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
      this.metrics.samples += count * 2;
      this.metrics.frames += count;
      this.postedFrames += count;
      // Debug/analyser hook: when a page sets __DUNE_AUDIO_CAPTURE__, keep the
      // exact PCM posted to the worklet so tests can look for clicks/dropouts.
      const capture = globalThis.__DUNE_AUDIO_CAPTURE__;
      if (Array.isArray(capture) && capture.length < (globalThis.__DUNE_AUDIO_CAPTURE_LIMIT__ || 64)) capture.push(pcm.slice());
      const discontinuity = this.pendingDiscontinuity;
      this.pendingDiscontinuity = false;
      this.node.port.postMessage({ type: 'pcm', interleaved: pcm, discontinuity }, [pcm.buffer]);
      framesPosted += count;
      posted += 1;
    }
    this.metrics.posts += posted;
    if (posted) {
      const raw = this.host.exports.dune_rt_audio_peak?.() ?? 0;
      if (raw > this.metrics.devicePeak) this.metrics.devicePeak = raw;
    }
    this.#adaptTarget();
    this.#adaptFrameCushion();
    return framesPosted;
  }

  /** Keep the ring bounded while the device is not consuming (turbo/suspend). */
  #discardProduced(maxChunks = 8) {
    const exports = this.host?.exports;
    if (!exports || typeof exports.dune_rt_audio_pop !== 'function') return 0;
    let drained = 0;
    for (let chunk = 0; chunk < maxChunks; chunk += 1) {
      const available = exports.dune_rt_audio_available();
      if (!available) break;
      const count = exports.dune_rt_audio_pop(this.scratchPointer, Math.min(available, this.chunkFrames));
      if (!count) break;
      drained += count;
    }
    if (drained) {
      this.metrics.droppedFrames += drained;
      this.pendingDiscontinuity = true;
    }
    return drained;
  }

  /** Post a host-side one-shot effect (captured button cue) to the worklet.
   *  The worklet mixes it into the running output immediately; it does not
   *  wait behind the PCM queue, which is what keeps button feedback in sync. */
  playSfx(interleaved, { gain = 1 } = {}) {
    if (!this.enabled || !this.node || !interleaved?.length) return false;
    const pcm = interleaved instanceof Int16Array ? interleaved : new Int16Array(interleaved);
    try {
      const copy = pcm.slice();
      this.node.port.postMessage({ type: 'sfx', interleaved: copy, gain }, [copy.buffer]);
      return true;
    } catch { /* audio optional */ }
    return false;
  }

  /** Store/replace the captured native UI cue used by playSfx(). */
  setSfxSample(interleaved, { gain = 1 } = {}) {
    if (!interleaved || !interleaved.length) {
      this.sfx = { sample: null, gain: 1 };
      return false;
    }
    this.sfx = { sample: interleaved instanceof Int16Array ? interleaved.slice() : new Int16Array(interleaved), gain };
    return true;
  }

  get hasSfx() {
    return Boolean(this.sfx.sample?.length);
  }

  /* --------------------------------------------------------- presentation -- */

  /** Ramp the device output gain; no-op when the graph has no gain node. */
  #applyGain(level, seconds) {
    this.gainLevel = level;
    const gain = this.outputGain?.gain;
    if (!gain || !this.context) return;
    try {
      const now = this.context.currentTime;
      if (seconds > 0) {
        // Exponential approach: click-free, and safe when a previous ramp is
        // still in flight (cancelAndHoldAtTime is not on old Safari).
        if (typeof gain.cancelScheduledValues === 'function') gain.cancelScheduledValues(now);
        gain.setTargetAtTime(level, now, seconds / 3);
      } else {
        if (typeof gain.cancelScheduledValues === 'function') gain.cancelScheduledValues(now);
        gain.setValueAtTime(level, now);
      }
    } catch { /* device graph went away */ }
  }

  #cancelUnmute() {
    if (this.unmuteTimer) { clearTimeout(this.unmuteTimer); this.unmuteTimer = 0; }
    if (this.muteTimer) { clearTimeout(this.muteTimer); this.muteTimer = 0; }
  }

  /**
   * Host fast-forward state (transitions run at timeScale > 1 behind the black
   * fade). While on: duck the device output and stop posting PCM so the
   * sped-up stream is never heard and the ring cannot overflow. On exit: flush
   * whatever was produced, then fade in once the ring re-primes.
   */
  setTurbo(enabled) {
    const on = !!enabled;
    if (on === this.turbo) return;
    this.turbo = on;
    if (!this.enabled) return;
    this.#cancelUnmute();
    if (on) {
      // Fade over ~120 ms while the 240 ms transition curtain turns black: the
      // player hears a musical fade-out instead of a hard cut. The worklet is
      // told immediately that the coming starvation is intentional (the ring
      // plays out during the fade); muting/resetting it now would cut the music
      // hard on the next quantum.
      try { this.node?.port.postMessage({ type: 'drain', value: true }); } catch { /* audio optional */ }
      this.#applyGain(0, 0.12);
      this.muteTimer = setTimeout(() => {
        this.muteTimer = 0;
        if (!this.turbo || !this.enabled) return;
        try { this.node?.port.postMessage({ type: 'muted', value: true }); } catch { /* audio optional */ }
      }, 150);
      return;
    }
    // Leaving turbo: the worklet's ring contains fast-forwarded garbage (if
    // any). Drop it silently, rebuild the cushion, then fade the device output
    // back in over 60 ms; the worklet itself fades in on re-prime.
    this.#cancelUnmute();
    this.flush({ smooth: false });
    try { this.node?.port.postMessage({ type: 'drain', value: false }); } catch { /* audio optional */ }
    try { this.node?.port.postMessage({ type: 'muted', value: false }); } catch { /* audio optional */ }
    this.#applyGain(0, 0);
    this.unmuteTimer = setTimeout(() => {
      this.unmuteTimer = 0;
      if (this.turbo || !this.enabled) return;
      this.#applyGain(1, 0.06);
    }, 34);
  }

  /** Drop queued audio.  Used on save load, visibility and pause transitions. */
  flush({ smooth = true } = {}) {
    if (this.node) {
      try { this.node.port.postMessage({ type: 'flush' }); } catch { /* audio optional */ }
    }
    // Both rings are empty now; resynchronise the backlog accounting with the
    // worklet's last report so pump() keeps posting (a stale full-queue value
    // used to stop the host forever: audio died after save/load and pause).
    this.postedFrames = Math.max(0, this.workletStats.receivedFrames || 0);
    this.workletStats.queued = 0;
    this.workletStats.primed = false;
    this.pendingDiscontinuity = true;
    const exports = this.host?.exports;
    if (exports && typeof exports.dune_rt_audio_reset === 'function') {
      try { exports.dune_rt_audio_reset(); } catch { /* ignore */ }
    }
    if (!smooth || !this.enabled || this.turbo || !this.outputGain) return;
    // Duck for ~40 ms while the worklet re-primes, then fade back in: no hard
    // edge, no audible click at the flush point.
    this.#cancelUnmute();
    this.#applyGain(0, 0.02);
    this.unmuteTimer = setTimeout(() => {
      this.unmuteTimer = 0;
      if (!this.enabled || this.turbo || this.suspended) return;
      this.#applyGain(1, 0.06);
    }, 60);
  }

  resetPeak() {
    this.metrics = createMetrics();
    const exports = this.host?.exports;
    if (exports && typeof exports.dune_rt_audio_reset_peak === 'function') {
      try { exports.dune_rt_audio_reset_peak(); } catch { /* ignore */ }
    }
  }

  /* ---------------------------------------------------- adaptive cushion -- */

  /** Grow the target only on real underruns, bounded; shrink it back when the
   *  device has been healthy for a while.  The old bridge raised an unbounded
   *  high-water mark (up to 512 ms) and kept it for 20 s, which is exactly the
   *  "sound suddenly starts lagging" symptom. */
  #adaptTarget() {
    const stats = this.workletStats;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const underruns = stats.underruns || 0;
    if (underruns > this.lastUnderruns) {
      this.lastUnderruns = underruns;
      this.lastUnderrunAt = now;
      if (now - this.lastTargetBumpAt > 800) {
        this.lastTargetBumpAt = now;
        const next = Math.min(this.maxTargetFrames, Math.max(this.targetFrames + 1024, Math.round(this.targetFrames * 1.25)));
        if (next > this.targetFrames) {
          this.targetFrames = next;
          try { this.node?.port.postMessage({ type: 'target', frames: next }); } catch { /* ignore */ }
          this.#note(`cushion raised to ${next} frames after underruns`);
        }
      }
    } else if (this.targetFrames > this.baseTargetFrames && now - this.lastUnderrunAt > 15000 && now - this.lastTargetDropAt > 4000) {
      this.lastTargetDropAt = now;
      const next = Math.max(this.baseTargetFrames, this.targetFrames - 512);
      if (next < this.targetFrames) {
        this.targetFrames = next;
        try { this.node?.port.postMessage({ type: 'target', frames: next }); } catch { /* ignore */ }
        this.#note(`cushion back to ${next} frames`);
      }
    }
    if ((stats.overflowFrames || 0) > this.lastDropFrames) {
      this.lastDropFrames = stats.overflowFrames;
      this.#note(`worklet overflow ${stats.overflowFrames} frames`);
    }
  }

  /** Size the cushion for the real frame interval.  On a healthy 60 Hz display
   *  this keeps the low-latency base target; on a throttled/phone frame that
   *  takes 35-60 ms it raises the cushion to one frame + a chunk *before* the
   *  worklet starves, instead of waiting for an audible underrun. */
  #adaptFrameCushion() {
    if (!this.frameGapMs) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const frame = this.frameGapMs;
    if (frame > 24) {
      const desired = Math.min(this.maxTargetFrames,
        Math.max(this.baseTargetFrames, Math.ceil((frame * 1.25 * AUDIO_RATE) / 1000) + this.chunkFrames));
      if (desired > this.targetFrames && now - this.lastFrameBumpAt > 400) {
        this.lastFrameBumpAt = now;
        this.targetFrames = desired;
        try { this.node?.port.postMessage({ type: 'target', frames: desired }); } catch { /* ignore */ }
        this.#note(`cushion ${desired} frames for a ${Math.round(frame)} ms frame`);
      }
    } else if (frame < 20 && this.targetFrames > this.baseTargetFrames
      && now - this.lastUnderrunAt > 10000 && now - this.lastFrameDropAt > 2000) {
      this.lastFrameDropAt = now;
      const next = Math.max(this.baseTargetFrames, this.targetFrames - 512);
      if (next < this.targetFrames) {
        this.targetFrames = next;
        try { this.node?.port.postMessage({ type: 'target', frames: next }); } catch { /* ignore */ }
      }
    }
  }

  #onWorkletMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') {
      this.workletReady = true;
      this.workletStats.sampleRate = message.sampleRate;
      return;
    }
    if (message.type === 'stats') {
      this.workletStats = {
        frames: message.outputFrames,
        receivedFrames: message.receivedFrames,
        consumedFrames: message.consumedFrames,
        queued: message.queued,
        targetFrames: message.targetFrames,
        underruns: message.underruns,
        underrunFrames: message.underrunFrames,
        overflowFrames: message.overflowFrames,
        overflow: message.overflowFrames, // legacy alias used by phone-presentation
        sfxEvents: message.sfxEvents ?? 0,
        sfxFrames: message.sfxFrames ?? 0,
        flushes: message.flushes,
        primed: message.primed,
        muted: message.muted,
        rateAdjust: message.rateAdjust,
        sampleRate: message.sampleRate,
        sourceRate: message.sourceRate,
      };
      this.#adaptTarget();
    }
  }

  /**
   * True when the native game produced audible PCM very recently. Transition
   * fast-forward uses this: a screen change that carries a playing music track
   * must not be ducked, while silent stretches (pause, intro catch-up) can
   * still be boosted without an audible music cut.
   */
  audibleRecently(windowMs = 450) {
    if (!this.recentAudioAt) return false;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return now - this.recentAudioAt < windowMs;
  }

  /** JSON-able snapshot for tests and the debug overlay. */
  stats() {
    const frames = this.metrics.frames;
    const samples = this.metrics.samples;
    const rms = samples ? Math.sqrt(this.metrics.sumSquares / samples) : 0;
    const exports = this.host?.exports;
    const backlog = this.backlogFrames();
    return {
      supported: this.supported,
      reason: this.reason,
      enabled: this.enabled,
      contextState: this.context?.state ?? 'closed',
      sampleRate: this.context?.sampleRate ?? 0,
      workletReady: this.workletReady,
      packets: this.metrics.posts,
      frames,
      samples,
      peak: this.metrics.peak,
      devicePeak: this.metrics.devicePeak,
      rms: Math.round(rms * 100) / 100,
      worklet: this.workletStats,
      runtimeFrames: typeof exports?.dune_rt_audio_frames === 'function'
        ? Number(exports.dune_rt_audio_frames())
        : 0,
      runtimeAvailable: typeof exports?.dune_rt_audio_available === 'function'
        ? exports.dune_rt_audio_available()
        : 0,
      // Latency contract telemetry (what the acceptance probe asserts on).
      queueFrames: backlog,
      targetFrames: this.targetFrames,
      queueMs: Math.round((backlog * 1000 / AUDIO_RATE) * 10) / 10,
      latencyMs: Math.round(this.latencyMs() * 10) / 10,
      droppedFrames: this.metrics.droppedFrames,
      underruns: this.workletStats.underruns,
      overflows: this.workletStats.overflowFrames,
      turbo: this.turbo,
      hasSfx: this.hasSfx,
      music: this.music,
      sound: this.sound,
      log: this.log.slice(-8),
    };
  }
}

function createMetrics() {
  return { frames: 0, samples: 0, posts: 0, peak: 0, devicePeak: 0, sumSquares: 0, droppedFrames: 0 };
}

/** Convenience: attach to a booted DuneHost and enable from a click handler. */
export function attachAudio(host, options = {}) {
  const audio = new DuneAudio({ host, ...options });
  return audio;
}
