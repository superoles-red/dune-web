// Regression: in the portrait safe area of an installed iPhone web app the
// native top-right map HUD (credits + building list) must stay below the
// status-bar inset, while the mission map itself stays full-bleed and continues
// behind the status bar. The shell measures the inset (fallback 47+9 CSS px in
// emulation) and the runtime shifts ONLY the top HUD band down by it; the strip
// above the HUD must show the same map as without the inset, not a black bar
// (the user: "safe area is for buttons and interface, the map must be shown
// everywhere"). The mission-1 initial camera looks at the void above the map
// island, so the full-bleed probe moves the presentation camera onto real
// terrain (native camera word $E3EE + dune_web_reset_view_camera) and restores
// it; no game tick runs between the write and the read.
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
  // The native top-right HUD must start below the measured inset. The map is
  // allowed (and expected) to be visible above it now, so only the "HUD is
  // present below the inset" half of the old check remains.
  const hud = await page.evaluate((physicalInset) => {
    const canvas = document.getElementById('canvas');
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const bright = (x, y) => data[(y * width + x) * 4] + data[(y * width + x) * 4 + 1] + data[(y * width + x) * 4 + 2] > 90;
    const x0 = Math.round(width * 0.55), x1 = width - 1;
    let belowBright = 0, belowTotal = 0;
    const yTop = Math.min(height - 2, physicalInset + 4), yBottom = Math.min(height - 2, physicalInset + 170);
    for (let y = yTop; y <= yBottom; y += 2) {
      for (let x = x0; x <= x1; x += 2) { belowTotal += 1; if (bright(x, y)) belowBright += 1; }
    }
    return { belowBright, belowTotal };
  }, physicalInset);
  console.log('hud pixels:', JSON.stringify({ physicalInset, ...hud }));
  if (hud.belowTotal > 100 && hud.belowBright < 27) note(`top-right HUD is missing below the safe area: ${hud.belowBright}/${hud.belowTotal} bright pixels`);
  await page.screenshot({ path: path.join(OUT, '01-safe-area-map.png') });

  // Map full-bleed contract: with the measured inset published, the expanded
  // frame rows above the shifted top HUD must contain the same world as the
  // frame without the inset. The probe freezes the machine, moves the
  // presentation camera ($E3EE + reset) over real terrain inside the mission
  // rectangle, reads both frames, draws the shifted one for the screenshot and
  // leaves the camera for the restore step below. Presentation-only, same
  // technique as the mask contract in tests/browser/overscan.mjs.
  const strip = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    const setTop = host?.exports?.dune_web_set_map_hud_top;
    const resetCamera = host?.exports?.dune_web_reset_view_camera;
    if (!host?.expandedFrame || !setTop || !resetCamera || !host.abi?.fields) return { error: 'host lacks the expanded-frame camera hooks' };
    const fields = host.abi.fields;
    const base = host.exports.dune_cpu_ptr() + fields.OFF_RAM;
    const memory = new DataView(host.memory.buffer);
    const word = (offset) => memory.getUint16(base + offset, false);
    const put = (offset, value) => memory.setUint16(base + offset, value, false);
    const style = getComputedStyle(document.documentElement);
    const rect = document.getElementById('canvas').getBoundingClientRect();
    const inset = parseFloat(style.getPropertyValue('--app-map-hud-top')) || 0;
    const ratio = inset / rect.height;
    const grab = () => { const frame = host.expandedFrame(); return frame ? { width: frame.width, height: frame.height, data: new Uint8Array(frame.rgba) } : null; };
    const count = (frame) => {
      if (!frame) return null;
      const hudRows = Math.round(frame.height * ratio);
      const x0 = Math.round(frame.width * 0.25), x1 = Math.round(frame.width * 0.75);
      let total = 0, nonBlack = 0;
      for (let y = 2; y < hudRows - 2; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const i = (y * frame.width + x) * 4; total += 1;
          if (frame.data[i] + frame.data[i + 1] + frame.data[i + 2] > 24) nonBlack += 1;
        }
      }
      return { hudRows, total, nonBlack };
    };
    try { host.exports.dune_web_set_paused?.(1); } catch { /* presentation read works either way */ }
    const saved = { x: word(0xe3ec), y: word(0xe3ee) };
    setTop(0);
    let best = { dy: 0, ref: null };
    for (const dy of [120, 160, 200, 240, 280, 320, 360]) {
      put(0xe3ee, saved.y + dy);
      resetCamera();
      const frame = grab();
      const ref = count(frame);
      if (ref && (!best.ref || ref.nonBlack > best.ref.nonBlack)) best = { dy, ref };
    }
    put(0xe3ee, saved.y + best.dy);
    resetCamera();
    setTop(ratio);
    const current = count(grab());
    setTop(0);
    const reference = count(grab());
    setTop(ratio);
    try { host.drawExpandedFrame?.(); } catch { /* screenshot is best effort */ }
    return { ratio, saved, best, current, reference, canvas: { w: rect.width, h: rect.height } };
  });
  console.log('map strip:', JSON.stringify(strip));
  if (strip.error) note(`map-in-safe-area probe unavailable: ${strip.error}`);
  else {
    if (!strip.reference || strip.reference.total < 1000) note('map-in-safe-area probe: no strip sampled');
    else {
      const refRatio = strip.reference.nonBlack / strip.reference.total;
      if (refRatio < 0.10) note(`map-in-safe-area probe found almost no map above the HUD (${strip.reference.nonBlack}/${strip.reference.total})`);
      if (strip.reference.nonBlack > 100 && strip.current && strip.current.nonBlack < strip.reference.nonBlack * 0.9) {
        note(`safe-area strip above the top HUD is blacked out instead of showing the map: ${strip.current.nonBlack}/${strip.current.total} non-black pixels vs ${strip.reference.nonBlack}/${strip.reference.total} without the inset`);
      }
    }
    await page.screenshot({ path: path.join(OUT, '02-map-in-safe-area.png') });
  }
  const restored = await page.evaluate(({ saved, ratio }) => {
    const host = window.__DUNE_HOST;
    if (!host?.expandedFrame || !host.exports?.dune_web_reset_view_camera || !saved) return { error: 'nothing to restore' };
    const fields = host.abi.fields;
    const base = host.exports.dune_cpu_ptr() + fields.OFF_RAM;
    const memory = new DataView(host.memory.buffer);
    memory.setUint16(base + 0xe3ec, saved.x, false);
    memory.setUint16(base + 0xe3ee, saved.y, false);
    host.exports.dune_web_reset_view_camera();
    host.exports.dune_web_set_map_hud_top?.(ratio);
    const camera = host.cameraDebug();
    try { host.exports.dune_web_set_paused?.(0); } catch { /* ignore */ }
    try { host.drawExpandedFrame?.(); } catch { /* ignore */ }
    return { cameraY: camera?.cameraY, nativeCameraY: camera?.nativeCameraY, map: camera?.map };
  }, { saved: strip.saved || null, ratio: strip.ratio || 0 });
  console.log('restored camera:', JSON.stringify(restored));
  if (restored.error) note(`safe-area camera restore unavailable: ${restored.error}`);
  else if (restored.map !== 1 || Math.abs((restored.cameraY || 0) - (restored.nativeCameraY || 0)) > 3) {
    note(`safe-area camera was not restored: cameraY=${restored.cameraY}, nativeCameraY=${restored.nativeCameraY}`);
  }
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
