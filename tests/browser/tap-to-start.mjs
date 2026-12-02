// Tap-to-start: the normal startup screen is shown immediately, but the emulated
// machine (and therefore the original intro) stays frozen until the player taps
// anywhere on the screen.  The tap is a real gesture, so audio is unlocked then
// and the intro starts with sound.  Menu buttons are not intercepted: pressing
// NEW CAMPAIGN still opens the houses screen.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/tap-to-start.mjs

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.TAP_PORT || 4372);
const BASE = process.env.TAP_URL || `http://127.0.0.1:${PORT}/`;
const PAGE_URL = `${BASE}${BASE.includes('?') ? '&' : '?'}tapstart=1`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || path.join(ROOT, '.local/wasm-z80/http/rom.gen');
const GAME = process.env.DUNE_GAME || path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const OUT = path.join(ROOT, 'test-results', 'audio-fix', 'ui');
const problems = [];
const note = (message) => { problems.push(message); console.log(`TAP-START PROBLEM: ${message}`); };

fs.mkdirSync(OUT, { recursive: true });
for (const required of [ROM, GAME]) {
  if (!fs.existsSync(required)) {
    console.log(`tap-to-start SKIPPED: missing ${required}`);
    process.exit(0);
  }
}

const server = process.env.TAP_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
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

const stateOf = (page) => page.evaluate(() => {
  const host = window.__DUNE_HOST;
  const audio = host?.audio;
  const ui = window.__DUNE_UI__;
  return {
    running: !!host?.running,
    instructions: host?.metrics?.instructions ?? null,
    renderedFrames: host?.metrics?.renderedFrames ?? null,
    audioEnabled: !!audio?.enabled,
    contextState: audio?.context?.state ?? null,
    tapStart: window.__BYOP_TAPSTART__ || null,
    scene: ui?.state?.scene ?? null,
    view: ui?.view ?? null,
    homeVisible: !!document.querySelector('#new-campaign'),
    housesVisible: !!document.querySelector('#house-1'),
  };
});

const report = { url: PAGE_URL, errors: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
try {
  if (!process.env.TAP_URL) await waitForServer();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' });
  const page = await context.newPage();
  const notFound = [];
  page.on('pageerror', (error) => report.errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', (response) => { if (response.status() === 404) notFound.push(response.url()); });
  await page.goto(new URL('CREDITS.txt', BASE).href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await seedOpfs(page);
  await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: 20 * 60 * 1000, polling: 250 });
  await page.waitForSelector('#new-campaign', { state: 'visible', timeout: 120000 });
  await page.waitForTimeout(1500); // enough time for a rogue auto-start to show up
  const frozen = await stateOf(page);
  report.frozen = frozen;
  console.log('frozen startup:', JSON.stringify(frozen));
  if (!frozen.running) { /* expected */ } else note('the machine started before the first tap');
  if (!(frozen.instructions === 0 && frozen.renderedFrames === 0)) note(`the machine advanced before the tap (ins=${frozen.instructions}, frames=${frozen.renderedFrames})`);
  if (!frozen.homeVisible) note('the normal startup screen (home) is not visible while frozen');
  if (!frozen.tapStart || frozen.tapStart.startedAt !== null) note(`tap-start state is wrong: ${JSON.stringify(frozen.tapStart)}`);
  if (frozen.audioEnabled && frozen.contextState !== 'running') note(`audio context is ${frozen.contextState} before the tap`);
  await page.screenshot({ path: path.join(OUT, 'tapstart-frozen.png') });

  // A tap anywhere that is not a menu button releases the intro.
  await page.mouse.click(195, 420);
  await page.waitForFunction(() => window.__DUNE_HOST?.running === true, null, { timeout: 20000, polling: 100 });
  await page.waitForFunction(() => (window.__DUNE_HOST?.metrics?.renderedFrames ?? 0) > 0, null, { timeout: 30000, polling: 100 });
  const started = await stateOf(page);
  report.started = started;
  console.log('after background tap:', JSON.stringify(started));
  if (!started.running) note('the machine did not start after the background tap');
  if (!(started.renderedFrames > 0)) note('the native intro did not produce frames after the tap');
  if (!started.audioEnabled) note('the tap did not enable audio');
  if (started.contextState && started.contextState !== 'running') note(`AudioContext state after tap: ${started.contextState}`);
  await page.screenshot({ path: path.join(OUT, 'tapstart-after-tap.png') });
  // The original intro must actually be running after the tap (not just the
  // first frame): wait for a second of native frames and capture it.
  await page.waitForFunction(() => (window.__DUNE_HOST?.metrics?.renderedFrames ?? 0) > 60, null, { timeout: 30000, polling: 100 });
  const intro = await stateOf(page);
  report.intro = intro;
  console.log('intro running:', JSON.stringify(intro));
  if (!(intro.renderedFrames > 60)) note('the original intro is not playing after the tap');
  await page.screenshot({ path: path.join(OUT, 'tapstart-intro.png') });

  // Every launch shows the frozen startup screen again.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: 20 * 60 * 1000, polling: 250 });
  await page.waitForSelector('#new-campaign', { state: 'visible', timeout: 120000 });
  await page.waitForTimeout(800);
  const reload = await stateOf(page);
  report.reload = reload;
  console.log('after reload:', JSON.stringify(reload));
  if (reload.running) note('after reload the machine started before the tap');

  // Menu buttons keep their old function while frozen: NEW CAMPAIGN opens the
  // houses screen and the machine is released by the same real gesture.
  await page.click('#new-campaign', { timeout: 15000 });
  await page.waitForSelector('#house-1', { state: 'visible', timeout: 20000 });
  const afterButton = await stateOf(page);
  report.afterMenuButton = afterButton;
  console.log('after NEW CAMPAIGN:', JSON.stringify(afterButton));
  if (!afterButton.housesVisible) note('NEW CAMPAIGN did not open the houses screen');
  if (!afterButton.running) note('a menu button did not release the machine');

  const unexpected404 = notFound.filter((url) => !/(credits\/|demo[\w-]*\.state\.bin|dune-sega-web\/)/.test(url));
  report.notFound = notFound;
  const pageErrors = report.errors.filter((error) => !(unexpected404.length === 0 && /Failed to load resource.*404/i.test(error)));
  report.pageErrors = pageErrors;
  if (unexpected404.length) note(`unexpected 404s: ${unexpected404.slice(0, 4).join(' | ')}`);
  if (pageErrors.length) note(`page errors: ${pageErrors.slice(0, 4).join(' | ')}`);
  fs.writeFileSync(path.join(OUT, 'tap-to-start.json'), JSON.stringify(report, null, 1));
  if (problems.length) {
    console.log(`TAP-TO-START FAILED (${problems.length}):\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('TAP-TO-START OK');
  }
} catch (error) {
  note(`exception: ${error.message}`);
  fs.writeFileSync(path.join(OUT, 'tap-to-start.json'), JSON.stringify(report, null, 1));
  console.log(`TAP-TO-START FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server?.kill();
}
