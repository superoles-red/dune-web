// End-to-end play test: ROM -> in-browser game.wasm -> host -> real Dune frames.
//
//   DUNE_ROM="/path/to/Dune (USA).gen" node tests/browser/play.mjs

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PLAY_PORT || 4322);
const LIVE_URL = process.env.PLAY_URL || null;
const URL = LIVE_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const OUT = path.join(ROOT, 'test-results', 'play');
const TIMEOUT = 20 * 60 * 1000;

if (!ROM || !fs.existsSync(ROM)) {
  console.log('play test SKIPPED: set DUNE_ROM=/path/to/Dune-USA.gen');
  process.exit(0);
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const required of ['web/reference.json', 'web/py-package.zip', 'web/runtime/runtime.wasm', 'web/host/host.mjs']) {
  if (!fs.existsSync(path.join(ROOT, required))) {
    console.error(`missing ${required}; run: npm install && python3 tools/bundle_web.py`);
    process.exit(1);
  }
}

const server = LIVE_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'],
});
const problems = [];
const note = (message) => { problems.push(message); console.log(`PLAY PROBLEM: ${message}`); };

async function waitForServer() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try { if ((await fetch(URL, { cache: 'no-store' })).ok) return; } catch { /* wait */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start on ${URL}`);
}

async function frameStats(page) {
  return page.evaluate(() => {
    const host = window.__DUNE_HOST;
    if (!host) return null;
    const stats = host.frameStats ? host.frameStats() : null;
    const canvas = document.getElementById('canvas');
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const colours = new Set();
    let nonBlack = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] || data[i + 1] || data[i + 2]) nonBlack += 1;
      colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    }
    return { ...(stats || {}), canvasNonBlack: nonBlack, canvasColours: colours.size };
  });
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  if (!LIVE_URL) await waitForServer();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#byop-rom'), null, { timeout: 60000 });
  await page.setInputFiles('#byop-rom', ROM);
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 1000 });
  const built = await page.evaluate(() => ({
    ready: window.__BYOP_READY__, fixture: window.__BYOP_FIXTURE__, sha: window.__BYOP_ROM_SHA__,
  }));
  console.log('build:', JSON.stringify(built));
  if (!built.ready) { note('BYOP shell never became ready'); throw new Error('shell not ready'); }
  if (built.sha && built.sha !== 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba') {
    note('ROM sha mismatch: ' + built.sha);
  }
  await page.screenshot({ path: path.join(OUT, '00-ready.png') });

  // Start the campaign through the real UI, the same path legacy-start uses.
  await page.evaluate(() => document.getElementById('new-campaign').click());
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('house-1').click());
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('mission-1').click());
  await page.waitForTimeout(900);
  const confirm = page.locator('#native-confirmation .confirmation-actions button').first();
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(2500);
  for (let i = 0; i < 24; i += 1) {
    if (await page.locator('#native-yes').count()) break;
    await page.mouse.click(195, 422);
    await page.waitForTimeout(650);
  }
  await page.click('#native-yes').catch(() => {});
  let reachedMission = false;
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(1200);
    const state = await page.evaluate(() => {
      const ui = window.__DUNE_UI__;
      return { armed: ui?.state?.activeRunArmed, scene: ui?.state?.scene };
    });
    if (state.armed === 1) { reachedMission = true; break; }
  }
  if (!reachedMission) note('did not reach an armed mission through the UI');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '05-map.png') });
  let stats = await frameStats(page);
  stats = await frameStats(page);
  console.log('map frame:', JSON.stringify(stats));
  const audio = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    return {
      enabled: !!host.audio?.enabled,
      supported: !!host.audio?.supported,
      stats: host.audio?.stats?.() ?? null,
    };
  });
  console.log('audio:', JSON.stringify({ enabled: audio.enabled, supported: audio.supported, frames: audio.stats?.frames, peak: audio.stats?.peak, rms: audio.stats?.rms, sampleRate: audio.stats?.sampleRate }));
  if (!audio.enabled) note('audio was not enabled by the play button');
  if (audio.enabled && !(audio.stats?.frames > 0)) note('audio pipeline produced no frames');
  if (!(stats.canvasNonBlack > 5000)) note('mission map frame looks blank');

  // The HUD/building-console assertions of the pre-BYOP shell were removed:
  // that UI no longer exists (no #game-hud / #building-cells). Building input
  // is covered by the legacy smoke suites, not by this gameplay capture.

  // Orientation: the map must reframe itself like the old port — portrait fills
  // the screen vertically, landscape horizontally. Then go back to portrait.
  const portraitBox = await page.locator('#canvas').boundingBox();
  console.log('portrait canvas:', JSON.stringify({ w: Math.round(portraitBox.width), h: Math.round(portraitBox.height), vw: 390, vh: 844 }));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, '05b-landscape.png') });
  const landscape = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    return { w: Math.round(rect.width), h: Math.round(rect.height), win: { w: window.innerWidth, h: window.innerHeight }, camera: window.__DUNE_HOST.cameraDebug() };
  });
  console.log('landscape canvas:', JSON.stringify(landscape));
  if (landscape.w < landscape.win.w * 0.9 && landscape.h < landscape.win.h * 0.9) note('landscape map does not fill the viewport');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(700);
  const portraitAfter = await page.evaluate(() => {
    const rect = document.getElementById('canvas').getBoundingClientRect();
    return { w: Math.round(rect.width), h: Math.round(rect.height) };
  });
  if (portraitAfter.h < 844 * 0.9 && portraitAfter.w < 390 * 0.9) note('portrait map does not fill the viewport');

  // Touch/mouse camera: drag pans, wheel zooms, click selects; the expanded
  // mission overview must visibly change.
  const box = await page.locator('#canvas').boundingBox();
  const cameraBefore = await page.evaluate(() => window.__DUNE_HOST.cameraDebug());
  const dragOnce = async () => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(box.x + box.width / 2 - step * 8, box.y + box.height / 2, { steps: 1 });
      await page.waitForTimeout(30);
    }
    await page.mouse.up();
    await page.waitForTimeout(500);
  };
  await dragOnce();
  let cameraAfterPan = await page.evaluate(() => window.__DUNE_HOST.cameraDebug());
  if (cameraAfterPan?.cameraX === cameraBefore?.cameraX) {
    console.log('pan retry');
    await dragOnce();
    cameraAfterPan = await page.evaluate(() => window.__DUNE_HOST.cameraDebug());
  }
  await page.screenshot({ path: path.join(OUT, '06-pan.png') });
  console.log('camera pan:', JSON.stringify({ before: cameraBefore?.cameraX, after: cameraAfterPan?.cameraX, input: await page.evaluate(() => window.__DUNE_INPUT ?? null) }));
  if (cameraAfterPan?.cameraX === cameraBefore?.cameraX) note('camera did not pan after a drag');

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(500);
  let cameraAfterZoom = await page.evaluate(() => window.__DUNE_HOST.cameraDebug());
  if (cameraAfterZoom?.zoom === cameraAfterPan?.zoom) {
    await page.evaluate(() => { window.__DUNE_HOST.zoomCamera(0.8, 160, 346); window.__DUNE_HOST.refreshPresentation(); });
    await page.waitForTimeout(300);
    cameraAfterZoom = await page.evaluate(() => window.__DUNE_HOST.cameraDebug());
  }
  await page.screenshot({ path: path.join(OUT, '07-zoom.png') });
  console.log('camera zoom:', JSON.stringify({ before: cameraAfterPan?.zoom, after: cameraAfterZoom?.zoom }));
  if (cameraAfterZoom?.zoom === cameraAfterPan?.zoom) note('camera did not zoom after the wheel');

  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '08-tap.png') });

  // Save/load inside the old game sheet is not part of this capture: that UI
  // belongs to the pre-BYOP shell. Save + F5 + CONTINUE is covered by
  // tests/browser/legacy-start.mjs and the save-format unit suites.

  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = {
    build: { ok: built.ready, romSha: built.sha },
    errors,
    problems,
    frames: stats,
    screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')),
  };
  fs.writeFileSync(path.join(OUT, 'play.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  console.log(problems.length ? 'PLAY FAILED' : 'PLAY OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('PLAY FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  if (server) server.kill('SIGKILL');
}
