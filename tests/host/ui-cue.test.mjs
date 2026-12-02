// Unit tests for the instant button-feedback layer (web/host/ui-cue.mjs).
//
// No browser, no ROM: the capture analyser, the on-device cache format and the
// shell hook (play on press, one cue per press, native fallback until captured)
// are exercised directly.  Run: node --test tests/host/ui-cue.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { UiCue, analyzeCapturedCue, encodeCue, decodeCue } = await import(path.join(ROOT, 'web/host/ui-cue.mjs'));

function tone(frames, amplitude = 6000, rate = 48000, hertz = 440) {
  const interleaved = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * hertz * i) / rate) * amplitude);
    interleaved[i * 2] = value;
    interleaved[i * 2 + 1] = value;
  }
  return interleaved;
}

function chunk(int16, from, frames) {
  return int16.subarray(from * 2, (from + frames) * 2);
}

function fakeAudio(overrides = {}) {
  const played = [];
  return {
    enabled: true,
    music: 100,
    sound: 100,
    context: { state: 'running' },
    setSfxSample(cue) { this.sfx = cue; return true; },
    playSfx(cue, options) { played.push({ cue, options }); return true; },
    setLevels(music, sound) { this.music = music; this.sound = sound; return true; },
    flush() {},
    audibleRecently() { return false; },
    played,
    sfx: null,
    ...overrides,
  };
}

test('analyzeCapturedCue: finds the transient in silence and trims it to a click', () => {
  // 200 ms silence, 140 ms tone, 700 ms silence -> the captured cue is the tone.
  const chunks = [
    chunk(tone(48000 * 1.1), 0, 9600), // 200 ms silence (the tone data is unused)
  ];
  const silence = new Int16Array(9600 * 2);
  const cue = tone(6720, 7000);
  chunks.length = 0;
  chunks.push(silence, cue, new Int16Array(33600 * 2));
  const analyzed = analyzeCapturedCue(chunks, { rate: 48000 });
  assert.ok(analyzed, 'a 140 ms transient must be captured');
  const frames = analyzed.length / 2;
  assert.ok(frames >= 48000 * 0.04, `cue too short: ${frames}`);
  assert.ok(frames <= 48000 * 0.5, `cue too long: ${frames}`);
  // First and last samples are faded in/out; the middle must carry the tone.
  let peak = 0;
  for (const sample of analyzed) peak = Math.max(peak, Math.abs(sample));
  assert.ok(peak > 3000, `peak ${peak}`);
  assert.ok(Math.abs(analyzed[0]) < 500, 'capture must start with a fade');
  assert.ok(Math.abs(analyzed[analyzed.length - 1]) < 500, 'capture must end with a fade');
});

test('analyzeCapturedCue: silence and noise-only captures are rejected', () => {
  assert.equal(analyzeCapturedCue([new Int16Array(48000 * 2)], { rate: 48000 }), null);
  const noise = new Int16Array(48000 * 2);
  for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 7919) % 80 - 40;
  assert.equal(analyzeCapturedCue([noise], { rate: 48000 }), null);
});

test('cue cache format round-trips and rejects corrupt/foreign bytes', () => {
  const cue = tone(4800, 5000);
  const bytes = encodeCue(cue, 48000);
  const decoded = decodeCue(bytes, 48000);
  assert.ok(decoded);
  assert.equal(decoded.length, cue.length);
  assert.deepEqual(Array.from(decoded.slice(0, 64)), Array.from(cue.slice(0, 64)));
  assert.equal(decodeCue(bytes, 44100), null, 'a sample for another device rate must be ignored');
  const corrupt = bytes.slice();
  corrupt[0] ^= 0xff;
  assert.equal(decodeCue(corrupt, 48000), null);
  assert.equal(decodeCue(bytes.slice(0, 40), 48000), null);
});

test('hook: once captured, a button press plays the cue and never double-fires', async () => {
  let clock = 1000;
  const audio = fakeAudio();
  const module = { _dune_web_ui_sound: () => { throw new Error('native path must not run'); } };
  const cache = { load: async () => encodeCue(tone(4800, 5000), 48000), save: async () => {} };
  const uiCue = new UiCue({ host: {}, audio, module, cache, now: () => clock, captureMs: 30, prerollMs: 5 });
  await uiCue.init();
  assert.equal(uiCue.ready, true, 'cache must be loaded');
  assert.equal(uiCue.snapshot().loaded, true);

  // A pointerdown on a button — simulated through the installed hook.
  assert.equal(uiCue.play(), true);
  assert.equal(audio.played.length, 1);
  assert.equal(audio.played[0].options.gain, 1);

  // The legacy shell then calls _dune_web_ui_sound() in its click handler:
  // within the dedupe window it must be swallowed (one press = one sound).
  clock += 20;
  assert.equal(module._dune_web_ui_sound(), 1);
  assert.equal(audio.played.length, 1, 'click must not double the pointerdown cue');

  // After the dedupe window a keyboard/programmatic activation still works.
  clock += 500;
  assert.equal(module._dune_web_ui_sound(), 1);
  assert.equal(audio.played.length, 2);

  // SOUND=0 must silence the feedback without falling back to the native cue.
  audio.sound = 0;
  clock += 500;
  assert.equal(uiCue.play(), false);
  await uiCue.destroy();
});

test('hook: before capture the native request is forwarded only on a prompt menu poll', async () => {
  let nativeCalls = 0;
  const audio = fakeAudio();
  const module = { _dune_web_ui_sound: () => { nativeCalls += 1; return 7; } };
  const host = { exports: { dune_web_campaign_json: () => 1 }, readCString: () => JSON.stringify({ scene: 'main', sceneReady: true, inputKind: 'main', fault: null }) };
  const uiCue = new UiCue({ host, audio, module, cache: { load: async () => null, save: async () => {} }, now: () => 0, captureMs: 30, prerollMs: 5 });
  await uiCue.init();
  assert.equal(uiCue.ready, false);
  await uiCue.tick();
  assert.equal(uiCue.campaign.scene, 'main');
  assert.equal(module._dune_web_ui_sound(), 7, 'fallback return value must pass through');
  assert.equal(nativeCalls, 1);
  await uiCue.destroy();
});

test('hook: a request during the silent intro is not queued (it would play seconds later)', async () => {
  let nativeCalls = 0;
  const audio = fakeAudio();
  const module = { _dune_web_ui_sound: () => { nativeCalls += 1; return 1; } };
  const host = { exports: { dune_web_campaign_json: () => 1 }, readCString: () => JSON.stringify({ scene: 'boot', sceneReady: false, inputKind: 'transition', fault: null }) };
  const uiCue = new UiCue({ host, audio, module, cache: { load: async () => null, save: async () => {} }, now: () => 0 });
  await uiCue.init();
  await uiCue.tick();
  assert.equal(module._dune_web_ui_sound(), 0, 'must not queue a cue that plays at a later screen');
  assert.equal(nativeCalls, 0);
  await uiCue.destroy();
});

test('capture: records the native cue once, restores the music level and caches it', async () => {
  let clock = 0;
  let saved = null;
  const audio = fakeAudio({ audibleRecently: () => false });
  const module = { _dune_web_ui_sound: () => 1 };
  const campaign = { scene: 'main', sceneReady: true, inputKind: 'main', fault: null };
  const cueTone = tone(6720, 7000);
  const exports = {
    dune_web_campaign_json: () => 1,
    dune_web_ui_sound: () => {
      // Emulate the async PCM capture the real bridge's pump() would push.
      setTimeout(() => {
        const hook = globalThis.__DUNE_AUDIO_CAPTURE__;
        if (Array.isArray(hook)) hook.push(new Int16Array(9600 * 2), cueTone, new Int16Array(9600 * 2));
      }, 2);
      return 1;
    },
  };
  const host = { readCString: () => JSON.stringify(campaign) };
  const cache = {
    load: async () => null,
    save: async (bytes) => { saved = bytes; },
  };
  const uiCue = new UiCue({ host, audio, module, exports, cache, now: () => clock, captureMs: 40, prerollMs: 5 });
  await uiCue.init();
  await uiCue.captureNow({ muteMusic: true, mode: 'unit-test' });
  assert.equal(uiCue.ready, true, 'capture must produce a cue');
  assert.equal(uiCue.captureStats.captures, 1);
  assert.ok(saved && saved.length > 64, 'captured cue must be cached');
  assert.ok(decodeCue(saved, 48000), 'cached bytes must decode');
  assert.equal(audio.music, 100, 'music level must be restored after the capture');
  assert.equal(uiCue.introMusicMuted, false);
  assert.equal(globalThis.__DUNE_AUDIO_CAPTURE__, null, 'capture hook must be removed');
  await uiCue.destroy();
});
