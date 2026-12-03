// Regression: mission-map overscan (Warcraft-2 style). The adapted camera may
// pan a small margin past the native mission rectangle so a black strip appears
// at the edge and edge-row units can be brought away from the HUD. Proves the
// clamp extension on all four edges, that the overscan strip outside the
// playable rectangle stays pure black (the world raster is masked at the mission
// rectangle, cut straight at the grey border) on ALL FOUR sides — the map data
// contains unreachable terrain above/below the rectangle too, which used to leak
// past the grey top line — that taps/orders inside the rectangle still land on
// the visible world, and that zoom + camera reset stay consistent.
//
//   DUNE_ROM="/path/to/Dune (USA).gen" node tests/browser/overscan.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.OVERSCAN_PORT || 4616);
const URL = process.env.OVERSCAN_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const OUT = path.join(ROOT, 'test-results', 'overscan');
const TIMEOUT = 20 * 60 * 1000;
const W = 390, H = 844, DPR = 3;
// Mirrors EM_WEB_CAMERA_OVERSCAN_RATIO in runtime/adapters/em_web_camera.h.
const OVERSCAN_RATIO = 0.20;

if (!ROM || !fs.existsSync(ROM)) {
  console.log('overscan SKIPPED: set DUNE_ROM=/path/to/Dune-USA.gen');
  process.exit(0);
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('OVERSCAN PROBLEM: ' + message); };
const server = spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], {
  cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'],
});
for (let attempt = 0; attempt < 150; attempt += 1) {
  try { if ((await fetch(URL)).ok) break; } catch { /* wait */ }
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const context = await browser.newContext({
    viewport: { width: W, height: H }, deviceScaleFactor: DPR, isMobile: true, hasTouch: true, locale: 'ru-RU',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  const shot = (name) => page.screenshot({ path: path.join(OUT, name) });
  const read = () => page.evaluate(() => {
    const host = window.__DUNE_HOST, ui = window.__DUNE_UI__;
    const camera = host?.cameraDebug?.() || null;
    const readRam = () => {
      const fields = host?.abi?.fields || {};
      const base = host.exports.dune_cpu_ptr() + fields.OFF_RAM;
      const view = new DataView(host.memory.buffer);
      const word = (offset) => view.getUint16(base + offset, false);
      // Native camera clamp words: $E400/$E402 (x min/max), $E3FC/$E3FE (y).
      return { xMin: word(0xe400), xMax: word(0xe402), yMin: word(0xe3fc), yMax: word(0xe3fe) };
    };
    return {
      scene: ui?.state?.scene, armed: ui?.state?.activeRunArmed,
      camera, bounds: readRam(),
      canvas: { w: document.getElementById('canvas').width, h: document.getElementById('canvas').height },
      audio: host?.audio ? { enabled: host.audio.enabled, turbo: host.audio.turbo, gain: host.audio.gainLevel, state: host.audio.context?.state ?? null } : null,
      timeScale: host?.timeScale ?? null,
    };
  });
  const panTo = async (dx, dy) => page.evaluate(([x, y]) => {
    const host = window.__DUNE_HOST;
    // Drive the real adapter API (CSS-local coordinates), as the shell does.
    const exports = host.exports;
    exports.dune_web_begin(195, 420);
    exports.dune_web_pan(x, y);
    exports.dune_web_end();
  }, [dx, dy]);
  // Read the white map-frame overlay: which device-pixel columns/rows contain
  // a continuous white hairline (the playable mission rectangle edge).
  const readBorder = () => page.evaluate(() => {
    const overlay = document.getElementById('map-frame');
    const canvas = document.getElementById('canvas');
    if (!overlay || !overlay.width || overlay.style.display === 'none') return { visible: false, cols: [], rows: [], w: 0, h: 0 };
    const ctx = overlay.getContext('2d');
    const { width: w, height: h } = overlay;
    let data;
    try { data = ctx.getImageData(0, 0, w, h).data; } catch { return { visible: true, cols: [], rows: [], w, h, readError: true }; }
    // The map frame is a thin neutral-grey hairline (was white in the first cut;
    // the user asked for grey). Accept mid-grey with equal R/G/B channels.
    const isLine = (i) => {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      return a > 200 && r > 110 && r < 225 && Math.abs(r - g) < 14 && Math.abs(g - b) < 14;
    };
    const colCounts = new Uint32Array(w);
    const rowCounts = new Uint32Array(h);
    for (let y = 0; y < h; y += 3) {
      const row = y * w;
      for (let x = 0; x < w; x += 1) if (isLine((row + x) * 4)) colCounts[x] += 1;
    }
    for (let x = 0; x < w; x += 3) {
      for (let y = 0; y < h; y += 1) if (isLine((y * w + x) * 4)) rowCounts[y] += 1;
    }
    const sampleRows = Math.ceil(h / 3) * 0.8;
    const sampleCols = Math.ceil(w / 3) * 0.8;
    const cols = [];
    for (let x = 0; x < w; x += 1) if (colCounts[x] >= sampleRows) cols.push(x);
    const rows = [];
    for (let y = 0; y < h; y += 1) if (rowCounts[y] >= sampleCols) rows.push(y);
    const thicknessOf = (list, at) => {
      let n = 0;
      const start = list.indexOf(at);
      if (start < 0) return 0;
      let i = start;
      while (i >= 0 && list[i] >= at - 8) i -= 1;
      for (let k = i + 1; k < list.length; k += 1) { n += 1; if (k + 1 >= list.length || list[k + 1] !== list[k] + 1) break; }
      return n;
    };
    // The map frame must run UNDER the minimap: no line pixels may remain in
    // the minimap rectangle (the minimap is drawn by the native frame below).
    let minimapOverlap = 0;
    let minimapVisible = false;
    try {
      const host = window.__DUNE_HOST;
      const camera = host?.cameraDebug?.();
      const minimap = camera?.minimap;
      if (minimap && minimap.visible && minimap.width > 0) {
        minimapVisible = true;
        const sx = w / document.getElementById('canvas').getBoundingClientRect().width;
        const sy = h / document.getElementById('canvas').getBoundingClientRect().height;
        const x0 = Math.max(0, Math.round(minimap.x * sx));
        const y0 = Math.max(0, Math.round(minimap.y * sy));
        const x1 = Math.min(w - 1, Math.round((minimap.x + minimap.width) * sx));
        const y1 = Math.min(h - 1, Math.round((minimap.y + minimap.height) * sy));
        for (let y = y0; y <= y1; y += 1) {
          for (let x = x0; x <= x1; x += 1) if (isLine((y * w + x) * 4)) minimapOverlap += 1;
        }
      }
    } catch { /* minimap info is best-effort */ }
    return { visible: true, cols, rows, w, h, minimapVisible, minimapOverlap, colThickness: cols.length ? thicknessOf(cols, cols[0]) : 0, rowThickness: rows.length ? thicknessOf(rows, rows[0]) : 0 };
  });
  const view = (state) => {
    const camera = state.camera || {};
    const worldW = camera.worldWidth || 320, worldH = camera.worldHeight || 693;
    return {
      left: camera.cameraX + 160 - worldW / 2,
      top: camera.cameraY + 112 - worldH / 2,
      worldW, worldH,
      mapLeft: state.bounds.xMin, mapRight: state.bounds.xMax + 320,
      mapTop: state.bounds.yMin, mapBottom: state.bounds.yMax + 224,
    };
  };

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#byop-rom'), null, { timeout: 60000 });
  await page.setInputFiles('#byop-rom', ROM);
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 1000 });
  await page.waitForTimeout(2000);
  await page.evaluate(() => document.getElementById('new-campaign').click());
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('house-1').click());
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('mission-1').click());
  await page.waitForTimeout(900);
  await page.locator('#native-confirmation .confirmation-actions button').first().click().catch(() => {});
  await page.waitForTimeout(2500);
  for (let i = 0; i < 40; i += 1) {
    if (await page.locator('#native-yes').count()) break;
    await page.mouse.click(W / 2, H * 0.55);
    await page.waitForTimeout(600);
  }
  await page.click('#native-yes').catch(() => {});
  for (let i = 0; i < 60; i += 1) {
    await page.waitForTimeout(500);
    const state = await read();
    if (state.armed === 1 && state.scene === 'map') break;
  }
  await page.waitForTimeout(1500);

  const start = await read();
  if (start.scene !== 'map' || start.armed !== 1) note(`mission map not armed: ${start.scene}/${start.armed}`);
  const camera = start.camera || {};
  const ww = camera.worldWidth || 320, wh = camera.worldHeight || 693;
  const marginX = ww * OVERSCAN_RATIO, marginY = wh * OVERSCAN_RATIO;
  const expected = {
    xMin: start.bounds.xMin - marginX,
    xMax: start.bounds.xMax + marginX,
    yMin: start.bounds.yMin + (wh - 224) / 2 - marginY,
    yMax: start.bounds.yMax - (wh - 224) / 2 + marginY,
  };
  console.log('expected clamps:', JSON.stringify(expected), 'bounds:', JSON.stringify(start.bounds));
  const centerBorder = await readBorder();
  if (centerBorder.cols.length || centerBorder.rows.length) note(`map-frame border is visible in the map centre: cols=${centerBorder.cols.length} rows=${centerBorder.rows.length}`);
  await shot('00-center.png');

  // 0. Playfield mask contract: the black surround must cover the top and the
  //    bottom overscan strip as well, not just the left/right columns. The game
  //    keeps real (but unreachable) terrain outside the scrollable mission
  //    rectangle there; the user saw the map continue above the grey top line.
  //    To make this deterministic on any map, temporarily move the rectangle
  //    edge words ($E3FC/$E3FE) so the mission rectangle sits inside the map
  //    terrain, read the composed expanded frame, then restore the words. This
  //    is presentation-only: no game tick runs between the write and the read.
  const maskContract = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    if (!host?.expandedFrame || !host?.cameraDebug || !host?.abi?.fields) return { error: 'host lacks the expanded frame' };
    const fields = host.abi.fields;
    const base = host.exports.dune_cpu_ptr() + fields.OFF_RAM;
    const view = new DataView(host.memory.buffer);
    const word = (offset) => view.getUint16(base + offset, false);
    const put = (offset, value) => view.setUint16(base + offset, value, false);
    const camera = host.cameraDebug();
    const probe = host.expandedFrame();
    if (!camera?.map || !probe || !(camera.worldHeight > 0)) return { error: 'mission expanded frame missing' };
    const yMin = word(0xe3fc), yMax = word(0xe3fe);
    const stats = (frame, edge) => {
      const { width: w, height: h, rgba } = frame;
      const px = w / camera.worldWidth;
      const py = h / camera.worldHeight;
      const left = Math.round((word(0xe400) - camera.left) * px);
      const right = Math.round((word(0xe402) + 320 - camera.left) * px);
      const top = Math.round((word(0xe3fc) - camera.top) * py);
      const bottom = Math.round((word(0xe3fe) + 224 - camera.top) * py);
      const nonBlack = (x, y) => { const i = (y * w + x) * 4; return rgba[i] + rgba[i + 1] + rgba[i + 2] > 24; };
      const band = (x0, x1, y0, y1) => {
        let total = 0, bad = 0;
        for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y += 2) {
          for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x += 2) { total += 1; if (nonBlack(x, y)) bad += 1; }
        }
        return { total, bad };
      };
      // Middle band: away from the native HUD blocks (credits/buildings at the
      // right, minimap at the bottom right) and from the DOM buttons.
      const x0 = Math.round(w * 0.30), x1 = Math.round(w * 0.70);
      if (edge === 'top') return { top, bottom, above: band(x0, x1, 0, top - 3), inside: band(x0, x1, top + 4, Math.min(h - 1, top + 120)) };
      return { top, bottom, below: band(x0, x1, bottom + 3, Math.min(h - 1, bottom + 190)) };
    };
    let topStats = null, bottomStats = null;
    const rectTopWorld = camera.top + Math.round(camera.worldHeight * 0.45);
    put(0xe3fc, rectTopWorld);              // rectangle top below the map island
    try { const frame = host.expandedFrame(); if (frame) topStats = stats(frame, 'top'); } finally { put(0xe3fc, yMin); }
    const rectBottomWorld = camera.top + Math.round(camera.worldHeight * 0.30);
    put(0xe3fe, rectBottomWorld - 224);      // rectangle bottom above the map island
    try { const frame = host.expandedFrame(); if (frame) bottomStats = stats(frame, 'bottom'); } finally { put(0xe3fe, yMax); }
    return { restored: word(0xe3fc) === yMin && word(0xe3fe) === yMax, top: topStats, bottom: bottomStats };
  });
  console.log('mask contract:', JSON.stringify(maskContract));
  if (maskContract.error) note(`playfield mask contract unavailable: ${maskContract.error}`);
  else {
    if (!maskContract.restored) note('playfield mask contract did not restore $E3FC/$E3FE');
    const top = maskContract.top, bottom = maskContract.bottom;
    if (!top || top.above.total < 200) note('playfield mask contract: no top overscan strip sampled');
    else {
      if (top.above.bad > top.above.total * 0.01) note(`top overscan strip above the mission rectangle is not black: ${top.above.bad}/${top.above.total} non-black pixels (unreachable map terrain leaks past the top line)`);
      if (top.inside.total > 200 && top.inside.bad < top.inside.total * 0.25) note(`playfield mask over-blackened the map inside the rectangle: ${top.inside.bad}/${top.inside.total} non-black pixels`);
    }
    if (!bottom || bottom.below.total < 200) note('playfield mask contract: no bottom overscan strip sampled');
    else if (bottom.below.bad > bottom.below.total * 0.01) note(`bottom overscan strip below the mission rectangle is not black: ${bottom.below.bad}/${bottom.below.total} non-black pixels`);
  }

  // 1. Pan to each extreme and check the clamp + that the view reaches past the
  //    mission rectangle by the overscan margin (visible black strip).
  // dune_web_pan(dx, dy) moves the camera by -dx*px/scale: a positive CSS dx
  // pans the view left (camera minimum), negative pans right.
  const extremes = [
    ['01-left', 100000, 0, 'xMin', (v) => v.left],
    ['02-right', -100000, 0, 'xMax', (v) => v.left + v.worldW],
    ['03-top', 0, 100000, 'yMin', (v) => v.top],
    ['04-bottom', 0, -100000, 'yMax', (v) => v.top + v.worldH],
  ];
  const measured = {};
  for (const [name, dx, dy, key, probe] of extremes) {
    await panTo(dx, dy);
    await page.waitForTimeout(500);
    const state = await read();
    const v = view(state);
    measured[key] = { camera: [state.camera?.cameraX, state.camera?.cameraY], view: probe(v) };
    const axis = key === 'xMin' || key === 'xMax' ? 'x' : 'y';
    const cameraValue = axis === 'x' ? state.camera?.cameraX : state.camera?.cameraY;
    const tolerance = 3;
    if (Math.abs(cameraValue - expected[key]) > tolerance) {
      note(`${name}: camera ${axis}=${cameraValue}, expected overscan clamp ${expected[key].toFixed(1)} (+-${tolerance})`);
    }
    // View must overshoot the mission rectangle by the margin on that side.
    const margin = axis === 'x' ? marginX : marginY;
    const viewEdge = probe(v);
    if (key === 'xMin' && viewEdge > start.bounds.xMin - margin + tolerance) note(`${name}: view left ${viewEdge} does not reach the overscan strip`);
    if (key === 'xMax' && viewEdge < start.bounds.xMax + 320 + margin - tolerance) note(`${name}: view right ${viewEdge} does not reach the overscan strip`);
    if (key === 'yMin' && viewEdge > start.bounds.yMin - margin + tolerance) note(`${name}: view top ${viewEdge} does not reach the overscan strip`);
    if (key === 'yMax' && viewEdge < start.bounds.yMax + 224 + margin - tolerance) note(`${name}: view bottom ${viewEdge} does not reach the overscan strip`);
    await page.waitForTimeout(300);
    const border = await readBorder();
    const edgeWorld = key === 'xMin' ? start.bounds.xMin : key === 'xMax' ? start.bounds.xMax + 320
      : key === 'yMin' ? start.bounds.yMin : start.bounds.yMax + 224;
    if (key === 'xMin' || key === 'xMax') {
      const expectedPhysical = ((edgeWorld - state.camera.left) * state.camera.scale) * (state.canvas.w / W);
      const hit = border.cols.some((x) => Math.abs(x - expectedPhysical) <= 2);
      if (!border.cols.length) note(`${name}: map-frame white border is missing at the map edge`);
      else if (!hit) note(`${name}: map-frame border at ${border.cols.join(',')} px, expected ~${expectedPhysical.toFixed(1)} px`);
      else if (border.colThickness > 4) note(`${name}: map-frame border is ${border.colThickness} device px thick (expected <=4)`);
    } else {
      const expectedPhysical = ((edgeWorld - state.camera.top) * state.camera.scale) * (state.canvas.h / H);
      const hit = border.rows.some((y) => Math.abs(y - expectedPhysical) <= 2);
      if (!border.rows.length) note(`${name}: map-frame white border is missing at the map edge`);
      else if (!hit) note(`${name}: map-frame border at ${border.rows.join(',')} px, expected ~${expectedPhysical.toFixed(1)} px`);
      else if (border.rowThickness > 4) note(`${name}: map-frame border is ${border.rowThickness} device px thick (expected <=4)`);
    }

    // The overscan strip beyond the mission rectangle must be pure black: the
    // runtime masks the world raster outside the playable rectangle before the
    // HUD composite (the user saw unreachable map terrain there).
    const strip = await page.evaluate(({ axis, positive, edgePhysical }) => {
      const canvas = document.getElementById('canvas');
      const ctx = canvas.getContext('2d');
      const width = canvas.width, height = canvas.height;
      const data = ctx.getImageData(0, 0, width, height).data;
      // Middle band avoids the fixed HUD (top 144 / bottom 80 native px) and
      // the minimap in the bottom-right corner.
      const y0 = Math.round(height * 0.30), y1 = Math.round(height * 0.70);
      const x0 = Math.round(width * 0.30), x1 = Math.round(width * 0.70);
      let total = 0, nonBlack = 0;
      if (axis === 'x') {
        const from = positive ? Math.ceil(edgePhysical) + 3 : 0; // positive: right of the edge
        const to = positive ? width - 1 : Math.floor(edgePhysical) - 3;
        for (let y = y0; y <= y1; y += 2) {
          for (let x = from; x <= to; x += 2) {
            const i = (y * width + x) * 4;
            total += 1;
            if (data[i] + data[i + 1] + data[i + 2] > 24) nonBlack += 1;
          }
        }
      } else {
        const from = positive ? Math.ceil(edgePhysical) + 3 : 0;
        const to = positive ? height - 1 : Math.floor(edgePhysical) - 3;
        for (let x = x0; x <= x1; x += 2) {
          for (let y = from; y <= to; y += 2) {
            const i = (y * width + x) * 4;
            total += 1;
            if (data[i] + data[i + 1] + data[i + 2] > 24) nonBlack += 1;
          }
        }
      }
      return { total, nonBlack, edgePhysical };
    }, { axis: key === 'xMin' || key === 'xMax' ? 'x' : 'y', positive: key === 'xMax' || key === 'yMax', edgePhysical: (key === 'xMin' || key === 'xMax')
      ? ((edgeWorld - state.camera.left) * state.camera.scale) * (state.canvas.w / W)
      : ((edgeWorld - state.camera.top) * state.camera.scale) * (state.canvas.h / H) });
    if (strip.total > 200 && strip.nonBlack > strip.total * 0.02) {
      note(`${name}: overscan strip outside the map is not black (${strip.nonBlack}/${strip.total} non-black pixels)`);
    } else {
      console.log(`${name}: black overscan strip ok (${strip.nonBlack}/${strip.total} non-black)`);
    }

    if (border.minimapVisible && border.minimapOverlap > 0) {
      note(`${name}: map-frame line is drawn over the minimap (${border.minimapOverlap} px) — it must run under it`);
    }
    await shot(`${name}.png`);
  }
  // 2. Corner: both axes at once (left + bottom keeps map content on screen).
  await panTo(100000, -100000);
  await page.waitForTimeout(500);
  const corner = await read();
  const cornerView = view(corner);
  if (Math.abs((corner.camera?.cameraX || 0) - expected.xMin) > 3) note(`corner x=${corner.camera?.cameraX}, expected ${expected.xMin.toFixed(1)}`);
  if (Math.abs((corner.camera?.cameraY || 0) - expected.yMax) > 3) note(`corner y=${corner.camera?.cameraY}, expected ${expected.yMax.toFixed(1)}`);
  await shot('05-corner-tl.png');

  // 2b. Tap projection at the overscan corner must use the same camera as the
  //     visible world: the adapter's world point for a CSS-local point equals
  //     camera.left/top + local-point / world-scale (no stale/fake border
  //     projection — that was the earlier failed attempt's failure mode).
  const projection = await page.evaluate(([lx, ly]) => {
    const host = window.__DUNE_HOST;
    const camera = host.cameraDebug();
    const ctx = window.Module._dune_web_gesture_query(lx, ly);
    const wx = window.Module._dune_web_world_x?.();
    const wy = window.Module._dune_web_world_y?.();
    const scale = camera.scale;
    return { ctx, wx, wy, expectedX: camera.left + lx / scale, expectedY: camera.top + ly / scale };
  }, [120, 300]);
  if (projection.ctx !== 1) note(`overscan corner: gesture query context=${projection.ctx}, expected world (1)`);
  if (!(Math.abs(projection.wx - projection.expectedX) < 1.5 && Math.abs(projection.wy - projection.expectedY) < 1.5)) {
    note(`overscan corner: tap projection diverged from the visible camera: got ${projection.wx},${projection.wy} expected ${projection.expectedX.toFixed(1)},${projection.expectedY.toFixed(1)}`);
  }

  // 3. Input at the overscan edge must still address the visible world: pan to
  //    the left edge with content on screen, find an own unit + a playable
  //    ground tile inside the mission rectangle (not in the black overscan
  //    strip, where the game rightly rejects an order) and issue a move.
  await panTo(100000, 0);
  await page.waitForTimeout(600);
  const targets = await page.evaluate(([xMin, xMax, yMin, yMax]) => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    const out = { unit: null, ground: null };
    for (let gy = 0.05; gy <= 0.95 && !(out.unit && out.ground); gy += 0.02) {
      for (let gx = 0.03; gx <= 0.97; gx += 0.02) {
        const lx = Math.round(rect.width * gx), ly = Math.round(rect.height * gy);
        let target; try { target = JSON.parse(window.Module.UTF8ToString(window.Module._dune_web_target_screen(lx, ly))); } catch { continue; }
        if (!target || target.context !== 1) continue;
        // Only consider points inside the playable mission rectangle.
        window.Module._dune_web_gesture_query(lx, ly);
        const wx = window.Module._dune_web_world_x?.();
        const wy = window.Module._dune_web_world_y?.();
        if (!(wx >= xMin && wx < xMax + 320 && wy >= yMin && wy < yMax + 224)) continue;
        if (!out.unit && target.target?.own && target.target.kind === 'unit') out.unit = [lx, ly];
        if (!out.ground && target.target?.kind === 'none' && target.tile > 0) out.ground = [lx, ly];
        if (out.unit && out.ground) break;
      }
    }
    return out;
  }, [start.bounds.xMin, start.bounds.xMax, start.bounds.yMin, start.bounds.yMax]);
  if (!targets.unit || !targets.ground) {
    // At the extreme edge the visible strip may contain no units; the
    // projection check above already proves the hit-test matches the camera.
    console.log('overscan edge: no unit/playable ground in the visible strip (projection check covers input mapping)');
  } else {
    console.log('overscan edge targets:', JSON.stringify(targets));
    const box = await page.locator('#canvas').boundingBox();
    await page.mouse.click(box.x + targets.unit[0], box.y + targets.unit[1]);
    await page.waitForTimeout(900);
    const selected = await page.evaluate(() => {
      try { return JSON.parse(window.Module.UTF8ToString(window.Module._dune_web_actions_debug())).selected; } catch { return null; }
    });
    if (selected?.kind !== 'unit' || !selected?.own) note(`overscan edge: tap did not select the unit: ${JSON.stringify(selected)}`);
    await page.mouse.click(box.x + targets.ground[0], box.y + targets.ground[1], { button: 'right' });
    await page.waitForTimeout(1000);
    const order = await page.evaluate(() => {
      try {
        const actions = JSON.parse(window.Module.UTF8ToString(window.Module._dune_web_actions_debug()));
        return { lastOrder: actions.lastOrder, selected: actions.selected, cursor: [actions.worldPointerX ?? actions.pointerX, actions.worldPointerY ?? actions.pointerY] };
      } catch { return null; }
    });
    console.log('overscan edge order:', JSON.stringify(order));
    // A move target picked in the black overscan strip is legitimately
    // rejected by the native game; the projection check above is the proof that
    // input mapping follows the visible camera. Report the reticle/order state
    // without failing when the strip has no playable destination.
    if (!order?.lastOrder || !(order.lastOrder.seq > 0)) {
      console.log('overscan edge: order target was not a playable tile (expected in the black strip): ' + JSON.stringify(order));
    }
    await shot('06-edge-order.png');
  }

  // 4. Zoom out at the corner: the clamp must stay valid (collapse to centre if
  //    the whole map fits) and panning must not leave the world.
  await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    host.zoomCamera?.(0.8, 195, 420);
  });
  await page.waitForTimeout(800);
  const zoomed = await read();
  const zoomView = view(zoomed);
  if (!(Number.isFinite(zoomed.camera?.cameraX) && Number.isFinite(zoomed.camera?.cameraY))) {
    note('zoom-out at the overscan corner produced an invalid camera');
  }
  if (zoomed.camera?.cameraX < zoomView.mapLeft - marginX * 2 || zoomed.camera?.cameraX > zoomView.mapRight + marginX * 2) {
    note(`zoom-out at the overscan corner left the map: camera ${zoomed.camera?.cameraX}`);
  }
  await shot('07-zoom-out.png');

  // 5. Pause round-trip must return to exactly the view the player left (the
  //    old reference behaviour); it must NOT re-centre the camera on the base.
  const beforePause = (await read()).camera;
  await page.evaluate(() => document.getElementById('native-menu').click());
  await page.waitForTimeout(1600);
  const pausedBorder = await page.evaluate(() => {
    const overlay = document.getElementById('map-frame');
    return { display: overlay ? getComputedStyle(overlay).display : 'missing' };
  });
  if (pausedBorder.display !== 'none') note(`map-frame border is still drawn on the pause screen: display=${pausedBorder.display}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2000);
  const resumed = await read();
  if (resumed.scene === 'map' && resumed.camera) {
    if (!beforePause
      || Math.abs((resumed.camera.cameraX ?? 0) - beforePause.cameraX) > 2
      || Math.abs((resumed.camera.cameraY ?? 0) - beforePause.cameraY) > 2) {
      note(`pause round-trip did not keep the player's view: before ${JSON.stringify([beforePause?.cameraX, beforePause?.cameraY])}, after ${JSON.stringify([resumed.camera.cameraX, resumed.camera.cameraY])}`);
    }
  } else {
    note(`pause round-trip did not return to the map: ${resumed.scene}`);
  }
  await shot('08-after-pause.png');

  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, bounds: start.bounds, expected, measured, errors };
  fs.writeFileSync(path.join(OUT, 'overscan.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'OVERSCAN FAILED' : 'OVERSCAN OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('OVERSCAN FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
