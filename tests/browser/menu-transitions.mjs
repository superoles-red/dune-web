// Menu transitions end-to-end: home <-> options, mission pause/resume,
// pause -> main menu (fast), then options again from that fast main menu
// (the sequence that used to hang on a black screen), plus a new mission.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/menu-transitions.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.MENU_PORT || 4626);
const URL = process.env.MENU_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const GAME = path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const OUT = path.join(ROOT, 'test-results', 'menu-transitions');
const TIMEOUT = 20 * 60 * 1000;
const W = 390, H = 844;
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
if (!ROM || !fs.existsSync(ROM)) { console.log('menu-transitions SKIPPED: set DUNE_ROM'); process.exit(0); }
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('MENU PROBLEM: ' + message); };

const server = spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
for (let attempt = 0; attempt < 150; attempt += 1) { try { if ((await fetch(URL)).ok) break; } catch { /* wait */ } await new Promise((resolve) => setTimeout(resolve, 100)); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' })).newPage();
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

  const raw = () => page.evaluate(() => {
    const ui = window.__DUNE_UI__;
    let scene = null;
    try {
      const host = window.__DUNE_HOST;
      const ptr = host.exports.dune_web_campaign_json();
      const bytes = new Uint8Array(host.memory.buffer, ptr);
      let end = 0; while (end < bytes.length && bytes[end]) end += 1;
      scene = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end))).scene;
    } catch { /* runtime not ready */ }
    return {
      scene, view: ui?.view, displayed: ui?.displayed,
      pending: ui?.pendingScreen ? { kind: ui.pendingScreen.kind, target: ui.pendingScreen.target, sent: !!ui.pendingScreen.sent, awaiting: !!ui.pendingScreen.awaitingCover } : null,
      busy: ui?.busy, curtain: ui?.curtain?.debug?.(), supportVisible: !document.getElementById('home-support')?.hidden,
    };
  });
  const waitFor = async (test, timeout, label) => {
    const deadline = Date.now() + timeout;
    let last = null;
    while (Date.now() < deadline) {
      last = await raw();
      if (test(last)) return { state: last, ms: timeout - (deadline - Date.now()) };
      await page.waitForTimeout(100);
    }
    return { state: last, ms: timeout, timedOut: true, label };
  };
  const shot = (name) => page.screenshot({ path: path.join(OUT, name) });
  const settled = () => waitFor((s) => !s.busy && !s.pending && !s.curtain?.active, 15000, 'settled');
  const clickBack = async () => {
    await settled();
    const clicked = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('#scene-ui button')].filter((button) => button.offsetParent !== null);
      const back = buttons.find((button) => /back|назад/i.test(button.getAttribute('aria-label') || '') || /^\s*(back|назад)\s*$/i.test(button.textContent.trim()));
      if (!back) return null;
      back.click();
      return back.getAttribute('aria-label') || back.textContent.trim();
    });
    console.log('back clicked:', JSON.stringify(clicked));
    return clicked;
  };
  const steps = [];
  const step = async (name, action, test, timeout, label) => {
    const started = Date.now();
    await action();
    const result = await waitFor(test, timeout, label || name);
    const entry = { name, ms: Date.now() - started, timedOut: !!result.timedOut, state: result.state };
    steps.push(entry);
    console.log(name, JSON.stringify(entry));
    if (result.timedOut) note(`${name}: timeout waiting for ${label || name} (last ${JSON.stringify(result.state)})`);
    return entry;
  };

  // Wait for the native main menu, then make sure the frontend main-menu
  // snapshot is captured (the game does it on the intro; the test forces the
  // fetch so the fixture is deterministic).
  await waitFor((s) => s.scene === 'main', 60000, 'native main');
  await page.waitForTimeout(600);
  await page.evaluate(async () => { await (await fetch('./frontend.state.bin')).arrayBuffer(); });
  await page.waitForTimeout(400);
  await shot('01-home.png');

  // A. home -> OPTIONS -> BACK -> home.
  await step('home→options', () => page.evaluate(() => document.getElementById('open-options').click()),
    (s) => s.view === 'native' && s.displayed === 'options', 15000);
  await shot('02-options.png');
  await step('options→home', clickBack, (s) => s.view === 'home' && s.displayed === 'home', 15000);
  await shot('03-home-again.png');

  // B. home -> mission -> pause -> resume(map) -> pause -> main menu.
  const startMission = async () => {
    await settled();
    await page.evaluate(() => document.getElementById('new-campaign').click());
    await page.waitForTimeout(600);
    await page.evaluate(() => document.getElementById('house-1').click());
    await page.waitForTimeout(600);
    await page.evaluate(() => document.getElementById('mission-1').click());
    await page.waitForTimeout(600);
    await page.locator('#native-confirmation .confirmation-actions button').first().click().catch(() => {});
    await page.waitForTimeout(1800);
    for (let i = 0; i < 40; i += 1) { if (await page.locator('#native-yes').count()) break; await page.mouse.click(W / 2, H * 0.55); await page.waitForTimeout(500); }
    await page.click('#native-yes').catch(() => {});
    const map = await waitFor((s) => s.scene === 'map', 60000, 'mission map');
    if (map.timedOut) note('mission did not start');
    return map;
  };
  await startMission();
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('native-menu').click());
  await waitFor((s) => s.scene === 'pause', 20000, 'pause');
  await shot('04-pause.png');
  await step('pause→resume(map)', clickBack, (s) => s.scene === 'map', 20000);
  await page.waitForTimeout(700);
  await settled();
  await page.evaluate(() => document.getElementById('native-menu').click());
  await waitFor((s) => s.scene === 'pause', 20000, 'pause again');
  await page.waitForTimeout(400);
  await step('pause→main', async () => {
    await page.evaluate(() => document.getElementById('main-menu').click());
    const dialogVisible = await page.waitForSelector('#native-confirmation:not([hidden])', { timeout: 8000 }).then(() => true).catch(() => false);
    if (!dialogVisible) note('pause MAIN MENU did not open the confirmation dialog');
    else await page.evaluate(() => document.querySelector('#native-confirmation .confirmation-actions button')?.click());
  }, (s) => s.view === 'home' && s.displayed === 'home' && s.supportVisible, 5000);
  await shot('05-main-after-pause.png');

  // C. The reported hang: OPTIONS right after the fast pause -> main menu.
  await page.waitForTimeout(600);
  await step('main→options (after pause)', () => page.evaluate(() => document.getElementById('open-options').click()),
    (s) => s.view === 'native' && s.displayed === 'options', 15000);
  await shot('06-options-after-pause.png');
  await step('options→main (after pause)', clickBack, (s) => s.view === 'home' && s.displayed === 'home', 15000);
  await shot('07-home-after-options.png');

  // D. A new mission must still start from this home.
  await page.waitForTimeout(600);
  await startMission();
  await page.waitForTimeout(800);
  await shot('08-second-mission.png');

  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, steps, errors };
  fs.writeFileSync(path.join(OUT, 'menu-transitions.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, steps: steps.map((s) => ({ name: s.name, ms: s.ms, timedOut: s.timedOut })), screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'MENU-TRANSITIONS FAILED' : 'MENU-TRANSITIONS OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('MENU-TRANSITIONS FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
