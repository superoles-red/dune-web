// Pause -> MAIN MENU must return with the original main-menu music, like the
// reference build.  The fast HTML-home path used to leave the machine on the
// silent pause screen; the menu theme now restarts behind the home screen.
//
//   DUNE_ROM="$PWD/.local/wasm-z80/http/rom.gen" node tests/browser/pause-main-music.mjs

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PAUSE_MUSIC_PORT || 4376);
const BASE = process.env.PAUSE_MUSIC_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || path.join(ROOT, '.local/wasm-z80/http/rom.gen');
const GAME = process.env.DUNE_GAME || path.join(ROOT, '.local/wasm-z80/http/game.wasm');
const ROM_SHA = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const OUT = path.join(ROOT, 'test-results', 'audio-fix', 'ui');
const problems = [];
const note = (message) => { problems.push(message); console.log(`PAUSE-MUSIC PROBLEM: ${message}`); };

fs.mkdirSync(OUT, { recursive: true });
for (const required of [ROM, GAME]) {
  if (!fs.existsSync(required)) {
    console.log(`pause-main-music SKIPPED: missing ${required}`);
    process.exit(0);
  }
}
const server = process.env.PAUSE_MUSIC_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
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
const wait = (page, fn, timeout = 120000, interval = 150) => {
  const deadline = Date.now() + timeout;
  return (async () => {
    let last = null;
    while (Date.now() < deadline) {
      try { last = await fn(); if (last) return last; } catch { /* retry */ }
      await page.waitForTimeout(interval);
    }
    return null;
  })();
};

const report = { url: BASE, errors: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
try {
  if (!process.env.PAUSE_MUSIC_URL) await waitForServer();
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
  await page.waitForFunction(() => window.__DUNE_HOST?.audio?.audibleRecently?.(700) === true, null, { timeout: 60000, polling: 250 });
  // Device tap after the output gain, same signal the speakers get.
  await page.evaluate(() => {
    const audio = window.__DUNE_HOST.audio;
    const analyser = audio.context.createAnalyser();
    analyser.fftSize = 1024;
    audio.outputGain.connect(analyser);
    window.__TAP__ = analyser;
    window.__BUF__ = new Float32Array(analyser.fftSize);
    window.__PREV__ = { samples: 0, sum: 0 };
  });
  const sample = () => page.evaluate(() => {
    const analyser = window.__TAP__; const buffer = window.__BUF__;
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0; for (let i = 0; i < buffer.length; i += 1) sum += buffer[i] * buffer[i];
    const host = window.__DUNE_HOST; const audio = host.audio; const metrics = audio.metrics;
    const prev = window.__PREV__; const ds = metrics.samples - prev.samples; const dq = metrics.sumSquares - prev.sum;
    window.__PREV__ = { samples: metrics.samples, sum: metrics.sumSquares };
    const ui = window.__DUNE_UI__; const st = audio.stats();
    return {
      t: Math.round(performance.now()),
      deviceRms: Math.round(Math.sqrt(sum / buffer.length) * 10000) / 10000,
      nativePcmRms: ds > 0 ? Math.round(Math.sqrt(dq / ds)) : null,
      scene: ui?.state?.scene ?? null, view: ui?.view ?? null, displayed: ui?.displayed ?? null,
      gain: audio.gainLevel, enabled: !!audio.enabled, contextState: audio.context?.state ?? null,
      flushes: st.worklet?.flushes ?? 0, underruns: st.underruns ?? 0,
    };
  });
  const startMission = async () => {
    await page.evaluate(() => document.getElementById('new-campaign').click()); await page.waitForTimeout(600);
    await page.evaluate(() => document.getElementById('house-1').click()); await page.waitForTimeout(600);
    await page.evaluate(() => document.getElementById('mission-1').click()); await page.waitForTimeout(600);
    await page.locator('#native-confirmation .confirmation-actions button').first().click().catch(() => {});
    await page.waitForTimeout(1800);
    for (let i = 0; i < 40; i += 1) { if (await page.locator('#native-yes').count()) break; await page.mouse.click(195, 464); await page.waitForTimeout(500); }
    await page.click('#native-yes').catch(() => {});
    return wait(page, () => page.evaluate(() => window.__DUNE_UI__?.state?.scene === 'map'), 60000, 200);
  };
  await startMission();
  await page.waitForTimeout(1500);
  const map = await sample();
  report.map = map;
  console.log('map:', JSON.stringify(map));
  if (!(map.nativePcmRms > 0)) note(`the mission map has no native audio (${map.nativePcmRms})`);

  // A) Pause -> BACK (resume the mission): the mission music must come back.
  await page.evaluate(() => document.getElementById('native-menu').click());
  await wait(page, () => page.evaluate(() => window.__DUNE_UI__?.state?.scene === 'pause'), 20000, 150);
  await page.waitForSelector('#scene-ui button:visible', { timeout: 15000 });
  await page.waitForTimeout(1200);
  const pause = await sample();
  report.pause = pause;
  console.log('pause:', JSON.stringify(pause));
  const pauseInfo = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#scene-ui button, body > button')];
    return buttons.map((b) => ({ id: b.id, aria: b.getAttribute('aria-label'), text: b.textContent.trim().slice(0, 30), visible: (() => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })() }));
  });
  console.log('pause buttons:', JSON.stringify(pauseInfo));
  const clicked = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#scene-ui button, body > button')];
    const back = buttons.find((b) => (() => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })() && (/back|назад/i.test(b.getAttribute('aria-label') || '') || /^\s*(back|назад)\s*$/i.test(b.textContent.trim())));
    back?.click();
    return back ? (back.getAttribute('aria-label') || back.textContent.trim()) : null;
  });
  console.log('pause BACK clicked:', clicked);
  await page.waitForTimeout(2000);
  console.log('scene after BACK:', await page.evaluate(() => window.__DUNE_UI__?.state?.scene));
  await page.waitForFunction(() => window.__DUNE_UI__?.state?.scene === 'map', null, { timeout: 20000, polling: 100 });
  const resumed = await wait(page, async () => {
    const s = await sample();
    return (s.nativePcmRms > 0 && s.deviceRms > 0.002) ? s : null;
  }, 6000, 200);
  report.resume = resumed || await sample();
  console.log('after pause BACK:', JSON.stringify(report.resume));
  if (!(report.resume.nativePcmRms > 0)) note(`no mission music after pause -> BACK (${report.resume.nativePcmRms})`);
  if (!(report.resume.deviceRms > 0.002)) note(`pause -> BACK music is not audible (device rms ${report.resume.deviceRms})`);

  // B) Pause -> MAIN MENU: the original menu theme must start again.
  await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('native-menu').click());
  await wait(page, () => page.evaluate(() => window.__DUNE_UI__?.state?.scene === 'pause'), 20000, 150);
  await page.waitForSelector('#main-menu', { state: 'visible', timeout: 15000 });

  const started = Date.now();
  await page.click('#main-menu', { timeout: 10000 });
  const dialog = await page.waitForSelector('#native-confirmation:not([hidden])', { timeout: 8000 }).then(() => true).catch(() => false);
  if (!dialog) note('pause MAIN MENU did not open the confirmation dialog');
  if (dialog) await page.evaluate(() => document.querySelector('#native-confirmation .confirmation-actions button')?.click());
  await page.waitForFunction(() => window.__DUNE_UI__?.view === 'home' && !!document.querySelector('#new-campaign'), null, { timeout: 8000, polling: 100 });
  const returnMs = Date.now() - started;
  // Wait for the original menu theme behind the home screen (up to 5 s).
  const music = await wait(page, async () => {
    const s = await sample();
    return (s.nativePcmRms > 0 && s.deviceRms > 0.002) ? s : null;
  }, 6000, 200);
  const final = music || await sample();
  const scenes=[];
  for(let i=0;i<8;i++){const s=await sample();scenes.push({t:s.t,scene:s.scene,nativePcmRms:s.nativePcmRms,deviceRms:s.deviceRms,flushes:s.flushes});await page.waitForTimeout(350);}
  const restore=await page.evaluate(()=>({ambience:window.__DUNE_UI__?.ambienceRestore||null,fixture:window.__DUNE_UI__?.frontendPayload?.length||null,scene:window.__DUNE_UI__?.state?.scene}));
  report.sceneTimeline=scenes;report.restore=restore;
  console.log('scene timeline:',JSON.stringify(scenes));
  console.log('restore:',JSON.stringify(restore));
  report.home = { ...final, returnMs };
  console.log('home after pause:', JSON.stringify(report.home));
  if (!(returnMs <= 5000)) note(`pause -> main menu took ${returnMs} ms`);
  if (!(final.nativePcmRms > 0)) note(`no native audio after returning to main menu (${final.nativePcmRms})`);
  if (!(final.deviceRms > 0.002)) note(`the main-menu music is not audible (device rms ${final.deviceRms})`);
  // The fast path restores the native home ambience; depending on where the
  // captured frontend snapshot resumes, the native scene settles on 'main' or
  // its house-picker sibling.  Both are frontend screens and the menu theme is
  // the reference requirement; the raw scene is reported for diagnostics.
  if (!['main', 'house', 'title', 'boot'].includes(final.scene)) note(`unexpected native scene after pause -> main: ${final.scene}`);
  if (!final.enabled) note('audio was disabled after pause -> main');
  await page.screenshot({ path: path.join(OUT, 'pause-main-music.png') });

  // C) CONTINUE from that home must still bring the mission back (with music).
  if (await page.locator('#continue-campaign').count()) {
    await page.click('#continue-campaign', { timeout: 10000 });
    await page.waitForTimeout(800);
    const continueDialog = await page.waitForSelector('#native-confirmation:not([hidden])', { timeout: 8000 }).then(() => true).catch(() => false);
    if (continueDialog) await page.evaluate(() => document.querySelector('#native-confirmation .confirmation-actions button')?.click());
    const backToMap = await wait(page, () => page.evaluate(() => window.__DUNE_UI__?.state?.scene === 'map'), 60000, 200);
    report.continueMap = backToMap;
    if (!backToMap) note('CONTINUE after pause -> main did not restore the mission');
    const mapMusic = await wait(page, async () => {
      const s = await sample();
      return (s.nativePcmRms > 0 && s.deviceRms > 0.002) ? s : null;
    }, 6000, 200);
    report.continueMusic = mapMusic || await sample();
    console.log('after CONTINUE:', JSON.stringify(report.continueMusic));
    if (!(report.continueMusic.nativePcmRms > 0)) note(`no mission music after CONTINUE (${report.continueMusic.nativePcmRms})`);
  } else {
    note('no CONTINUE button on the restored home');
  }

  const unexpected404 = notFound.filter((url) => !/(credits\/|demo[\w-]*\.state\.bin|dune-sega-web\/)/.test(url));
  report.notFound = notFound;
  const pageErrors = report.errors.filter((error) => !(unexpected404.length === 0 && /Failed to load resource.*404/i.test(error)));
  report.pageErrors = pageErrors;
  if (unexpected404.length) note(`unexpected 404s: ${unexpected404.slice(0, 4).join(' | ')}`);
  if (pageErrors.length) note(`page errors: ${pageErrors.slice(0, 4).join(' | ')}`);
  fs.writeFileSync(path.join(OUT, 'pause-main-music.json'), JSON.stringify(report, null, 1));
  if (problems.length) {
    console.log(`PAUSE-MAIN-MUSIC FAILED (${problems.length}):\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('PAUSE-MAIN-MUSIC OK');
  }
} catch (error) {
  note(`exception: ${error.message}`);
  fs.writeFileSync(path.join(OUT, 'pause-main-music.json'), JSON.stringify(report, null, 1));
  console.log(`PAUSE-MAIN-MUSIC FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server?.kill();
}
