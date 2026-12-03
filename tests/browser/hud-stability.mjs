// Regression: the native top-right HUD (credits + building list), the bottom
// panel and the minimap viewport brackets must stay screen-fixed while the map
// is panned. The world is translated by the fractional camera remainder for
// smooth motion; the HUD used to be baked into that translatable frame, so the
// credits/icons visibly shook during a drag. The runtime now exposes the HUD as
// a separate layer (dune_web_expanded_hud_rgba) and the host draws it without
// the sub-pixel offset.
//
// The probe pans by half a world pixel at a time (0.61 CSS px at 100% zoom),
// finds two samples with the same integer camera but a different sub-pixel
// remainder, and checks:
//   * every canvas pixel covered by opaque HUD is identical in both samples
//     (the HUD did not move);
//   * world pixels in the middle of the map do change (the camera really moved).
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/hud-stability.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.HUD_STABILITY_PORT || 4627);
const URL = process.env.HUD_STABILITY_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const GAME = path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const OUT = path.join(ROOT, 'test-results', 'hud-stability');
const TIMEOUT = 20 * 60 * 1000;
const W = 390, H = 844, DPR = 3;
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
if (!ROM || !fs.existsSync(ROM)) { console.log('hud-stability SKIPPED: set DUNE_ROM'); process.exit(0); }
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('HUD-STABILITY PROBLEM: ' + message); };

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

  const stability = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    const canvas = document.getElementById('canvas');
    if (!host?.expandedHudFrame || !host?.drawExpandedFrame || !host?.exports?.dune_web_begin) {
      return { error: 'runtime does not expose a screen-fixed HUD layer (the HUD is baked into the camera-translated frame)' };
    }
    const ctx = canvas.getContext('2d');
    const exports = host.exports;
    // Pan in half-world-pixel steps: 0.61 CSS px / 1.21875 = 0.5 world px.
    if (!exports.dune_web_begin(195, 420)) return { error: 'could not start the camera drag' };
    const states = [];
    for (let step = 0; step < 6; step += 1) {
      if (step > 0) exports.dune_web_pan(0.61, 0);
      host.drawExpandedFrame();
      const camera = host.cameraDebug();
      const sub = host.cameraSubpixel();
      const pixels = new Uint8Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
      states.push({ step, camera: { x: camera?.cameraX, y: camera?.cameraY }, sub, pixels });
    }
    exports.dune_web_end();
    // Find two samples of the same integer camera with a different sub-pixel
    // remainder. The world is rasterised at the integer camera, so only the
    // host-side sub-pixel offset differs between them.
    let pair = null;
    for (let i = 0; i < states.length && !pair; i += 1) {
      for (let j = i + 1; j < states.length; j += 1) {
        const a = states[i], b = states[j];
        if (a.camera.x !== b.camera.x || a.camera.y !== b.camera.y) continue;
        const delta = Math.hypot(a.sub[0] - b.sub[0], a.sub[1] - b.sub[1]);
        if (delta >= 0.2) { pair = { a: i, b: j, delta }; break; }
      }
    }
    // The HUD layer is composed after the world frame (same camera state).
    host.drawExpandedFrame();
    const hudFrame = host.expandedHudFrame();
    if (!hudFrame) return { error: 'expanded HUD layer unavailable after drawing the map' };
    const hud = new Uint8Array(hudFrame.rgba);
    // Restore the mission view (the pan above was presentation-only).
    try { exports.dune_web_reset_view_camera?.(); } catch { /* best effort */ }
    host.drawExpandedFrame();
    if (!pair) return { states: states.map((s) => ({ camera: s.camera, sub: s.sub })), error: 'no two samples share the same integer camera with different sub-pixel offsets' };
    const width = canvas.width, height = canvas.height;
    const fw = hudFrame.width, fh = hudFrame.height;
    const src = (value, physical, frame) => Math.floor(((value + 1.5) * frame) / (physical + 2));
    const alpha = (u, v) => hud[(v * fw + u) * 4 + 3];
    const opaque = (u, v) => {
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const uu = u + dx, vv = v + dy;
        if (uu < 0 || vv < 0 || uu >= fw || vv >= fh || alpha(uu, vv) !== 255) return false;
      }
      return true;
    };
    const a = states[pair.a].pixels, b = states[pair.b].pixels;
    const colorDelta = (index) => Math.abs(a[index] - b[index]) + Math.abs(a[index + 1] - b[index + 1]) + Math.abs(a[index + 2] - b[index + 2]);
    let hudPixels = 0, hudMoved = 0;
    const step = 2;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const u = src(x, width, fw), v = src(y, height, fh);
        if (!opaque(u, v)) continue;
        hudPixels += 1;
        if (colorDelta((y * width + x) * 4) > 12) hudMoved += 1;
      }
    }
    // Control: the map in the middle-left of the screen must move.
    let worldMoved = 0;
    const worldX0 = Math.round(width * 0.12), worldX1 = Math.round(width * 0.45);
    const worldY0 = Math.round(height * 0.42), worldY1 = Math.round(height * 0.62);
    for (let y = worldY0; y < worldY1; y += 3) {
      for (let x = worldX0; x < worldX1; x += 3) {
        if (colorDelta((y * width + x) * 4) > 90) worldMoved += 1;
      }
    }
    return {
      pair: { a: pair.a, b: pair.b, delta: pair.delta, camera: states[pair.a].camera, subA: states[pair.a].sub, subB: states[pair.b].sub },
      hudPixels, hudMoved, worldMoved,
      canvas: { width, height }, hudLayer: { width: fw, height: fh },
    };
  });
  console.log('hud stability:', JSON.stringify(stability));
  if (stability.error) note(stability.error);
  else {
    if (!(stability.hudPixels > 200)) note(`too few opaque HUD pixels sampled: ${stability.hudPixels}`);
    if (stability.hudMoved > Math.max(2, Math.floor(stability.hudPixels * 0.002))) {
      note(`HUD moved with the sub-pixel camera offset: ${stability.hudMoved}/${stability.hudPixels} opaque HUD pixels changed between two frames of the same camera position`);
    }
    if (!(stability.worldMoved > 100)) note(`the world did not move between the two sub-pixel samples (${stability.worldMoved} changed pixels) — probe is inconclusive`);
  }
  await page.screenshot({ path: path.join(OUT, '01-hud-stable.png') });
  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, stability, errors };
  fs.writeFileSync(path.join(OUT, 'hud-stability.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'HUD-STABILITY FAILED' : 'HUD-STABILITY OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('HUD-STABILITY FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
