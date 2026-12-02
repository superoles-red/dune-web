// Launch-gate end-to-end: the game waits for a real tap before the intro starts
// and the tap unlocks audio inside the trusted gesture.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/launch-gate.mjs
//
// Seeds OPFS with the already-built core (like the other local probes) so the
// test measures the gate, not the in-browser recompiler.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.GATE_PORT || 4366);
const BASE = process.env.GATE_URL || `http://127.0.0.1:${PORT}/`;
const PAGE_URL = `${BASE}${BASE.includes('?') ? '&' : '?'}gate=1`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || path.join(ROOT, '.local/wasm-z80/http/rom.gen');
const GAME = process.env.DUNE_GAME || path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const OUT = path.join(ROOT, 'test-results', 'audio-fix', 'ui');
const TIMEOUT = 20 * 60 * 1000;
const problems = [];
const note = (message) => { problems.push(message); console.log(`GATE PROBLEM: ${message}`); };

fs.mkdirSync(OUT, { recursive: true });
for (const required of [ROM, GAME]) {
  if (!fs.existsSync(required)) {
    console.log(`launch-gate SKIPPED: missing ${required} (set DUNE_ROM / DUNE_GAME)`);
    process.exit(0);
  }
}
if (!fs.existsSync(CHROME)) {
  console.log(`launch-gate SKIPPED: Chrome not found at ${CHROME}`);
  process.exit(0);
}

const server = process.env.GATE_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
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

const report = { url: PAGE_URL, gate: null, errors: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
try {
  if (!process.env.GATE_URL) await waitForServer();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' });
  const page = await context.newPage();
  const notFound = [];
  page.on('pageerror', (error) => report.errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', (response) => { if (response.status() === 404) notFound.push(response.url()); });
  // Seed OPFS on the same origin without booting the app.
  const seedUrl = new URL('CREDITS.txt', BASE).href;
  await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await seedOpfs(page);
  await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  await page.waitForSelector('#dune-gate', { state: 'visible', timeout: 180000 });
  const before = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    return {
      gate: window.__BYOP_GATE__ || null,
      running: !!host?.running,
      audioEnabled: !!host?.audio?.enabled,
      contextState: host?.audio?.context?.state ?? null,
      renderedFrames: host?.metrics?.renderedFrames ?? null,
      instructions: host?.metrics?.instructions ?? null,
      ready: window.__BYOP_READY__ === true,
      playLabel: document.querySelector('#dune-gate .dg-label')?.textContent ?? null,
      gateVisible: !!document.querySelector('#dune-gate'),
    };
  });
  report.gate = before;
  console.log('before tap:', JSON.stringify(before));
  if (!before.gateVisible) note('launch gate is not visible');
  if (before.ready) note('the shell was already ready before the tap');
  if (before.running) note('the emulated machine started before the tap');
  if (before.audioEnabled) note('audio was enabled before the tap');
  if (before.renderedFrames > 0) note(`the native intro ran before the tap (${before.renderedFrames} frames)`);
  if (!/ИГРАТЬ|PLAY/i.test(before.playLabel || '')) note(`unexpected play label: ${before.playLabel}`);
  await page.screenshot({ path: path.join(OUT, 'gate-portrait.png') });

  // Landscape shot as well (a phone rotated before play).
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'gate-landscape.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);

  const tappedAt = Date.now();
  await page.click('#dune-gate .dg-play', { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector('#dune-gate'), null, { timeout: 20000, polling: 100 });
  const after = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    return {
      gate: window.__BYOP_GATE__ || null,
      result: window.__BYOP_GATE_RESULT__ || null,
      running: !!host?.running,
      audioEnabled: !!host?.audio?.enabled,
      contextState: host?.audio?.context?.state ?? null,
      workletReady: !!host?.audio?.workletReady,
      renderedFrames: host?.metrics?.renderedFrames ?? null,
    };
  });
  report.afterTap = { ...after, wallTapToStartMs: Date.now() - tappedAt };
  console.log('after tap:', JSON.stringify(report.afterTap));
  if (!after.running) note('the host did not start after the tap');
  if (!after.audioEnabled) note('audio was not enabled by the tap');
  if (after.contextState && after.contextState !== 'running') note(`AudioContext state after tap: ${after.contextState}`);
  if (!after.gate?.audioEnabled) note('gate report does not confirm audio');
  // The machine starts on the tap; give the intro a moment to produce frames.
  await page.waitForFunction(() => (window.__DUNE_HOST?.metrics?.renderedFrames ?? 0) > 0, null, { timeout: 20000, polling: 100 })
    .catch(() => note('the native intro did not start after the tap'));

  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 500 });
  await page.waitForSelector('#new-campaign', { state: 'visible', timeout: 120000 });
  const shell = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    const audio = host?.audio;
    return {
      ready: window.__BYOP_READY__ === true,
      running: !!host?.running,
      audioEnabled: !!audio?.enabled,
      contextState: audio?.context?.state ?? null,
      stats: audio?.stats?.() ?? null,
      cue: window.__BYOP_UI_CUE__?.snapshot?.() ?? null,
      scene: window.__DUNE_UI__?.state?.scene ?? null,
    };
  });
  report.shell = { ...shell, stats: shell.stats && { enabled: shell.stats.enabled, latencyMs: shell.stats.latencyMs, targetFrames: shell.stats.targetFrames, underruns: shell.stats.underruns } };
  console.log('shell:', JSON.stringify(report.shell));
  if (!shell.ready) note('shell never became ready after the tap');
  if (!shell.audioEnabled) note('audio missing in the running shell');
  if (!shell.cue?.installed) note('button-cue layer is not installed');
  await page.screenshot({ path: path.join(OUT, 'gate-after-play.png') });

  // Reload: the gate must be back before the app auto-starts anything.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#dune-gate', { state: 'visible', timeout: 120000 });
  const reload = await page.evaluate(() => ({ running: !!window.__DUNE_HOST?.running, audioEnabled: !!window.__DUNE_HOST?.audio?.enabled }));
  report.reload = reload;
  console.log('after reload:', JSON.stringify(reload));
  if (reload.running) note('after reload the machine started before the tap');
  if (reload.audioEnabled) note('after reload audio was enabled before the tap');

  fs.writeFileSync(path.join(OUT, 'launch-gate.json'), JSON.stringify(report, null, 1));
  // Local dev may not host the old deployment's ROM-derived credits/demo fixtures;
  // the shell treats those 404s as expected fallbacks.
  const unexpected404 = notFound.filter((url) => !/(credits\/|demo[\w-]*\.state\.bin|dune-sega-web\/)/.test(url));
  report.notFound = notFound;
  report.unexpected404 = unexpected404;
  if (unexpected404.length) note(`unexpected 404s: ${unexpected404.slice(0, 4).join(' | ')}`);
  // Chromium logs every failed subresource as a console error without the URL;
  // when all 404s are the expected legacy-fixture fallbacks, ignore that line.
  const pageErrors = report.errors.filter((error) => !(unexpected404.length === 0 && /Failed to load resource.*404/i.test(error)));
  report.pageErrors = pageErrors;
  if (pageErrors.length) note(`page errors: ${pageErrors.slice(0, 4).join(' | ')}`);
  if (problems.length) {
    console.log(`LAUNCH-GATE FAILED (${problems.length}):\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('LAUNCH-GATE OK');
  }
} catch (error) {
  note(`exception: ${error.message}`);
  fs.writeFileSync(path.join(OUT, 'launch-gate.json'), JSON.stringify(report, null, 1));
  console.log(`LAUNCH-GATE FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server?.kill();
}
