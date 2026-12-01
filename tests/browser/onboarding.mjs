// BYOP onboarding regression: install gates the game (no "play in browser"),
// tetris-style numbered install steps, the ROM card, the separate file/ROM help
// screens, the About screen (buttons must have text), RU/EN switch, the
// reference app icon hashes, and loading the ROM from a .zip archive.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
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
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

if (!ROM || !fs.existsSync(ROM)) { console.log('onboarding SKIPPED: set DUNE_ROM'); process.exit(0); }
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('ONBOARDING PROBLEM: ' + message); };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') });

const CRC_TABLE = (() => { const table = new Uint32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } return table; })();
function crc32(bytes) { let c = 0xffffffff; for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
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
const REFERENCE_ICONS = {
  'icons/dune-180.png': 'ffa5649c56e0201a9c2c787e43d2f7a617f6b82aa6ff353edf0592526a3045ca',
  'icons/dune-192.png': 'd52cb717871be4d1644f1cadfdcd54ac7deefa5a65de95c0dd9c102e435298d9',
  'icons/dune-512.png': '8e6b63c220aa5b0066ad7023f7de688f69d249559f779bec3a76b25f540c7e99',
};

const server = spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
for (let attempt = 0; attempt < 150; attempt += 1) { try { if ((await fetch(URL)).ok) break; } catch { /* wait */ } await new Promise((resolve) => setTimeout(resolve, 100)); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });

function newPage({ ua, installed = false }) {
  const context = browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU', userAgent: ua,
  }).then((ctx) => ctx);
  return context.then(async (ctx) => {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    const page = await ctx.newPage();
    await page.addInitScript(({ installed }) => {
      // Real-player behaviour: the automation flag must not bypass the install
      // gate in this test. Standalone marks the app as already installed.
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      if (installed) Object.defineProperty(navigator, 'standalone', { get: () => true });
    }, { installed });
    return { context: ctx, page };
  });
}

async function readUi(page) {
  return page.evaluate(() => {
    const panel = document.getElementById('byop-launch');
    const screen = panel?.dataset.screen || null;
    const section = panel?.querySelector('.byop-screen:not([hidden])');
    const visible = (element) => !!element && !element.hidden && element.getBoundingClientRect().width > 0;
    const buttons = [...document.querySelectorAll('#byop-launch button, #byop-launch label')].filter(visible)
      .map((element) => ({ id: element.id || null, text: (element.textContent || '').trim(), rect: (() => { const r = element.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() }));
    const kicker = panel?.querySelector('.byop-kicker');
    return {
      screen, language: document.documentElement.lang,
      kicker: kicker && !kicker.hidden ? kicker.textContent.trim() : null,
      heading: section?.querySelector('h2')?.textContent?.trim() || null,
      steps: [...(section?.querySelectorAll('.byop-steps li') || [])].map((li) => li.textContent.trim()),
      badges: [...(section?.querySelectorAll('.byop-badge') || [])].map((b) => b.textContent.trim()),
      queries: [...(panel?.querySelectorAll('.byop-query-toggle') || [])].map((button) => button.dataset.query || button.textContent.trim()),
      aboutButtons: [...document.querySelectorAll('#byop-screen-about [data-copy]')].map((e) => e.textContent.trim()),
      appIcon: (() => { const image = document.getElementById('byop-appicon'); return image ? { complete: image.complete, width: image.naturalWidth } : null; })(),
      buttons, viewport: { w: innerWidth, h: innerHeight },
    };
  });
}
const inside = (rect, viewport) => rect.x >= -1 && rect.y >= -1 && rect.x + rect.w <= viewport.w + 1 && rect.y + rect.h <= viewport.h + 1;

try {
  // 1. iPhone Safari, not installed: install gate with numbered steps, About, RU/EN.
  {
    const { context, page } = await newPage({ ua: IPHONE_UA });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#byop-rom', { state: 'attached', timeout: 60000 });
    await page.waitForTimeout(800);
    let ui = await readUi(page);
    console.log('install:', JSON.stringify({ screen: ui.screen, heading: ui.heading, steps: ui.steps }));
    if (ui.screen !== 'install') note(`iPhone browser shows screen=${ui.screen}, expected install`);
    if (!/установить dune/i.test(ui.heading || '')) note(`install heading is ${JSON.stringify(ui.heading)}`);
    if (!/DUNE — THE BATTLE FOR ARRAKIS/i.test(ui.kicker || '')) note(`install screen does not show the full game name: ${JSON.stringify(ui.kicker)}`);
    if (ui.steps.length !== 4) note(`install steps count is ${ui.steps.length}, expected 4`);
    if (!ui.steps[0]?.includes('Safari') || !ui.steps[1]?.includes('Поделиться') || !ui.steps[2]?.toLowerCase().includes('экран домой')) note(`install steps text is wrong: ${JSON.stringify(ui.steps)}`);
    if (!ui.appIcon?.complete || ui.appIcon.width !== 192) note(`app icon did not load on install screen: ${JSON.stringify(ui.appIcon)}`);
    if (ui.buttons.some((button) => /браузер|browser/i.test(button.text))) note('install screen still offers PLAY IN BROWSER (install-only entry requested)');
    for (const button of ui.buttons) if (!inside(button.rect, ui.viewport)) note(`install control outside viewport: ${JSON.stringify(button)}`);
    for (const [relative, expected] of Object.entries(REFERENCE_ICONS)) {
      const response = await fetch(new globalThis.URL(relative, URL));
      if (!response.ok) { note(`${relative} is not served (${response.status})`); continue; }
      const digest = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
      if (digest !== expected) note(`${relative} differs from the reference app icon (${digest})`);
    }
    await shot(page, '01-install-ru');

    // Language switch keeps working on the install gate.
    await page.evaluate(() => document.querySelector('#byop-lang [data-lang="en"]').click());
    await page.waitForTimeout(250);
    ui = await readUi(page);
    if (!/install dune/i.test(ui.heading || '')) note(`EN install heading is ${JSON.stringify(ui.heading)}`);
    if (!ui.steps[0]?.includes('Safari') || !/share/i.test(ui.steps[1] || '')) note(`EN install steps are wrong: ${JSON.stringify(ui.steps)}`);
    await shot(page, '02-install-en');
    await page.evaluate(() => document.querySelector('#byop-lang [data-lang="ru"]').click());
    await page.waitForTimeout(250);

    // About screen: all its buttons must carry text.
    await page.evaluate(() => document.getElementById('byop-install-about').click());
    await page.waitForTimeout(300);
    ui = await readUi(page);
    if (ui.screen !== 'about') note(`About is screen=${ui.screen}, expected about`);
    if (ui.aboutButtons.some((text) => !text)) note(`About screen has buttons without text: ${JSON.stringify(ui.aboutButtons)}`);
    if (!ui.aboutButtons.some((text) => /github/i.test(text))) note('About screen has no GitHub button text');
    await shot(page, '03-about');
    await page.evaluate(() => document.getElementById('byop-about-back').click());
    await page.waitForTimeout(250);
    if ((await readUi(page)).screen !== 'install') note('About screen did not return to the install gate');

    // A normal page error must not cover the UI with the diagnostic text panel
    // (the user saw it in the browser); diagnostics stay behind ?diag=1.
    await page.evaluate(() => { setTimeout(() => { throw new Error('onboarding probe'); }, 0); });
    await page.waitForTimeout(600);
    const debugPanel = await page.evaluate(() => ({
      panel: !!document.getElementById('byop-error-panel'),
      recorded: (window.__DUNE_ERRORS__ || []).some((entry) => /onboarding probe/.test(entry.message)),
    }));
    if (debugPanel.panel) note('a page error opened the debug/report panel over the onboarding UI');
    if (!debugPanel.recorded) note('page errors are no longer collected for diagnostics');
    const diagPage = await context.newPage();
    await diagPage.goto(URL + '?diag=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await diagPage.waitForTimeout(1200);
    const diagPanel = await diagPage.evaluate(() => !!document.getElementById('byop-error-panel'));
    if (!diagPanel) note('?diag=1 no longer shows the diagnostic panel');
    await diagPage.close();
    const unexpectedErrors = errors.filter((message) => !/onboarding probe/.test(message));
    if (unexpectedErrors.length) note(`console errors on the install gate: ${unexpectedErrors.slice(0, 3).join(' | ')}`);
    await context.close();
  }

  // 2. Android: the install-app block and the manual menu fallback are shown.
  {
    const { context, page } = await newPage({ ua: ANDROID_UA });
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#byop-rom', { state: 'attached', timeout: 60000 });
    await page.waitForTimeout(800);
    const android = await page.evaluate(() => ({
      screen: document.getElementById('byop-launch')?.dataset.screen,
      android: !document.getElementById('byop-install-android')?.hidden,
      ios: !document.getElementById('byop-install-ios')?.hidden,
      appButton: !document.getElementById('byop-install-android-btn')?.hidden,
      manual: (() => { const e = document.getElementById('byop-install-android-manual'); return e && !e.hidden ? e.textContent.trim() : ''; })(),
    }));
    console.log('android install:', JSON.stringify(android));
    if (android.screen !== 'install') note(`Android shows screen=${android.screen}, expected install`);
    if (!android.android) note('Android install block is hidden');
    if (android.ios) note('iOS share steps are shown on Android');
    if (!android.appButton && !/меню|установить/i.test(android.manual)) note(`Android shows neither the install button nor the manual fallback: ${JSON.stringify(android)}`);
    await shot(page, '04-install-android');
    await context.close();
  }

  // 3. Installed app (standalone): ROM card -> help screens -> zip -> game.
  {
    const { context, page } = await newPage({ ua: IPHONE_UA, installed: true });
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#byop-rom', { state: 'attached', timeout: 60000 });
    await page.waitForTimeout(800);
    // Skip the Pyodide build in this test: seed the prebuilt core into OPFS.
    const gameB64 = fs.readFileSync(GAME).toString('base64');
    await page.evaluate(async ({ sha, gameB64 }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('dune-web', { create: true })).getDirectoryHandle(`rom-${sha}`, { create: true });
      const handle = await dir.getFileHandle('game.wasm', { create: true });
      const writable = await handle.createWritable();
      await writable.write(Uint8Array.from(atob(gameB64), (c) => c.charCodeAt(0)));
      await writable.close();
    }, { sha: ROM_SHA, gameB64 });

    let ui = await readUi(page);
    console.log('card:', JSON.stringify({ screen: ui.screen, heading: ui.heading, buttons: ui.buttons.map((button) => button.text) }));
    if (ui.screen !== 'card') note(`installed app shows screen=${ui.screen}, expected card`);
    if (!/DUNE — THE BATTLE FOR ARRAKIS \(SEGA\)/i.test(ui.heading || '')) note(`card game name is ${JSON.stringify(ui.heading)}`);
    if (ui.kicker) note(`card shows the title twice (kicker ${JSON.stringify(ui.kicker)} + heading)`);
    const cardText = await page.evaluate(() => document.getElementById('byop-screen-card')?.textContent || '');
    const titleCount = (cardText.match(/THE BATTLE FOR ARRAKIS/gi) || []).length;
    if (titleCount !== 1) note(`card prints the game name ${titleCount} times, expected once`);
    if (!/\(SEGA\)/i.test(cardText)) note('card does not mark SEGA in parentheses inside the name');
    const segaCount = (cardText.match(/SEGA/gi) || []).length;
    if (segaCount !== 1) note(`card prints SEGA ${segaCount} times, expected only in the name`);
    if (/1994|genesis|стратегия|2019/i.test(cardText)) note('card still shows the year / SEGA GENESIS / genre line');
    if (/нужен файл игры/i.test(cardText)) note('card still shows the "game file required" badge');
    if (/без файла rom игра не запустится/i.test(cardText)) note('card still shows the "game will not start without ROM" note');
    const addButton = ui.buttons.find((button) => /добавить файл игры/i.test(button.text));
    if (!addButton) note('card has no ADD GAME FILE button');
    else {
      if (/^\s*1\b|1\s*·|миб|\bкб\b/.test(addButton.text)) note(`ADD GAME FILE button still has a step number or size: ${JSON.stringify(addButton.text)}`);
      for (const format of ['.GEN', '.BIN', '.MD', '.ZIP']) {
        if (!addButton.text.toUpperCase().includes(format)) note(`ADD GAME FILE button does not list the ${format} format: ${JSON.stringify(addButton.text)}`);
      }
      if (/\(|\)/.test(addButton.text)) note(`ADD GAME FILE button wraps the formats in brackets: ${JSON.stringify(addButton.text)}`);
      const addStyles = await page.evaluate(() => {
        const title = document.querySelector('#byop-add-rom .byop-add-title');
        const formats = document.querySelector('#byop-add-rom .byop-add-formats');
        return {
          title: title ? getComputedStyle(title).color : null,
          formats: formats ? getComputedStyle(formats).color : null,
          formatsText: formats ? formats.textContent.trim() : null,
          formatsSize: formats ? parseFloat(getComputedStyle(formats).fontSize) : 0,
          titleSize: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
        };
      });
      if (addStyles.title !== 'rgb(243, 223, 164)') note(`ADD GAME FILE title is not the yellow accent: ${JSON.stringify(addStyles.title)}`);
      if (addStyles.formats !== 'rgb(155, 149, 181)') note(`ADD GAME FILE formats line is not gray: ${JSON.stringify(addStyles.formats)}`);
      if (!(addStyles.titleSize > addStyles.formatsSize)) note(`ADD GAME FILE title is not larger than the format line: ${JSON.stringify(addStyles)}`);
      if (!addStyles.formatsText || /\(/.test(addStyles.formatsText)) note(`formats line is missing or has brackets: ${JSON.stringify(addStyles.formatsText)}`);
    }
    const findStyles = await page.evaluate(() => {
      const button = document.getElementById('byop-find-rom');
      if (!button) return null;
      const style = getComputedStyle(button);
      return { color: style.color, borderColor: style.borderTopColor, borderWidth: style.borderTopWidth, textDecoration: style.textDecorationLine, tag: button.tagName };
    });
    if (!findStyles || findStyles.tag !== 'BUTTON') note(`HOW TO FIND FILE is not a button: ${JSON.stringify(findStyles)}`);
    else {
      if (findStyles.color !== 'rgb(255, 255, 255)') note(`HOW TO FIND FILE text is not white: ${JSON.stringify(findStyles.color)}`);
      if (findStyles.borderColor !== 'rgb(224, 182, 76)' || findStyles.borderWidth === '0px') note(`HOW TO FIND FILE has no yellow border: ${JSON.stringify(findStyles)}`);
      if (findStyles.textDecoration !== 'none') note(`HOW TO FIND FILE is underlined instead of framed: ${JSON.stringify(findStyles.textDecoration)}`);
    }
    if (!ui.buttons.some((button) => /как найти файл/i.test(button.text))) note('card has no separate HOW TO FIND FILE button');
    if (ui.buttons.some((button) => /найти rom/i.test(button.text))) note('card still calls it "find ROM" instead of "find file"');
    await shot(page, '05-card');

    // The separate help screen follows the tetris layout: explanation, two
    // copy-to-clipboard queries separated by "или", download hint, BACK only.
    await page.evaluate(() => document.getElementById('byop-find-rom').click());
    await page.waitForTimeout(300);
    ui = await readUi(page);
    if (ui.screen !== 'rom-help') note(`find-file shows screen=${ui.screen}, expected rom-help`);
    if (!/где взять файл игры/i.test(ui.heading || '')) note(`help heading is ${JSON.stringify(ui.heading)}`);
    const helpText = await page.evaluate(() => document.getElementById('byop-screen-rom-help')?.textContent || '');
    if (!/авторских прав|copyright/i.test(helpText)) note('help screen has no copyright explanation');
    if (!/поищите в интернете|search the internet/i.test(helpText)) note('help screen has no "search the internet" label');
    if (!/скачайте файл|download a \.gen/i.test(helpText)) note('help screen has no download/add hint');
    for (const format of ['.gen', '.bin', '.md', '.zip']) {
      if (!helpText.toLowerCase().includes(format)) note(`help screen does not list the ${format} format`);
    }
    if (!ui.queries.includes('Dune - The Battle for Arrakis (USA).gen')) note('help screen misses the .gen search query');
    if (!ui.queries.includes('dune The Battle for Arrakis rom')) note('help screen misses the "dune The Battle for Arrakis rom" query');
    const queryButtons = await page.evaluate(() => [...document.querySelectorAll('#byop-screen-rom-help .byop-query-toggle')].map((button) => button.textContent.trim()));
    if (queryButtons.length !== 2) note(`help screen has ${queryButtons.length} query buttons, expected 2`);
    const orLabels = await page.evaluate(() => [...document.querySelectorAll('#byop-screen-rom-help .byop-or')].filter((node) => !node.hidden).length);
    if (orLabels !== 1) note(`help screen should separate the two queries with one "или"/"or" label (got ${orLabels})`);
    const helpButtons = await page.evaluate(() => [...document.querySelectorAll('#byop-screen-rom-help button')].filter((button) => !button.hidden).map((button) => button.textContent.trim()));
    if (helpButtons.some((text) => /выбрать файл|choose file/i.test(text))) note('help screen still has a choose-file button');
    await page.evaluate(() => document.querySelector('#byop-screen-rom-help .byop-query-toggle')?.click());
    await page.waitForTimeout(250);
    const copied = await page.evaluate(() => {
      const hint = document.querySelector('#byop-screen-rom-help .byop-copy-hint');
      return hint && !hint.hidden ? hint.textContent.trim() : '';
    });
    if (!/скопировано|copied/i.test(copied)) note(`copying a query does not show the copied hint (got ${JSON.stringify(copied)})`);
    await shot(page, '06-rom-help');
    await page.evaluate(() => document.getElementById('byop-rom-help-back').click());
    await page.waitForTimeout(250);
    if ((await readUi(page)).screen !== 'card') note('help screen did not return to the card');

    // The ADD GAME FILE button opens the file picker; the ROM inside a .zip
    // builds and starts the game.
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15000 }),
      page.evaluate(() => document.getElementById('byop-add-rom').click()),
    ]);
    await chooser.setFiles(makeRomZip(ROM));
    await page.waitForFunction(() => window.__BYOP_READY__ === true || window.__BYOP_ERROR__, null, { timeout: TIMEOUT, polling: 500 });
    const result = await page.evaluate(() => ({ error: window.__BYOP_ERROR__ || null }));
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
    await shot(page, '08-home-after-zip');

    // Installed app with a saved ROM boots straight into the game on reload.
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 500 });
    await page.waitForTimeout(1500);
    const returning = await page.evaluate(() => ({
      ready: window.__BYOP_READY__ === true,
      panelHidden: !!document.getElementById('byop-launch')?.hidden,
      homeButton: !!document.getElementById('new-campaign'),
    }));
    console.log('returning player:', JSON.stringify(returning));
    if (!returning.ready || !returning.panelHidden) note('installed app with a saved ROM did not boot directly on reload');
    if (!returning.homeButton) note('reload with a saved ROM did not reach the home screen');
    await shot(page, '09-returning-player');
    await context.close();
  }

  const report = { ok: problems.length === 0, problems, flows: { install: true, about: true, language: true, card: true, romHelp: true, fileHelp: true, zipBoot: true, returning: true } };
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
