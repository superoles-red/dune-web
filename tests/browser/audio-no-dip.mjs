// Audio continuity on sound actions: a button press / UI cue must NOT dip the
// music.  Before the fix the shell called audio.resume() from every gesture and
// resume() flushed the playback ring, so every tap produced a ~50-100 ms hole in
// the soundtrack.  This test taps real HTML buttons while music plays, samples
// the post-gain device output and asserts: no silence gap, no flush, no
// underrun, gain stays 1, and the captured button cue actually played.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/audio-no-dip.mjs

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.DIP_PORT || 4368);
const BASE = process.env.DIP_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || path.join(ROOT, '.local/wasm-z80/http/rom.gen');
const GAME = process.env.DUNE_GAME || path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const OUT = path.join(ROOT, 'test-results', 'audio-fix', 'ui');
const problems = [];
const note = (message) => { problems.push(message); console.log(`AUDIO-DIP PROBLEM: ${message}`); };

fs.mkdirSync(OUT, { recursive: true });
for (const required of [ROM, GAME]) {
  if (!fs.existsSync(required)) {
    console.log(`audio-no-dip SKIPPED: missing ${required}`);
    process.exit(0);
  }
}

const server = process.env.DIP_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
const waitForServer = async () => {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try { if ((await fetch(BASE, { cache: 'no-store' })).ok) return; } catch { /* wait */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start on ${BASE}`);
};

const seedOpfs = async (page) => {
  const gameB64 = fs.readFileSync(GAME).toString('base64');
  const romB64 = fs.readFileSync(ROM).toString('base64');
  await page.evaluate(async ({ sha, gameB64, romB64 }) => {
    const root = await navigator.storage.getDirectory();
    const d = await root.getDirectoryHandle('dune-web', { create: true });
    const g = await d.getDirectoryHandle(`rom-${sha}`, { create: true });
    const gh = await g.getFileHandle('game.wasm', { create: true });
    const gw = await gh.createWritable(); await gw.write(Uint8Array.from(atob(gameB64), (c) => c.charCodeAt(0))); await gw.close();
    const r = await d.getDirectoryHandle('rom-input', { create: true });
    const rh = await r.getFileHandle('rom.bin', { create: true });
    const rw = await rh.createWritable(); await rw.write(Uint8Array.from(atob(romB64), (c) => c.charCodeAt(0))); await rw.close();
    const mh = await r.getFileHandle('rom.json', { create: true });
    const mw = await mh.createWritable(); await mw.write(new TextEncoder().encode(JSON.stringify({ name: 'Dune (USA).gen', sha256: sha, savedAt: Date.now() }))); await mw.close();
  }, { sha: ROM_SHA, gameB64, romB64 });
};

const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const report = { url: BASE, trials: [], errors: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
try {
  if (!process.env.DIP_URL) await waitForServer();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' });
  const page = await context.newPage();
  const notFound = [];
  page.on('pageerror', (error) => report.errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', (response) => { if (response.status() === 404) notFound.push(response.url()); });
  await page.goto(new URL('CREDITS.txt', BASE).href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await seedOpfs(page);
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: 20 * 60 * 1000, polling: 500 });
  await page.waitForSelector('#new-campaign', { state: 'visible', timeout: 120000 });
  await page.waitForFunction(() => {
    const audio = window.__DUNE_HOST?.audio;
    return !!(audio?.enabled && audio.context?.state === 'running' && audio.workletReady);
  }, null, { timeout: 120000, polling: 200 });
  // Wait for the native soundtrack (music starts a few seconds into the intro).
  await page.waitForFunction(() => window.__DUNE_HOST?.audio?.audibleRecently?.(600) === true, null, { timeout: 180000, polling: 250 });
  // And for the button cue capture, so the trial exercises the instant path.
  await page.waitForFunction(() => window.__BYOP_UI_CUE__?.ready === true, null, { timeout: 180000, polling: 250 });
  // The one-time capture mutes music for ~1 s and flushes; wait for the
  // soundtrack to be back before measuring continuity.
  await page.waitForTimeout(1800);
  await page.waitForFunction(() => window.__DUNE_HOST?.audio?.audibleRecently?.(600) === true, null, { timeout: 30000, polling: 250 });

  // Tap the post-gain device output (same signal the speakers get).
  const tapReady = await page.evaluate(() => {
    const audio = window.__DUNE_HOST.audio;
    try {
      const analyser = audio.context.createAnalyser();
      analyser.fftSize = 1024;
      audio.outputGain.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      window.__DIP__ = { samples: [], running: true, analyser, buffer };
      const sample = () => {
        if (!window.__DIP__?.running) return;
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0; let step = 0;
        for (let i = 0; i < buffer.length; i += 1) {
          const value = buffer[i]; sum += value * value;
          if (i > 0) step = Math.max(step, Math.abs(value - buffer[i - 1]));
        }
        window.__DIP__.samples.push({ t: performance.now(), rms: Math.sqrt(sum / buffer.length), step });
        if (window.__DIP__.samples.length > 8000) window.__DIP__.samples.shift();
        setTimeout(sample, 8);
      };
      sample();
      return true;
    } catch (error) { window.__DIP_ERROR__ = String(error.message); return false; }
  });
  if (!tapReady) note(`cannot tap the device output: ${await page.evaluate(() => window.__DIP_ERROR__ || 'unknown')}`);

  const snapshotCounters = () => page.evaluate(() => {
    const audio = window.__DUNE_HOST.audio;
    const stats = audio.stats();
    return { flushes: stats.worklet?.flushes ?? 0, underruns: stats.underruns ?? 0, sfxEvents: stats.worklet?.sfxEvents ?? 0, gain: audio.gainLevel, sound: audio.sound, music: audio.music };
  });

  // Make sure the soundtrack is actually steady before measuring (the one-time
  // cue capture mutes/flushes music for a moment).
  const waitForSteadyMusic = async () => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const level = await page.evaluate(() => {
        const samples = window.__DIP__?.samples || [];
        const now = performance.now();
        const recent = samples.filter((sample) => sample.t >= now - 400).map((sample) => sample.rms);
        if (recent.length < 8) return 0;
        recent.sort((a, b) => a - b);
        return recent[Math.floor(recent.length / 2)];
      });
      if (level > 0.004) return level;
      await page.waitForTimeout(250);
    }
    return 0;
  };
  const trials = [
    { name: 'new-campaign', selector: '#new-campaign' },
    { name: 'house-select', selector: '#house-1' },
  ];
  for (const trial of trials) {
    const steady = await waitForSteadyMusic();
    if (!(steady > 0.004)) note(`${trial.name}: soundtrack never became steady before the trial`);
    const before = await snapshotCounters();
    const t0 = await page.evaluate(() => performance.now());
    await page.locator(trial.selector).first().click({ timeout: 15000 });
    await page.waitForTimeout(800);
    const after = await snapshotCounters();
    const data = await page.evaluate(({ t0 }) => {
      const samples = window.__DIP__?.samples || [];
      const pre = samples.filter((sample) => sample.t >= t0 - 600 && sample.t <= t0 - 40).map((sample) => sample.rms);
      const post = samples.filter((sample) => sample.t >= t0 - 20 && sample.t <= t0 + 600);
      const baseline = pre.length ? pre.slice().sort((a, b) => a - b)[Math.floor(pre.length / 2)] : 0;
      const floor = Math.max(baseline * 0.2, 0.0015);
      // Longest run of near-silence inside the action window.
      let runStart = null; let longest = 0; let longestAt = null;
      for (const sample of post) {
        if (sample.rms < floor) { runStart ??= sample.t; } else if (runStart !== null) {
          const length = sample.t - runStart;
          if (length > longest) { longest = length; longestAt = runStart - t0; }
          runStart = null;
        }
      }
      if (runStart !== null) { const length = post[post.length - 1].t - runStart; if (length > longest) { longest = length; longestAt = runStart - t0; } }
      const peakStep = post.reduce((peak, sample) => Math.max(peak, sample.step), 0);
      return { samples: post.length, baseline: Math.round(baseline * 10000) / 10000, gapMs: Math.round(longest), gapAtMs: longestAt === null ? null : Math.round(longestAt), peakStep: Math.round(peakStep * 1000) / 1000 };
    }, { t0 });
    const result = { name: trial.name, wallStartMs: Math.round(t0), ...data, flushes: after.flushes - before.flushes, underruns: after.underruns - before.underruns, sfxEvents: after.sfxEvents - before.sfxEvents, gain: after.gain, music: after.music, sound: after.sound };
    report.trials.push(result);
    console.log('trial:', JSON.stringify(result));
    if (!(result.baseline > 0.003)) note(`${trial.name}: no music in the baseline (rms ${result.baseline})`);
    if (result.gapMs >= 40) note(`${trial.name}: ${result.gapMs} ms music gap at ${result.gapAtMs} ms after the press`);
    if (result.flushes !== 0) note(`${trial.name}: audio was flushed ${result.flushes} time(s) by the press`);
    if (result.underruns !== 0) note(`${trial.name}: ${result.underruns} underrun(s) during the press`);
    if (result.gain !== 1) note(`${trial.name}: output gain dropped to ${result.gain}`);
    if (result.sfxEvents < 1) note(`${trial.name}: the captured button cue did not play`);
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path: path.join(OUT, 'no-dip-after.png') });
  fs.writeFileSync(path.join(OUT, 'audio-no-dip.json'), JSON.stringify(report, null, 1));
  const unexpected404 = notFound.filter((url) => !/(credits\/|demo[\w-]*\.state\.bin|dune-sega-web\/)/.test(url));
  report.notFound = notFound;
  const pageErrors = report.errors.filter((error) => !(unexpected404.length === 0 && /Failed to load resource.*404/i.test(error)));
  report.pageErrors = pageErrors;
  if (pageErrors.length) note(`page errors: ${pageErrors.slice(0, 4).join(' | ')}`);
  if (problems.length) {
    console.log(`AUDIO-NO-DIP FAILED (${problems.length}):\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('AUDIO-NO-DIP OK');
  }
} catch (error) {
  note(`exception: ${error.message}`);
  fs.writeFileSync(path.join(OUT, 'audio-no-dip.json'), JSON.stringify(report, null, 1));
  console.log(`AUDIO-NO-DIP FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server?.kill();
}
