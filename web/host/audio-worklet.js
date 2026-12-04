/* Dune path-A PCM sink (AudioWorklet).
 *
 * The runtime's native YM2612/PSG synthesizer produces 48 kHz stereo i16
 * frames; the JS host drains them with dune_rt_audio_pop() and posts each
 * packet here (transferable ArrayBuffer).  This processor owns the playback
 * ring and the output device clock; it never touches emulation state.
 *
 * Design goals (audible behavior):
 *   - low, *stable* latency: the host keeps only a small target backlog in the
 *     ring; the processor locks the backlog there with a ±0.3 % servo on the
 *     resampling step (inaudible pitch change, no game-speed change).  The old
 *     bridge let the backlog random-walk between 0 and 192-512 ms, which the
 *     player heard as "button sounds not matching the tap" and as latency that
 *     appeared out of nowhere.
 *   - no clicks: playback starts with a short fade-in after (re)priming, an
 *     underrun fades the last sample out instead of hard zeroing, and a
 *     discontinuity (the producer had to drop catch-up audio) is crossfaded.
 *   - CPU-friendly: one sample loop, no allocations in process(), a fixed
 *     ring, stats posted on the render clock so a full ring can never hide the
 *     queue depth from the host.
 *
 * Messages in:
 *   {type:'pcm', interleaved: Int16Array, discontinuity?: boolean}
 *   {type:'flush'}                                  drop queued audio
 *   {type:'playing', value:boolean}                host pause/suspend gate
 *   {type:'muted', value:boolean}                  fast-forward (drain silently)
 *   {type:'target', frames:number}                 desired backlog (servo center)
 *   {type:'sfx', interleaved: Int16Array, gain?:number, frames?:number}
 * Messages out:
 *   {type:'ready', sampleRate}
 *   {type:'stats', outputFrames, receivedFrames, consumedFrames, queued,
 *    targetFrames, underruns, underrunFrames, overflowFrames, flushes,
 *    primed, muted, rateAdjust, sourceRate, sampleRate}
 */
const RUNTIME_RATE = 48000;
/* Ring capacity: must comfortably exceed the largest expected producer burst
 * (one rAF of catch-up + a few chunks) without ever holding old latency. */
const RING_FRAMES = 16384; // 0.34 s at 48 kHz
const DEFAULT_TARGET_FRAMES = 2048; // 42.7 ms: enough to ride a 60 Hz rAF
const MIN_TARGET_FRAMES = 1024;
const MAX_TARGET_FRAMES = 8192;
const REPORT_EVERY_FRAMES = 512; // ~10.7 ms at 48 kHz
const START_FADE_FRAMES = 240; // 5 ms fade-in after (re)priming
const UNDERRUN_FADE_FRAMES = 128; // 2.7 ms fade-out on starvation
const MAX_SFX_VOICES = 8;

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

class DunePcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const p = options.processorOptions || {};
    this.ring = new Float32Array(RING_FRAMES * 2);
    this.read = 0;
    this.write = 0;
    this.count = 0;
    this.phase = 0;
    this.nominalStep = RUNTIME_RATE / sampleRate;
    this.step = this.nominalStep;
    this.targetFrames = clamp(p.targetFrames ?? DEFAULT_TARGET_FRAMES, MIN_TARGET_FRAMES, MAX_TARGET_FRAMES);
    this.primed = false;
    this.playing = true;
    this.muted = false;
    // Turbo (covered transition) fades the device output and stops posting PCM;
    // the ring plays out during the fade. Starvation in this window is
    // intentional and must not be reported as an audible underrun.
    this.draining = false;
    this.recoverFrames = 0; // >0 while recovering from an underrun
    this.startFade = 0;
    this.crossFade = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.smoothedQueue = this.targetFrames;
    this.rateAdjust = 0;
    this.frames = 0; // rendered output frames (device clock)
    this.receivedFrames = 0;
    this.consumedFrames = 0; // source frames actually taken from the ring
    this.underruns = 0;
    this.underrunFrames = 0;
    this.overflowFrames = 0;
    this.flushes = 0;
    this.sfxEvents = 0;
    this.sfxFrames = 0;
    this.sinceReport = 0;
    this.voices = [];
    this.port.onmessage = (event) => this.handle(event.data);
    this.port.postMessage({ type: 'ready', sampleRate, runtimeRate: RUNTIME_RATE });
  }

  resetQueue() {
    this.read = 0;
    this.write = 0;
    this.count = 0;
    this.phase = 0;
    this.primed = false;
    this.startFade = 0;
    this.crossFade = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.smoothedQueue = 0;
    this.rateAdjust = 0;
  }

  handle(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'pcm') {
      const pcm = message.interleaved;
      if (!pcm || !pcm.length) return;
      const frames = pcm.length >> 1;
      // While the host is fast-forwarding (turbo) the device output is muted
      // and its PCM is intentionally discarded; in-flight messages from the
      // instant before the mute must not refill the ring.
      if (this.muted) {
        this.receivedFrames += frames;
        return;
      }
      if (message.discontinuity) this.crossFade = START_FADE_FRAMES;
      // Never let a slow main thread push the backlog past the ring: keep the
      // newest audio (lowest latency) and report the drop to the host.
      if (frames >= RING_FRAMES) {
        this.overflowFrames += this.count + frames - RING_FRAMES;
        this.resetQueue();
        this.writeInto(pcm, frames - RING_FRAMES, frames);
        this.receivedFrames += frames;
        return;
      }
      if (this.count + frames > RING_FRAMES) {
        const drop = this.count + frames - RING_FRAMES;
        this.read = (this.read + drop) % RING_FRAMES;
        this.count -= drop;
        this.overflowFrames += drop;
      }
      this.writeInto(pcm, 0, frames);
      this.receivedFrames += frames;
      return;
    }
    if (message.type === 'flush') {
      this.draining = false;
      this.resetQueue();
      this.flushes += 1;
      return;
    }
    if (message.type === 'playing') {
      this.playing = !!message.value;
      if (!this.playing) { this.draining = false; this.resetQueue(); }
      return;
    }
    if (message.type === 'muted') {
      this.muted = !!message.value;
      if (this.muted) { this.draining = false; this.resetQueue(); }
      return;
    }
    if (message.type === 'drain') {
      this.draining = !!message.value;
      return;
    }
    if (message.type === 'target') {
      const frames = Number(message.frames);
      if (Number.isFinite(frames)) {
        this.targetFrames = clamp(frames, MIN_TARGET_FRAMES, MAX_TARGET_FRAMES);
        if (this.recoverFrames > this.targetFrames) this.recoverFrames = this.targetFrames;
      }
      return;
    }
    if (message.type === 'sfx') {
      const pcm = message.interleaved;
      if (!pcm || pcm.length < 2) return;
      const gain = Number.isFinite(message.gain) ? message.gain : 1;
      const frames = Number.isFinite(message.frames) ? message.frames : (pcm.length >> 1);
      const voice = { pcm, frames, index: 0, gain, phase: 0, fading: 0 };
      if (this.voices.length >= MAX_SFX_VOICES) this.voices.shift();
      this.voices.push(voice);
      this.sfxEvents += 1;
      this.sfxFrames += frames;
    }
  }

  writeInto(pcm, from, to) {
    let at = this.write * 2;
    for (let i = from; i < to; i += 1) {
      this.ring[at] = pcm[i * 2] / 32768;
      this.ring[at + 1] = pcm[i * 2 + 1] / 32768;
      at += 2;
      if (at >= RING_FRAMES * 2) at = 0;
    }
    this.write = at >> 1;
    this.count += to - from;
  }

  /** Mix pending host-side SFX voices (button feedback) into the output.
   *  Voices are 48 kHz like the runtime, so they follow the same resampling
   *  step as the PCM ring on 44.1 kHz devices. */
  mixVoices(left, right, from, count) {
    if (!this.voices.length) return;
    const step = this.step;
    const local = new Float32Array(count);
    const localRight = new Float32Array(count);
    for (let v = this.voices.length - 1; v >= 0; v -= 1) {
      const voice = this.voices[v];
      for (let i = 0; i < count; i += 1) {
        if (voice.index >= voice.frames - 1) break;
        const at = voice.index * 2;
        const next = at + 2;
        const t = voice.phase;
        local[i] += (voice.pcm[at] + (voice.pcm[next] - voice.pcm[at]) * t) / 32768 * voice.gain;
        localRight[i] += (voice.pcm[at + 1] + (voice.pcm[next + 1] - voice.pcm[at + 1]) * t) / 32768 * voice.gain;
        voice.phase += step;
        while (voice.phase >= 1) { voice.phase -= 1; voice.index += 1; }
      }
      if (voice.index >= voice.frames - 1) this.voices.splice(v, 1);
    }
    for (let i = 0; i < count; i += 1) {
      left[from + i] += local[i];
      right[from + i] += localRight[i];
    }
  }

  #report() {
    this.sinceReport = 0;
    this.port.postMessage({
      type: 'stats',
      outputFrames: this.frames,
      receivedFrames: this.receivedFrames,
      consumedFrames: this.consumedFrames,
      queued: this.count,
      targetFrames: this.targetFrames,
      underruns: this.underruns,
      underrunFrames: this.underrunFrames,
      overflowFrames: this.overflowFrames,
      flushes: this.flushes,
      sfxEvents: this.sfxEvents,
      sfxFrames: this.sfxFrames,
      primed: this.primed,
      muted: this.muted,
      draining: this.draining,
      rateAdjust: this.rateAdjust,
      sourceRate: RUNTIME_RATE,
      sampleRate,
    });
  }

  /** Queue-depth servo: nudge the resampling ratio so the backlog returns to
   *  the target instead of drifting with the device/producer clock. ±0.3 %
   *  is below the pitch-discrimination threshold for chip music. */
  #servoQueue() {
    const error = this.count - this.targetFrames;
    const wanted = clamp(error / 1024, -1, 1) * 0.003;
    this.rateAdjust += (wanted - this.rateAdjust) * 0.05;
    this.step = this.nominalStep * (1 + this.rateAdjust);
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    const left = output[0];
    const right = output[1] || output[0];
    const total = left.length;
    left.fill(0);
    if (right !== left) right.fill(0);

    let produced = 0;
    if (this.playing && !this.muted) {
      if (!this.primed && this.count >= (this.recoverFrames || this.targetFrames)) {
        this.primed = true;
        this.startFade = 0;
        this.recoverFrames = 0;
      }
      if (this.primed) {
        for (; produced < total; produced += 1) {
          if (this.count <= 0) break;
          const aL = this.ring[this.read * 2];
          const aR = this.ring[this.read * 2 + 1];
          let l = aL;
          let r = aR;
          if (this.nominalStep !== 1) {
            const next = this.count > 1 ? (this.read + 1) % RING_FRAMES : this.read;
            const t = this.phase;
            l = aL + (this.ring[next * 2] - aL) * t;
            r = aR + (this.ring[next * 2 + 1] - aR) * t;
          }
          if (this.startFade < START_FADE_FRAMES) {
            const gain = this.startFade / START_FADE_FRAMES;
            l *= gain;
            r *= gain;
            this.startFade += 1;
          }
          if (this.crossFade > 0) {
            const gain = 1 - this.crossFade / START_FADE_FRAMES;
            l *= gain;
            r *= gain;
            this.crossFade -= 1;
          }
          this.lastL = l;
          this.lastR = r;
          left[produced] = l;
          right[produced] = r;
          this.phase += this.step;
          while (this.phase >= 1) {
            this.phase -= 1;
            this.read = (this.read + 1) % RING_FRAMES;
            this.count -= 1;
            this.consumedFrames += 1;
            if (this.count <= 0) break;
          }
        }
        if (produced < total) {
          // Starvation: fade the last audible sample out over the rest of this
          // quantum and rebuild the cushion; never hard-zero (that was the
          // click the player heard as "music crackling").
          const remaining = total - produced;
          const fadeFrames = Math.min(remaining, UNDERRUN_FADE_FRAMES);
          for (let k = 0; k < fadeFrames; k += 1) {
            const gain = 1 - (k + 1) / fadeFrames;
            left[produced + k] = this.lastL * gain;
            right[produced + k] = this.lastR * gain;
          }
          if (!this.draining) {
            this.underruns += 1;
            this.underrunFrames += remaining;
          }
          this.count = 0;
          this.phase = 0;
          this.primed = false;
          // Recover fast but not instantly: a small cushion avoids a burst of
          // back-to-back underruns on a briefly stalled main thread.
          this.recoverFrames = Math.max(512, Math.min(this.targetFrames, 1024));
          this.startFade = 0;
          this.crossFade = 0;
        }
      }
    }

    this.mixVoices(left, right, 0, total);
    this.frames += total;
    this.sinceReport += total;
    if (this.sinceReport >= REPORT_EVERY_FRAMES) this.#report();
    this.#servoQueue();
    return true;
  }
}

registerProcessor('dune-pcm', DunePcmProcessor);
