// Regression: returning from the pause menu to the main menu must be fast.
// Pause -> MAIN MENU used to restore the native frontend snapshot and wait for a
// native 'main' scene; on a paused run that never matched and the watchdog only
// fell back to the HTML home after ~8 s. The fast path shows the HTML home
// through the normal curtain (~0.2-0.5 s). Also proves the fast home is usable:
// a new mission can be started from it afterwards.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/pause-main.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PAUSE_MAIN_PORT || 4624);
const URL = process.env.PAUSE_MAIN_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const GAME = path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const OUT = path.join(ROOT, 'test-results', 'pause-main');
const TIMEOUT = 20 * 60 * 1000;
const W = 390, H = 844;
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const MAX_RETURN_MS = 2000;
if (!ROM || !fs.existsSync(ROM)) { console.log('pause-main SKIPPED: set DUNE_ROM'); process.exit(0); }
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('PAUSE-MAIN PROBLEM: ' + message); };

const server = spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
for (let attempt = 0; attempt < 150; attempt += 1) { try { if ((await fetch(URL)).ok) break; } catch { /* wait */ } await new Promise((resolve) => setTimeout(resolve, 100)); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#byop-launch', { state: 'attached', timeout: 60000 });
  const gameB64 = fs.readFileSync(GAME).toString('base64');
  const romB64 = fs.readFileSync(ROM).toString('base64');
  await page.evaluate(async ({ sha, gameB64, romB64 }) => {
    const root = await navigator.storage.getDirectory();
    const write = async (handle, value) => { const w = await handle.createWritable(); await w.write(value); await w.close(); };
    const dir = await (await root.getDirectoryHandle('dune-web', { create: true })).getDirectoryHandle(`rom-${sha}`, { create: true });
    await write(await dir.getFileHandle('game.wasm', { create: true }), Uint8Array.from(atob(gameB64), (c) => c.charCodeAt(0)));
    const input = await (await root.getDirectoryHandle('dune-web', { create: true })).getDirectoryHandle('rom-input', { create: true });
    await write(await input.getFileHandle('rom.bin', { create: true }), Uint8Array.from(atob(romB64), (c) => c.charCodeAt(0)));
    await write(await input.getFileHandle('rom.json', { create: true }), new TextEncoder().encode(JSON.stringify({ name: 'Dune (USA).gen', sha256: sha, savedAt: Date.now() })));
  }, { sha: ROM_SHA, gameB64, romB64 });
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 500 });
  await page.waitForTimeout(1200);
  const state = () => page.evaluate(() => {
    const ui = window.__DUNE_UI__;
    return { view: ui?.view, displayed: ui?.displayed, scene: ui?.state?.scene, armed: ui?.state?.activeRunArmed, pending: ui?.pendingScreen ? { kind: ui.pendingScreen.kind, target: ui.pendingScreen.target } : null, busy: ui?.busy, supportVisible: !document.getElementById('home-support')?.hidden };
  });
  const waitFor = async (test, timeout, label) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { const s = await state(); if (test(s)) return s; await page.waitForTimeout(100); }
    throw new Error(`timeout waiting for ${label}`);
  };
  const shot = (name) => page.screenshot({ path: path.join(OUT, name) });

  // First mission from home.
  await page.evaluate(() => document.getElementById('new-campaign').click());
  await page.waitForTimeout(700);
  await page.evaluate(() => document.getElementById('house-1').click());
  await page.waitForTimeout(700);
  await page.evaluate(() => document.getElementById('mission-1').click());
  await page.waitForTimeout(700);
  await page.locator('#native-confirmation .confirmation-actions button').first().click().catch(() => {});
  await page.waitForTimeout(1800);
  for (let i = 0; i < 40; i += 1) {
    if (await page.locator('#native-yes').count()) break;
    await page.mouse.click(W / 2, H * 0.55);
    await page.waitForTimeout(500);
  }
  await page.click('#native-yes').catch(() => {});
  await waitFor((s) => s.scene === 'map' && s.armed === 1, 60000, 'mission map');
  await page.waitForTimeout(800);

  // Pause -> MAIN MENU -> confirm; measure from the confirm tap to the home screen.
  await page.evaluate(() => document.getElementById('native-menu').click());
  await waitFor((s) => s.scene === 'pause', 20000, 'pause screen');
  await page.waitForTimeout(500);
  await shot('01-pause.png');
  await page.evaluate(() => document.getElementById('main-menu').click());
  await page.waitForTimeout(700);
  const confirm = await page.evaluate(() => {
    const dialog = document.querySelector('#native-confirmation');
    if (!dialog || dialog.hidden) return false;
    const button = dialog.querySelector('.confirmation-actions button');
    if (!button) return false;
    button.click();
    return true;
  });
  if (!confirm) note('pause MAIN MENU did not open the confirmation dialog');
  const started = Date.now();
  const home = await waitFor((s) => s.view === 'home' && s.displayed === 'home' && s.supportVisible, MAX_RETURN_MS, 'fast main menu').catch(() => null);
  const returnMs = Date.now() - started;
  await shot('02-main-menu.png');
  console.log('pause -> main:', returnMs, 'ms', JSON.stringify(home));
  if (!home) note(`pause -> main did not reach the home screen within ${MAX_RETURN_MS} ms (got ${JSON.stringify(await state())})`);
  else if (returnMs > MAX_RETURN_MS) note(`pause -> main took ${returnMs} ms, expected <= ${MAX_RETURN_MS} ms`);

  // The fast home must be usable: start a new mission from it.
  await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('new-campaign').click());
  await page.waitForTimeout(700);
  await page.evaluate(() => document.getElementById('house-1').click());
  await page.waitForTimeout(700);
  await page.evaluate(() => document.getElementById('mission-1').click());
  await page.waitForTimeout(700);
  await page.locator('#native-confirmation .confirmation-actions button').first().click().catch(() => {});
  await page.waitForTimeout(1800);
  for (let i = 0; i < 40; i += 1) {
    if (await page.locator('#native-yes').count()) break;
    await page.mouse.click(W / 2, H * 0.55);
    await page.waitForTimeout(500);
  }
  await page.click('#native-yes').catch(() => {});
  const second = await waitFor((s) => s.scene === 'map' && s.armed === 1, 60000, 'second mission map').catch(() => null);
  console.log('second mission:', JSON.stringify(second));
  if (!second) note('a new mission could not be started from the fast main menu');
  await shot('03-second-mission.png');

  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, returnMs, maxReturnMs: MAX_RETURN_MS, home, secondMission: second, errors };
  fs.writeFileSync(path.join(OUT, 'pause-main.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, returnMs, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'PAUSE-MAIN FAILED' : 'PAUSE-MAIN OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('PAUSE-MAIN FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
