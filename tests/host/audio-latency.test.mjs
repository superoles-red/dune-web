// Unit tests for the low-latency audio pipeline without a browser/device.
//
//   * web/host/audio-worklet.js is evaluated in a vm with AudioWorkletProcessor
//     stubs, so its real render loop is exercised: priming, queue-depth servo,
//     underrun fade/recovery, overflow trimming, flush, host SFX mixing.
//   * web/host/audio.mjs is exercised against a fake AudioContext/worklet and a
//     fake runtime (dune_rt_audio_*) to prove pump() keeps the backlog bounded,
//     drops catch-up audio, resynchronises after flush and only raises the
//     cushion after real underruns.
//
// No ROM, no browser, no game data.  Run: node --test tests/host/audio-latency.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKLET_SOURCE = readFileSync(path.join(ROOT, 'web/host/audio-worklet.js'), 'utf8');

const QUANTUM = 128;

function loadWorkletClass({ sampleRate = 48000 } = {}) {
  const messages = [];
  let registered = null;
  const sandbox = {
    AudioWorkletProcessor: class {
      constructor() {
        this.port = {
          messages,
          onmessage: null,
          postMessage: (message) => messages.push(message),
        };
      }
    },
    registerProcessor: (name, cls) => { registered = { name, cls }; },
    sampleRate,
    Math,
    Number,
    Int16Array,
    Float32Array,
  };
  vm.createContext(sandbox);
  vm.runInContext(WORKLET_SOURCE, sandbox, { filename: 'audio-worklet.js' });
  assert.equal(registered?.name, 'dune-pcm');
  return { Processor: registered.cls, messages };
}

function makeProcessor(options = {}) {
  const { Processor, messages } = loadWorkletClass(options);
  const processor = new Processor({ processorOptions: options.processorOptions || { targetFrames: 2048 } });
  return { processor, messages };
}

function processQuantum(processor, frames = QUANTUM) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  processor.process([], [[left, right]]);
  return { left, right };
}

function pcm(frames, value = 8000) {
  const interleaved = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    interleaved[i * 2] = value;
    interleaved[i * 2 + 1] = -value;
  }
  return interleaved;
}

function maxAbs(samples) {
  let peak = 0;
  for (const sample of samples) {
    const abs = sample < 0 ? -sample : sample;
    if (abs > peak) peak = abs;
  }
  return peak;
}

function statsMessages(messages) {
  return messages.filter((message) => message.type === 'stats');
}

test('worklet: stays silent until the target cushion is buffered, then fades in', () => {
  const { processor } = makeProcessor();
  const first = processQuantum(processor);
  assert.equal(maxAbs(first.left), 0, 'must not start before priming');

  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(1500) } });
  assert.equal(maxAbs(processQuantum(processor).left), 0, 'half a cushion is not enough');

  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(1000) } });
  // Primed now: the first samples ramp in from zero (5 ms fade) and are audible
  // within the first few quanta.
  let peak = 0;
  for (let i = 0; i < 8; i += 1) peak = Math.max(peak, maxAbs(processQuantum(processor).left));
  assert.ok(peak > 0.05, `primed playback must be audible, peak ${peak}`);
});

test('worklet: queue-depth servo pulls a drifting backlog back to the target', () => {
  const { processor } = makeProcessor({ processorOptions: { targetFrames: 2048 } });
  // Prime, then push the queue far above the target.
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(8192) } });
  while (!processor.primed) processQuantum(processor);
  assert.ok(processor.rateAdjust >= 0);

  // Device consumes; nothing else is produced.  The servo should speed the
  // resampling up (>1) while the queue is above the target and slow it down
  // (<1) when the queue is below, so the backlog converges instead of free
  // running.
  for (let i = 0; i < 40; i += 1) processQuantum(processor);
  assert.ok(processor.step > processor.nominalStep, `servo must drain an overfull queue (step ${processor.step})`);

  const { processor: slow } = makeProcessor({ processorOptions: { targetFrames: 2048 } });
  slow.port.onmessage({ data: { type: 'pcm', interleaved: pcm(2100) } });
  while (!slow.primed) processQuantum(slow);
  for (let i = 0; i < 40; i += 1) processQuantum(slow);
  assert.ok(slow.step < slow.nominalStep, `servo must protect an underfull queue (step ${slow.step})`);
  assert.ok(Math.abs(slow.step / slow.nominalStep - 1) <= 0.0031, 'pitch correction must stay inaudible (<=0.3%)');
});

test('worklet: a starvation fades the tail out, counts one underrun and re-primes quickly', () => {
  const { processor } = makeProcessor({ processorOptions: { targetFrames: 1024 } });
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(1200) } });
  while (!processor.primed) processQuantum(processor);
  // Drain everything without producing; every later quantum is silence.
  const drained = [];
  for (let i = 0; i < 24; i += 1) drained.push(maxAbs(processQuantum(processor).left));
  assert.equal(processor.underruns, 1);
  assert.ok(processor.underrunFrames > 0);
  assert.ok(drained[drained.length - 1] === 0, 'output must be silent after the fade');
  assert.equal(processor.primed, false);

  // Recovery cushion is smaller than the steady-state target: ~1024 frames.
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(700) } });
  for (let i = 0; i < 4; i += 1) processQuantum(processor);
  assert.equal(processor.primed, false, 'recovery must not restart on half a cushion');
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(400) } });
  for (let i = 0; i < 4; i += 1) processQuantum(processor);
  assert.equal(processor.primed, true, 'recovery must restart once the recovery cushion is there');
});

test('worklet: intentional turbo drain is not reported as an underrun', () => {
  const { processor } = makeProcessor({ processorOptions: { targetFrames: 1024 } });
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(1200) } });
  while (!processor.primed) processQuantum(processor);
  // The host starts a covered fast-forward: the ring must play out during the
  // output fade, and that planned starvation must stay out of underrun metrics.
  processor.port.onmessage({ data: { type: 'drain', value: true } });
  for (let i = 0; i < 24; i += 1) processQuantum(processor);
  assert.equal(processor.underruns, 0, 'the intentional drain must not count as an audible underrun');
  assert.equal(processor.underrunFrames, 0);
  assert.equal(processor.primed, false);
  processor.port.onmessage({ data: { type: 'drain', value: false } });
  assert.equal(processor.draining, false);
});

test('worklet: overflow keeps the newest audio and never grows the ring', () => {
  const { processor } = makeProcessor();
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(12000) } });
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(12000) } });
  assert.ok(processor.count <= 16384);
  assert.ok(processor.overflowFrames > 0, 'the old latency must be trimmed, not queued');
  const acceptsHuge = makeProcessor();
  acceptsHuge.processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(20000) } });
  assert.ok(acceptsHuge.processor.count <= 16384);
  assert.ok(acceptsHuge.processor.overflowFrames >= 3616);
});

test('worklet: flush and muted drop the queue; SFX mixing bypasses the cushion', () => {
  const { processor } = makeProcessor();
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(3000) } });
  assert.ok(processor.count > 0);
  processor.port.onmessage({ data: { type: 'flush' } });
  assert.equal(processor.count, 0);
  assert.equal(processor.primed, false);
  assert.equal(processor.flushes, 1);

  // A host SFX (captured button cue) is audible immediately, even before the
  // PCM cushion is primed — that is what makes button feedback feel instant.
  const cue = new Int16Array(480 * 2);
  for (let i = 0; i < 480; i += 1) cue[i * 2] = cue[i * 2 + 1] = 12000;
  processor.port.onmessage({ data: { type: 'sfx', interleaved: cue, gain: 1 } });
  const mixed = processQuantum(processor, 480);
  assert.ok(maxAbs(mixed.left) > 0.2, `SFX must be mixed into the output (${maxAbs(mixed.left)})`);

  processor.port.onmessage({ data: { type: 'muted', value: true } });
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(2000) } });
  assert.equal(processor.count, 0, 'muted (turbo) mode must drop PCM');
});

test('worklet: reports backlog on the render clock every ~10 ms', () => {
  const { processor, messages } = makeProcessor();
  processor.port.onmessage({ data: { type: 'pcm', interleaved: pcm(4096) } });
  for (let i = 0; i < 80; i += 1) processQuantum(processor);
  const reports = statsMessages(messages);
  assert.ok(reports.length >= 15, `expected render-clock stats, got ${reports.length}`);
  const last = reports[reports.length - 1];
  assert.equal(last.outputFrames >= 80 * QUANTUM, true);
  assert.ok(last.queued >= 0);
  assert.equal(typeof last.underruns, 'number');
  assert.equal(last.sourceRate, 48000);
});

/* -------------------------------------------------------------------------- */
/* DuneAudio bridge against a fake device and a fake runtime                  */
/* -------------------------------------------------------------------------- */

function makeFakeRuntime() {
  const memory = new WebAssembly.Memory({ initial: 2 });
  const queue = [];
  let producedFrames = 0;
  let peak = 0;
  const exports = {
    malloc: () => 64,
    free: () => {},
    dune_rt_set_audio_mode: () => 1,
    dune_rt_audio_mode: () => 3,
    dune_web_audio_levels: () => 1,
    dune_rt_audio_rate: () => 48000,
    dune_rt_audio_frames: () => producedFrames,
    dune_rt_audio_peak: () => peak,
    dune_rt_audio_reset_peak: () => { peak = 0; },
    dune_rt_audio_reset: () => {},
    dune_rt_audio_available: () => queue.reduce((sum, chunk) => sum + (chunk.frames - chunk.offset), 0),
    dune_rt_audio_pop: (ptr, frames) => {
      const view = new Int16Array(memory.buffer, ptr, frames * 2);
      let done = 0;
      while (done < frames && queue.length) {
        const chunk = queue[0];
        const take = Math.min(frames - done, chunk.frames - chunk.offset);
        for (let i = 0; i < take; i += 1) {
          const at = (chunk.offset + i) * 2;
          view[(done + i) * 2] = chunk.samples[at];
          view[(done + i) * 2 + 1] = chunk.samples[at + 1];
        }
        done += take;
        chunk.offset += take;
        if (chunk.offset >= chunk.frames) queue.shift();
      }
      return done;
    },
  };
  return {
    exports,
    memory,
    push(frames, value = 6000) {
      const samples = new Int16Array(frames * 2);
      for (let i = 0; i < frames; i += 1) samples[i * 2] = samples[i * 2 + 1] = value;
      queue.push({ samples, frames, offset: 0 });
      producedFrames += frames;
      peak = Math.max(peak, value);
    },
    pending() { return exports.dune_rt_audio_available(); },
  };
}

function makeFakeAudio({ sampleRate = 48000 } = {}) {
  const posts = [];
  class FakeGain {
    constructor() {
      this.gain = {
        value: 1,
        cancelScheduledValues() {},
        setTargetAtTime() {},
        setValueAtTime() {},
      };
    }
    connect() { return this; }
    disconnect() {}
  }
  class FakeNode {
    constructor(context, name, options) {
      this.context = context;
      this.name = name;
      this.options = options;
      this.processorOptions = options?.processorOptions;
      this.port = {
        posted: posts,
        onmessage: null,
        postMessage: (message) => posts.push(message),
      };
    }
    connect() { return this; }
    disconnect() {}
  }
  class FakeContext {
    constructor(options) {
      this.options = options;
      this.sampleRate = options?.sampleRate ?? sampleRate;
      this.state = 'running';
      this.baseLatency = 0.01;
      this.outputLatency = 0.01;
      this.currentTime = 0;
      this.destination = {};
      this.audioWorklet = { addModule: async () => {}, addEventListener() {} };
    }
    createGain() { return new FakeGain(); }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
  }
  return { posts, FakeNode, FakeContext };
}

test('bridge: pump() holds the backlog at the target instead of posting everything', async () => {
  const { DuneAudio } = await import(path.join(ROOT, 'web/host/audio.mjs'));
  const runtime = makeFakeRuntime();
  const fake = makeFakeAudio();
  const previousNode = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = fake.FakeNode;
  let audio = null;
  try {
    audio = new DuneAudio({
      host: runtime,
      chunkFrames: 1024,
      targetFrames: 2048,
      audioContextFactory: () => new fake.FakeContext({ sampleRate: 48000 }),
    });
    await audio.enable();
    assert.equal(audio.enabled, true);
    runtime.push(20000); // a stalled main thread produced a huge burst
    audio.pump({ maxChunks: 64 });
    // The native ring is trimmed to the bounded ceiling and the worklet gets
    // no more than target + one chunk (never the whole burst).
    assert.ok(runtime.pending() <= 1024 * 2 + 1024, `native ring ${runtime.pending()} frames left`);
    const backlog = audio.backlogFrames();
    assert.ok(backlog <= 2048 + 1024, `posted backlog ${backlog} must stay bounded`);
    assert.ok(backlog >= 1024, 'must keep a cushion for the next animation frame');
    assert.ok(audio.metrics.droppedFrames > 0, 'catch-up audio must be dropped, not queued');

    // Device consumed the posted audio: the bridge refills only the shortfall.
    const received = audio.postedFrames;
    audio.node.port.onmessage({ data: {
      type: 'stats', outputFrames: 4800, receivedFrames: received, consumedFrames: received,
      queued: 0, targetFrames: 2048, underruns: 0, underrunFrames: 0, overflowFrames: 0,
      flushes: 0, primed: true, muted: false, rateAdjust: 0, sourceRate: 48000, sampleRate: 48000,
    } });
    assert.equal(audio.backlogFrames(), 0);
    runtime.push(500);
    audio.pump({ maxChunks: 64 });
    assert.ok(audio.backlogFrames() <= 512 + 1024);
  } finally {
    try { await audio?.disable(); } catch { /* already closed */ }
    globalThis.AudioWorkletNode = previousNode;
  }
});

test('bridge: real underruns raise the cushion only within bounds and it walks back down', async () => {
  const { DuneAudio } = await import(path.join(ROOT, 'web/host/audio.mjs'));
  const runtime = makeFakeRuntime();
  const fake = makeFakeAudio();
  const previousNode = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = fake.FakeNode;
  let audio = null;
  try {
    audio = new DuneAudio({
      host: runtime,
      chunkFrames: 1024,
      targetFrames: 2048,
      audioContextFactory: () => new fake.FakeContext(),
    });
    await audio.enable();
    assert.equal(audio.targetFrames, 2048);
    // One underrun report: the cushion grows by at most one step and is capped.
    audio.node.port.onmessage({ data: {
      type: 'stats', outputFrames: 0, receivedFrames: 0, consumedFrames: 0, queued: 0,
      targetFrames: 2048, underruns: 1, underrunFrames: 128, overflowFrames: 0,
      flushes: 0, primed: false, muted: false, rateAdjust: 0, sourceRate: 48000, sampleRate: 48000,
    } });
    assert.equal(audio.targetFrames, 3072, 'one bounded bump per underrun burst');
    for (let i = 0; i < 12; i += 1) {
      audio.lastTargetBumpAt = -1e9;
      audio.node.port.onmessage({ data: {
        type: 'stats', outputFrames: 0, receivedFrames: 0, consumedFrames: 0, queued: 0,
        targetFrames: audio.targetFrames, underruns: i + 2, underrunFrames: 128, overflowFrames: 0,
        flushes: 0, primed: false, muted: false, rateAdjust: 0, sourceRate: 48000, sampleRate: 48000,
      } });
    }
    assert.ok(audio.targetFrames <= audio.maxTargetFrames);
    assert.ok(audio.targetFrames > 3072);
    // Healthy device for a while: the cushion walks back to the base target.
    audio.lastUnderrunAt = -1e9;
    audio.lastTargetDropAt = -1e9;
    for (let i = 0; i < 12; i += 1) {
      audio.lastTargetDropAt = -1e9;
      audio.node.port.onmessage({ data: {
        type: 'stats', outputFrames: 0, receivedFrames: 0, consumedFrames: 0, queued: 0,
        targetFrames: audio.targetFrames, underruns: 13, underrunFrames: 0, overflowFrames: 0,
        flushes: 0, primed: true, muted: false, rateAdjust: 0, sourceRate: 48000, sampleRate: 48000,
      } });
    }
    assert.equal(audio.targetFrames, 2048, 'cushion must return to the low-latency base');
  } finally {
    try { await audio?.disable(); } catch { /* already closed */ }
    globalThis.AudioWorkletNode = previousNode;
  }
});

test('bridge: flush resynchronises the backlog accounting and turbo drains without posting', async () => {
  const { DuneAudio } = await import(path.join(ROOT, 'web/host/audio.mjs'));
  const runtime = makeFakeRuntime();
  const fake = makeFakeAudio();
  const previousNode = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = fake.FakeNode;
  let audio = null;
  try {
    audio = new DuneAudio({
      host: runtime,
      chunkFrames: 1024,
      targetFrames: 2048,
      audioContextFactory: () => new fake.FakeContext(),
    });
    await audio.enable();
    runtime.push(3000);
    audio.pump({ maxChunks: 64 });
    const posted = audio.postedFrames;
    assert.ok(posted > 0);
    runtime.push(5000);
    audio.flush();
    assert.equal(audio.postedFrames, 0, 'flush must not leave a phantom queue that stops pumping');
    const before = fake.posts.filter((message) => message.type === 'pcm').length;
    audio.setTurbo(true);
    assert.equal(fake.posts.some((message) => message.type === 'drain' && message.value === true), true, 'turbo must mark the intentional drain');
    const drained = audio.pump({ maxChunks: 64 });
    assert.equal(runtime.pending(), 0, 'turbo must drain the native ring');
    assert.ok(drained > 0);
    assert.equal(fake.posts.filter((message) => message.type === 'pcm').length, before, 'turbo must not post PCM');
    audio.setTurbo(false);
    assert.equal(fake.posts.some((message) => message.type === 'drain' && message.value === false), true, 'leaving turbo must clear the drain flag');
  } finally {
    try { await audio?.disable(); } catch { /* already closed */ }
    globalThis.AudioWorkletNode = previousNode;
  }
});

test('bridge: captured button cue is posted to the worklet for immediate mixing', async () => {
  const { DuneAudio } = await import(path.join(ROOT, 'web/host/audio.mjs'));
  const runtime = makeFakeRuntime();
  const fake = makeFakeAudio();
  const previousNode = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = fake.FakeNode;
  let audio = null;
  try {
    audio = new DuneAudio({
      host: runtime,
      chunkFrames: 512,
      targetFrames: 1024,
      audioContextFactory: () => new fake.FakeContext(),
    });
    await audio.enable();
    const cue = new Int16Array(240 * 2).fill(9000);
    assert.equal(audio.setSfxSample(cue), true);
    assert.equal(audio.hasSfx, true);
    assert.equal(audio.playSfx(audio.sfx.sample), true);
    const message = fake.posts.filter((entry) => entry.type === 'sfx').at(-1);
    assert.ok(message, 'SFX message must be posted');
    assert.equal(message.interleaved.length, cue.length);
  } finally {
    try { await audio?.disable(); } catch { /* already closed */ }
    globalThis.AudioWorkletNode = previousNode;
  }
});

test('bridge: resume() on a running context must not flush the playback ring', async () => {
  // The shell calls audio.resume() from every gesture to keep iOS unlocked.
  // Flushing there dropped the ring on every tap and was audible as a music dip.
  const { DuneAudio } = await import(path.join(ROOT, 'web/host/audio.mjs'));
  const runtime = makeFakeRuntime();
  const fake = makeFakeAudio();
  const previousNode = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = fake.FakeNode;
  let audio = null;
  try {
    audio = new DuneAudio({
      host: runtime,
      chunkFrames: 1024,
      targetFrames: 2048,
      audioContextFactory: () => new fake.FakeContext(),
    });
    await audio.enable();
    const flushCount = () => fake.posts.filter((message) => message.type === 'flush').length;
    const before = flushCount();
    await audio.resume();
    await audio.resume();
    await audio.resume();
    assert.equal(flushCount(), before, 'a running context must not be flushed by resume()');
    assert.equal(audio.enabled, true);
    assert.equal(audio.suspended, false);

    // A real suspension still needs the stale-ring flush and the fade back in.
    await audio.suspend();
    assert.equal(audio.suspended, true);
    await audio.resume();
    assert.equal(flushCount(), before + 1, 'returning from a suspended context flushes once');
  } finally {
    try { await audio?.disable(); } catch { /* already closed */ }
    globalThis.AudioWorkletNode = previousNode;
  }
});
