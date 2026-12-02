// Home-screen "INTRO" button: rewinds the original opening in place.  The home
// screen and its buttons must stay; the intro replays in its normal place (the
// home hero area), exactly like on startup — not on a separate full-screen page.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/intro-replay.mjs

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.REPLAY_PORT || 4374);
const BASE = process.env.REPLAY_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || path.join(ROOT, '.local/wasm-z80/http/rom.gen');
const GAME = process.env.DUNE_GAME || path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const OUT = path.join(ROOT, 'test-results', 'audio-fix', 'ui');
const problems = [];
const note = (message) => { problems.push(message); console.log(`INTRO-REPLAY PROBLEM: ${message}`); };

fs.mkdirSync(OUT, { recursive: true });
for (const required of [ROM, GAME]) {
  if (!fs.existsSync(required)) {
    console.log(`intro-replay SKIPPED: missing ${required}`);
    process.exit(0);
  }
}
const server = process.env.REPLAY_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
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
  const ui = window.__DUNE_UI__; const host = window.__DUNE_HOST;
  const audio = host?.audio; const st = audio?.stats?.() ?? null;
  const button = document.querySelector('#replay-intro');
  const visible = (element) => { if (!element) return false; const r = element.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  return {
    ready: window.__BYOP_READY__ === true,
    scene: ui?.state?.scene ?? null,
    sceneReady: ui?.state?.sceneReady === true,
    view: ui?.view ?? null,
    displayed: ui?.displayed ?? null,
    uiHidden: !!ui?.element?.hidden,
    homeVisible: visible(document.querySelector('#new-campaign')),
    buttonVisible: visible(button),
    buttonLabel: button?.querySelector('.intro-replay-label')?.textContent ?? null,
    buttonAria: button?.getAttribute('aria-label') ?? null,
    homeVideoStarted: ui?.homeVideoStarted === true,
    heroPaints: ui?.heroPaints ?? null,
    renderedFrames: host?.metrics?.renderedFrames ?? null,
    instructions: host?.metrics?.instructions ?? null,
    audioEnabled: !!audio?.enabled,
    audioRms: st?.rms ?? null,
    nativeAudioRecent: audio?.audibleRecently?.(700) === true,
  };
});

const report = { url: BASE, errors: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
try {
  if (!process.env.REPLAY_URL) await waitForServer();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' })).newPage();
  const notFound = [];
  page.on('pageerror', (error) => report.errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', (response) => { if (response.status() === 404) notFound.push(response.url()); });
  await page.goto(new URL('CREDITS.txt', BASE).href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await seedOpfs(page);
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: 20 * 60 * 1000, polling: 250 });
  await page.waitForSelector('#new-campaign', { state: 'visible', timeout: 120000 });
  await page.waitForFunction(() => window.__DUNE_UI__?.state?.scene === 'main' && window.__DUNE_UI__?.state?.sceneReady === true, null, { timeout: 60000, polling: 250 });
  await page.waitForFunction(() => window.__DUNE_HOST?.audio?.audibleRecently?.(700) === true, null, { timeout: 60000, polling: 250 });
  await page.waitForTimeout(600);

  const before = await stateOf(page);
  report.before = before;
  console.log('before replay:', JSON.stringify(before));
  if (!before.homeVisible) note('home screen is not visible before the replay');
  if (!before.buttonVisible) note('the INTRO button is not visible on the home screen');
  if (!/ЗАСТАВКА|INTRO/i.test(before.buttonLabel || '')) note(`unexpected INTRO label: ${before.buttonLabel}`);
  if (!before.buttonAria) note('the INTRO button has no accessible label');
  if (before.uiHidden) note('the home screen is hidden before the replay');
  await page.screenshot({ path: path.join(OUT, 'intro-replay-button.png') });

  const framesBefore = before.renderedFrames ?? 0;
  await page.click('#replay-intro', { timeout: 15000 });
  // The console rewinds: the native scene must leave the main menu and the intro
  // must render again, while the HTML home and its buttons stay in place.
  await page.waitForFunction(() => ['boot', 'title'].includes(window.__DUNE_UI__?.state?.scene), null, { timeout: 20000, polling: 100 });
  await page.waitForFunction((frames) => (window.__DUNE_HOST?.metrics?.renderedFrames ?? 0) > frames + 45, framesBefore, { timeout: 30000, polling: 100 });
  const during = await stateOf(page);
  report.during = { ...during, framesBefore };
  console.log('during replay:', JSON.stringify(report.during));
  if (during.uiHidden) note('the home screen was hidden: the intro must replay in place, not as a separate screen');
  if (!during.homeVisible) note('the home menu buttons disappeared during the intro replay');
  if (!during.buttonVisible) note('the INTRO button disappeared during the intro replay');
  if (during.view !== 'home') note(`the UI switched to a separate view (${during.view}) during the intro replay`);
  if (!(during.renderedFrames > framesBefore + 45)) note('the original intro did not render after the rewind');
  // The home hero has to show the live intro again (not stay on the static title).
  await page.waitForFunction(() => window.__DUNE_UI__?.homeVideoStarted === true, null, { timeout: 15000, polling: 100 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, 'intro-replay-playing.png') });

  // The intro must come back to the original main menu on its own; the home stays.
  await page.waitForFunction(() => window.__DUNE_UI__?.state?.scene === 'main' && window.__DUNE_UI__?.state?.sceneReady === true, null, { timeout: 60000, polling: 150 });
  await page.waitForFunction(() => window.__DUNE_HOST?.audio?.audibleRecently?.(700) === true, null, { timeout: 30000, polling: 250 });
  await page.waitForTimeout(500);
  const after = await stateOf(page);
  report.after = after;
  console.log('after replay:', JSON.stringify(after));
  if (after.uiHidden) note('the home screen is hidden after the intro replay');
  if (!after.homeVisible) note('home screen is not visible after the intro replay');
  if (!after.buttonVisible) note('the INTRO button disappeared after the replay');
  if (after.view !== 'home') note(`unexpected view after replay: ${after.view}`);
  if (!(after.scene === 'main')) note(`scene after replay is ${after.scene}, expected main`);
  if (!after.audioEnabled) note('audio was lost after the intro replay');
  if (!after.nativeAudioRecent) note('no music after the intro replay');
  if (!(after.audioRms > 0)) note(`audio pipeline reports no signal after replay (rms ${after.audioRms})`);
  // The menu buttons must still be usable (not just painted).
  const clicked = await page.evaluate(() => {
    const button = document.querySelector('#new-campaign');
    if (!button) return false;
    button.click();
    return true;
  });
  report.menuUsable = clicked;
  if (!clicked) note('the menu buttons are not clickable after the replay');
  await page.waitForTimeout(300);
  report.afterMenu = await stateOf(page);
  console.log('after menu click:', JSON.stringify({ view: report.afterMenu.view, scene: report.afterMenu.scene }));
  await page.screenshot({ path: path.join(OUT, 'intro-replay-after.png') });

  const unexpected404 = notFound.filter((url) => !/(credits\/|demo[\w-]*\.state\.bin|dune-sega-web\/)/.test(url));
  report.notFound = notFound;
  const pageErrors = report.errors.filter((error) => !(unexpected404.length === 0 && /Failed to load resource.*404/i.test(error)));
  report.pageErrors = pageErrors;
  if (unexpected404.length) note(`unexpected 404s: ${unexpected404.slice(0, 4).join(' | ')}`);
  if (pageErrors.length) note(`page errors: ${pageErrors.slice(0, 4).join(' | ')}`);
  fs.writeFileSync(path.join(OUT, 'intro-replay.json'), JSON.stringify(report, null, 1));
  if (problems.length) {
    console.log(`INTRO-REPLAY FAILED (${problems.length}):\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('INTRO-REPLAY OK');
  }
} catch (error) {
  note(`exception: ${error.message}`);
  fs.writeFileSync(path.join(OUT, 'intro-replay.json'), JSON.stringify(report, null, 1));
  console.log(`INTRO-REPLAY FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server?.kill();
}
