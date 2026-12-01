// Regression: the native top-right map HUD (credits + building list) must stay
// inside the portrait safe area of an installed iPhone web app. The shell
// measures the status-bar inset (fallback 47+9 CSS px in emulation) and the
// runtime shifts the native top HUD band down by it; the strip above the HUD
// must be black, and the HUD content must start below the inset.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/safearea.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.SAFE_AREA_PORT || 4622);
const URL = process.env.SAFE_AREA_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const GAME = path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const OUT = path.join(ROOT, 'test-results', 'safearea');
const TIMEOUT = 20 * 60 * 1000;
const W = 390, H = 844, DPR = 3;
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
if (!ROM || !fs.existsSync(ROM)) { console.log('safearea SKIPPED: set DUNE_ROM'); process.exit(0); }
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('SAFEAREA PROBLEM: ' + message); };

const server = spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
for (let attempt = 0; attempt < 150; attempt += 1) { try { if ((await fetch(URL)).ok) break; } catch { /* wait */ } await new Promise((resolve) => setTimeout(resolve, 100)); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const context = await browser.newContext({
    viewport: { width: W, height: H }, deviceScaleFactor: DPR, isMobile: true, hasTouch: true, locale: 'ru-RU',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    // Installed iPhone web app: the page draws under the status bar.
    Object.defineProperty(navigator, 'standalone', { get: () => true });
  });
  const seed = async () => {
    const gameB64 = fs.readFileSync(GAME).toString('base64');
    const romB64 = fs.readFileSync(ROM).toString('base64');
    await page.evaluate(async ({ sha, gameB64, romB64 }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('dune-web', { create: true })).getDirectoryHandle(`rom-${sha}`, { create: true });
      const write = async (handle, value) => { const w = await handle.createWritable(); await w.write(value); await w.close(); };
      await write(await dir.getFileHandle('game.wasm', { create: true }), Uint8Array.from(atob(gameB64), (c) => c.charCodeAt(0)));
      const input = await (await root.getDirectoryHandle('dune-web', { create: true })).getDirectoryHandle('rom-input', { create: true });
      await write(await input.getFileHandle('rom.bin', { create: true }), Uint8Array.from(atob(romB64), (c) => c.charCodeAt(0)));
      await write(await input.getFileHandle('rom.json', { create: true }), new TextEncoder().encode(JSON.stringify({ name: 'Dune (USA).gen', sha256: sha, savedAt: Date.now() })));
    }, { sha: ROM_SHA, gameB64, romB64 });
  };
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#byop-launch', { state: 'attached', timeout: 60000 });
  await seed();
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 500 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => document.getElementById('new-campaign').click()); await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('house-1').click()); await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('mission-1').click()); await page.waitForTimeout(800);
  await page.locator('#native-confirmation .confirmation-actions button').first().click().catch(() => {});
  await page.waitForTimeout(2000);
  for (let i = 0; i < 40; i += 1) {
    if (await page.locator('#native-yes').count()) break;
    await page.mouse.click(W / 2, H * 0.55);
    await page.waitForTimeout(500);
  }
  await page.click('#native-yes').catch(() => {});
  for (let i = 0; i < 80; i += 1) {
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => ({ armed: window.__DUNE_UI__?.state?.activeRunArmed, scene: window.__DUNE_UI__?.state?.scene }));
    if (state.armed === 1 && state.scene === 'map') break;
  }
  await page.waitForTimeout(1500);
  const info = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const canvas = document.getElementById('canvas');
    return {
      inset: parseFloat(style.getPropertyValue('--app-map-hud-top')) || 0,
      safeTop: style.getPropertyValue('--app-safe-top'),
      iphoneInset: document.documentElement.dataset.iphonePortraitInset,
      standalone: navigator.standalone === true,
      canvas: { w: canvas.width, h: canvas.height, cssW: canvas.clientWidth, cssH: canvas.clientHeight },
      scene: window.__DUNE_UI__?.state?.scene,
    };
  });
  console.log('safe area:', JSON.stringify(info));
  if (!info.standalone) note('standalone iPhone emulation was not detected');
  if (!(info.inset >= 40 && info.inset <= 96)) note(`portrait safe inset is ${info.inset} CSS px, expected 40..96`);
  if (info.scene !== 'map') note(`scene is ${info.scene}, expected map`);
  const physicalInset = Math.round(info.inset * DPR);
  const hud = await page.evaluate((physicalInset) => {
    const canvas = document.getElementById('canvas');
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const bright = (x, y) => data[(y * width + x) * 4] + data[(y * width + x) * 4 + 1] + data[(y * width + x) * 4 + 2] > 90;
    const x0 = Math.round(width * 0.55), x1 = width - 1;
    let aboveNonBlack = 0, aboveTotal = 0;
    for (let y = 2; y < Math.max(2, physicalInset - 6); y += 2) {
      for (let x = x0; x <= x1; x += 2) { aboveTotal += 1; if (bright(x, y)) aboveNonBlack += 1; }
    }
    let belowBright = 0, belowTotal = 0;
    const yTop = Math.min(height - 2, physicalInset + 4), yBottom = Math.min(height - 2, physicalInset + 170);
    for (let y = yTop; y <= yBottom; y += 2) {
      for (let x = x0; x <= x1; x += 2) { belowTotal += 1; if (bright(x, y)) belowBright += 1; }
    }
    return { aboveNonBlack, aboveTotal, belowBright, belowTotal };
  }, physicalInset);
  console.log('hud pixels:', JSON.stringify({ physicalInset, ...hud }));
  if (hud.aboveTotal > 100 && hud.aboveNonBlack > 0) note(`top-right HUD paints above the safe area: ${hud.aboveNonBlack}/${hud.aboveTotal} bright pixels`);
  if (hud.belowTotal > 100 && hud.belowBright < 27) note(`top-right HUD is missing below the safe area: ${hud.belowBright}/${hud.belowTotal} bright pixels`);
  await page.screenshot({ path: path.join(OUT, '01-safe-area-map.png') });
  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, info, physicalInset, ...hud, errors };
  fs.writeFileSync(path.join(OUT, 'safearea.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'SAFEAREA FAILED' : 'SAFEAREA OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('SAFEAREA FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
