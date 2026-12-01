// BYOP onboarding regression: the install offer screen and the "find the ROM"
// screen, RU/EN switching, the About overlay, and loading the ROM from a .zip
// archive (the dump can arrive packed). Uses the prebuilt core seeded into OPFS
// so the zip path does not pay the Pyodide build in this test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.ONBOARD_PORT || 4619);
const URL = process.env.ONBOARD_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const GAME = path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const OUT = path.join(ROOT, 'test-results', 'onboarding');
const TIMEOUT = 20 * 60 * 1000;
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';

if (!ROM || !fs.existsSync(ROM)) { console.log('onboarding SKIPPED: set DUNE_ROM'); process.exit(0); }
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('ONBOARDING PROBLEM: ' + message); };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') });

const CRC_TABLE = (() => { const table = new Uint32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } return table; })();
function crc32(bytes) { let c = 0xffffffff; for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** Store-only zip with the Dune ROM (1 MiB) for the upload path. */
function makeRomZip(romPath) {
  const raw = fs.readFileSync(romPath);
  const name = Buffer.from('Dune - The Battle for Arrakis (USA).gen', 'utf8');
  const crc = crc32(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(raw.length, 18);
  local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8); central.writeUInt16LE(0, 10); central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(raw.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(local.length + name.length + raw.length, 16);
  const file = path.join(os.tmpdir(), 'dune-rom-upload.zip');
  fs.writeFileSync(file, Buffer.concat([local, name, raw, central, name, eocd]));
  return file;
}

const server = spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
for (let attempt = 0; attempt < 150; attempt += 1) { try { if ((await fetch(URL)).ok) break; } catch { /* wait */ } await new Promise((resolve) => setTimeout(resolve, 100)); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  const readUi = () => page.evaluate(() => {
    const panel = document.getElementById('byop-launch');
    const visible = (element) => !!element && !element.hidden && element.getBoundingClientRect().width > 0;
    const buttons = [...document.querySelectorAll('#byop-launch button, #byop-launch label')].filter(visible)
      .map((element) => ({ id: element.id || null, text: (element.textContent || '').trim(), rect: (() => { const r = element.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() }));
    return {
      screen: panel?.dataset.screen || null, language: document.documentElement.lang,
      heading: panel?.querySelector('.byop-screen:not([hidden]) h2')?.textContent?.trim() || null,
      buttons, cover: (() => { const image = panel?.querySelector('.byop-cover'); return image ? { complete: image.complete, width: image.naturalWidth } : null; })(),
      queries: [...panel.querySelectorAll('.byop-query code')].map((element) => element.textContent),
      aboutOpen: !document.getElementById('byop-about')?.hidden,
      viewport: { w: innerWidth, h: innerHeight },
    };
  });
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#byop-rom', { state: 'attached', timeout: 60000 });
  // Seed the prebuilt core so the zip upload only validates the ROM and boots.
  const gameB64 = fs.readFileSync(GAME).toString('base64');
  await page.evaluate(async ({ sha, gameB64 }) => {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle('dune-web', { create: true })).getDirectoryHandle(`rom-${sha}`, { create: true });
    const handle = await dir.getFileHandle('game.wasm', { create: true });
    const writable = await handle.createWritable();
    await writable.write(Uint8Array.from(atob(gameB64), (c) => c.charCodeAt(0)));
    await writable.close();
  }, { sha: ROM_SHA, gameB64 });
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_STATUS__ != null, null, { timeout: 30000 });
  await page.waitForTimeout(1200);

  // 1. Install screen (fresh browser, no saved ROM).
  let ui = await readUi();
  console.log('install screen:', JSON.stringify(ui));
  if (ui.screen !== 'install') note(`first load shows screen=${ui.screen}, expected install`);
  if (!ui.cover?.complete || ui.cover.width < 1) note('cover art did not load on the install screen');
  if (!/установ/i.test(ui.heading || '')) note(`install heading is ${JSON.stringify(ui.heading)}`);
  const play = ui.buttons.find((button) => /браузер|browser/i.test(button.text));
  const about = ui.buttons.find((button) => /проект|about/i.test(button.text));
  if (!play) note('install screen has no PLAY IN BROWSER button');
  if (!about) note('install screen has no ABOUT button');
  for (const button of ui.buttons) {
    if (button.rect.x < -1 || button.rect.y < -1 || button.rect.x + button.rect.w > ui.viewport.w + 1 || button.rect.y + button.rect.h > ui.viewport.h + 1) {
      note(`install screen control outside the viewport: ${JSON.stringify(button)}`);
    }
  }
  // The app icon on the install screen is the reference square PWA icon. The
  // served icon files must keep the exact bytes of the old port's icons.
  const appIcon = await page.evaluate(() => {
    const image = document.getElementById('byop-appicon');
    return image ? { complete: image.complete, width: image.naturalWidth, src: image.getAttribute('src') } : null;
  });
  if (!appIcon?.complete || appIcon.width !== 192) note(`install screen app icon did not load: ${JSON.stringify(appIcon)}`);
  const REFERENCE_ICONS = {
    'icons/dune-180.png': 'ffa5649c56e0201a9c2c787e43d2f7a617f6b82aa6ff353edf0592526a3045ca',
    'icons/dune-192.png': 'd52cb717871be4d1644f1cadfdcd54ac7deefa5a65de95c0dd9c102e435298d9',
    'icons/dune-512.png': '8e6b63c220aa5b0066ad7023f7de688f69d249559f779bec3a76b25f540c7e99',
  };
  const { createHash } = await import('node:crypto');
  for (const [relative, expected] of Object.entries(REFERENCE_ICONS)) {
    try {
      const response = await fetch(new globalThis.URL(relative, URL));
      if (!response.ok) { note(`${relative} is not served (${response.status})`); continue; }
      const digest = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
      if (digest !== expected) note(`${relative} differs from the reference app icon (${digest})`);
    } catch (error) { note(`${relative} could not be fetched: ${error.message}`); }
  }
  await shot(page, '01-install-ru');

  // 2. About overlay opens and closes.
  await page.evaluate(() => document.getElementById('byop-install-about').click());
  await page.waitForTimeout(300);
  ui = await readUi();
  if (!ui.aboutOpen) note('ABOUT overlay did not open');
  await shot(page, '02-about');
  await page.evaluate(() => document.getElementById('byop-about-close').click());
  await page.waitForTimeout(250);
  if ((await readUi()).aboutOpen) note('ABOUT overlay did not close');

  // 3. Language switch RU -> EN and back.
  await page.evaluate(() => document.getElementById('byop-lang').click());
  await page.waitForTimeout(250);
  ui = await readUi();
  if (!/install dune/i.test(ui.heading || '')) note(`EN install heading is ${JSON.stringify(ui.heading)}`);
  await shot(page, '03-install-en');
  await page.evaluate(() => document.getElementById('byop-lang').click());
  await page.waitForTimeout(250);

  // 4. Continue to the ROM screen: cover + upload + two search queries + about.
  await page.evaluate(() => document.getElementById('byop-install-play').click());
  await page.waitForTimeout(400);
  ui = await readUi();
  console.log('rom screen:', JSON.stringify(ui));
  if (ui.screen !== 'rom') note(`play button shows screen=${ui.screen}, expected rom`);
  if (!ui.buttons.some((button) => /хотите|загрузить|load rom/i.test(button.text))) note('ROM screen has no LOAD ROM button');
  if (!ui.queries.includes('Dune - The Battle for Arrakis (USA).gen')) note('ROM screen misses the .gen search query');
  if (!ui.queries.includes('dune The Battle for Arrakis rom')) note('ROM screen misses the "dune The Battle for Arrakis rom" query');
  if (!ui.buttons.some((button) => /проект|about/i.test(button.text))) note('ROM screen has no ABOUT button');
  const accept = await page.evaluate(() => document.getElementById('byop-rom')?.getAttribute('accept') || '');
  if (!/\.zip/.test(accept)) note(`ROM file input does not accept .zip: ${accept}`);
  for (const button of ui.buttons) {
    if (button.rect.x < -1 || button.rect.y < -1 || button.rect.x + button.rect.w > ui.viewport.w + 1 || button.rect.y + button.rect.h > ui.viewport.h + 1) {
      // The ROM screen scrolls; the primary upload button must be visible
      // without scrolling, other actions may live below the fold.
      if (/загрузить|load rom/i.test(button.text)) note(`LOAD ROM button outside the viewport: ${JSON.stringify(button)}`);
    }
  }
  await shot(page, '04-rom-ru');

  // 5. Upload the ROM inside a .zip archive and boot the game.
  await page.setInputFiles('#byop-rom', makeRomZip(ROM));
  await page.waitForFunction(() => window.__BYOP_READY__ === true || window.__BYOP_ERROR__, null, { timeout: TIMEOUT, polling: 500 });
  const result = await page.evaluate(() => ({ error: window.__BYOP_ERROR__ || null, status: window.__BYOP_STATUS__ }));
  if (result.error) note(`zip upload failed: ${result.error}`);
  await page.waitForTimeout(2500);
  const home = await page.evaluate(() => ({
    ready: window.__BYOP_READY__ === true,
    panelHidden: !!document.getElementById('byop-launch')?.hidden,
    homeButton: !!document.getElementById('new-campaign'),
  }));
  console.log('after zip boot:', JSON.stringify(home));
  if (!home.ready || !home.panelHidden) note('game did not become ready from the zip upload');
  if (!home.homeButton) note('home screen did not appear after the zip upload');
  await shot(page, '05-home-after-zip');

  // 6. Returning player: a reload with the saved ROM must skip the onboarding
  // screens and boot straight into the game again.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 500 });
  await page.waitForTimeout(1500);
  const returning = await page.evaluate(() => ({
    ready: window.__BYOP_READY__ === true,
    panelHidden: !!document.getElementById('byop-launch')?.hidden,
    homeButton: !!document.getElementById('new-campaign'),
    screen: document.getElementById('byop-launch')?.dataset.screen || null,
  }));
  console.log('returning player:', JSON.stringify(returning));
  if (!returning.ready || !returning.panelHidden) note('reload with a saved ROM did not skip the onboarding screens');
  if (!returning.homeButton) note('reload with a saved ROM did not reach the home screen');
  await shot(page, '06-returning-player');
  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);

  const report = { ok: problems.length === 0, problems, errors, flows: { install: true, about: true, language: true, rom: true, zipBoot: !result.error, returning: !!returning.panelHidden } };
  fs.writeFileSync(path.join(OUT, 'onboarding.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'ONBOARDING FAILED' : 'ONBOARDING OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('ONBOARDING FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
