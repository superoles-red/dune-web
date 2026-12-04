// Regression: the phone mission view must be the reference full-screen adapted
// presentation — not a letterboxed native 320x224 band — and its touch input
// must address the same world the player sees. Also drives one controlled
// victory to prove the native flyover ("planes") is presented full-screen and
// the terminal movie keeps the reference letterbox.
//
// The victory trigger reuses the fields the offline capture harness used
// (tools in the previous port): the armed mission save is patched in the live
// RAM, no engine internals are replaced. Screenshots/JSON: test-results/phone/.
//
//   DUNE_ROM="/path/to/Dune (USA).gen" node tests/browser/phone-presentation.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PHONE_PORT || 4615);
const LIVE_URL = process.env.PHONE_URL || null;
const URL = LIVE_URL || `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || null;
const OUT = path.join(ROOT, 'test-results', 'phone');
const W = 390, H = 844, DPR = 3;
const TIMEOUT = 20 * 60 * 1000;

if (!ROM || !fs.existsSync(ROM)) {
  console.log('phone-presentation SKIPPED: set DUNE_ROM=/path/to/Dune-USA.gen');
  process.exit(0);
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const problems = [];
const note = (message) => { problems.push(message); console.log('PHONE PROBLEM: ' + message); };
const server = LIVE_URL ? null : spawn('/usr/bin/python3', [path.join(ROOT, 'tools/serve.py'), '--port', String(PORT)], {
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

  const readState = () => page.evaluate(() => {
    const ui = window.__DUNE_UI__, host = window.__DUNE_HOST;
    const state = ui?.state || {};
    const canvas = document.getElementById('canvas');
    return {
      view: ui?.view, displayed: ui?.displayed, scene: state.scene, phase: state.presentationPhase,
      flyover: state.flyover, battlePresentation: state.battlePresentation, armed: state.activeRunArmed,
      presentation: host?.presentation, canvas: { w: canvas.width, h: canvas.height, cssW: canvas.clientWidth, cssH: canvas.clientHeight },
      camera: host?.cameraDebug?.() || null,
      inner: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      audio: host?.audio ? {
        enabled: host.audio.enabled,
        contextState: host.audio.context?.state ?? null,
        turbo: host.audio.turbo,
        gain: host.audio.gainLevel,
        underruns: host.audio.workletStats?.underruns ?? null,
        overflow: host.audio.workletStats?.overflow ?? null,
        rms: host.audio.stats?.().rms ?? null,
      } : null,
      timeScale: host?.timeScale ?? null,
    };
  });
  const shot = (name) => page.screenshot({ path: path.join(OUT, name) });
  const cameraAt = (camera) => (camera ? [Math.round(camera.cameraX), Math.round(camera.cameraY)] : null);
  const settle = async (predicate, timeoutMs, label) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const state = await readState();
      if (predicate(state)) return state;
      await page.waitForTimeout(250);
    }
    note(`${label} not reached in ${timeoutMs} ms`);
    return readState();
  };

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#byop-rom'), null, { timeout: 60000 });
  await page.setInputFiles('#byop-rom', ROM);
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 1000 });
  await page.waitForTimeout(2000);

  // A plain HTML frontend switch (campaign -> house -> mission) must not touch
  // the audio: the transition-turbo fix only fast-forwards real native routes,
  // so the music keeps playing across these DOM-only switches. Regression for
  // the "sound hiccups on NEW CAMPAIGN" report (runtime audit test-results/audit-audio3).
  const auditFrontSwitch = async (label, click) => {
    await click();
    const result = await page.evaluate(async () => {
      const t0 = performance.now();
      const out = { minGain: 1, turboSamples: 0, samples: 0 };
      while (performance.now() - t0 < 750) {
        const audio = window.__DUNE_HOST?.audio;
        out.samples += 1;
        const gain = audio?.gainLevel ?? 1;
        if (gain < out.minGain) out.minGain = gain;
        if (audio?.turbo) out.turboSamples += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      out.underruns = window.__DUNE_HOST?.audio?.workletStats?.underruns ?? 0;
      return out;
    });
    if (result.minGain < 0.95) note(`${label}: HTML screen switch ducked the audio (min gain ${result.minGain.toFixed(2)})`);
    if (result.turboSamples > 0) note(`${label}: HTML screen switch engaged transition turbo (${result.turboSamples} samples)`);
    return result;
  };

  // Real player path to an armed mission: campaign -> house -> mission -> START
  // -> briefing pages -> PROCEED.
  const frontHomeHouses = await auditFrontSwitch('home->houses', () => page.evaluate(() => document.getElementById('new-campaign').click()));
  await page.waitForTimeout(250);
  const frontHousesMissions = await auditFrontSwitch('houses->missions', () => page.evaluate(() => document.getElementById('house-1').click()));
  await page.waitForTimeout(250);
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
  const armed = await settle((state) => state.armed === 1 && state.scene === 'map', 40000, 'armed mission map');
  if (armed.armed !== 1) note('mission never armed');

  // 1. The mission map must be the expanded, full-screen adapted presentation.
  const map = await settle((state) => state.presentation === 'expanded', 5000, 'expanded map presentation');
  await page.waitForTimeout(1200);
  const mapState = await readState();
  const expectedW = Math.round(W * DPR), expectedH = Math.round(H * DPR);
  if (mapState.presentation !== 'expanded') note(`map presentation is ${mapState.presentation}, expected expanded`);
  if (Math.abs(mapState.canvas.w - expectedW) > 4 || Math.abs(mapState.canvas.h - expectedH) > 4) {
    note(`map canvas backing is ${mapState.canvas.w}x${mapState.canvas.h}, expected ${expectedW}x${expectedH} (CSS x DPR)`);
  }
  if (mapState.camera && (Math.abs(mapState.camera.cameraX - mapState.camera.nativeCameraX) > 2
    || Math.abs(mapState.camera.cameraY - mapState.camera.nativeCameraY) > 2)) {
    note(`map camera is not centred on the native camera: ${cameraAt(mapState.camera)} vs native `
      + `${[mapState.camera.nativeCameraX, mapState.camera.nativeCameraY]}`);
  }
  const worldShare = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonBlack = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] || data[i + 1] || data[i + 2]) nonBlack += 1;
    return nonBlack / (canvas.width * canvas.height);
  });
  if (worldShare < 0.10) note(`mission world covers only ${(worldShare * 100).toFixed(1)}% of the phone canvas`);
  await shot('map-01-fullscreen.png');

  // 2. Touch pan moves the adapted camera, not the game's own viewport.
  const beforePan = cameraAt(mapState.camera);
  const box = await page.locator('#canvas').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.45);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(box.x + box.width / 2 - step * 7, box.y + box.height * 0.45 - step * 4);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterPanState = await readState();
  const afterPan = cameraAt(afterPanState.camera);
  if (!beforePan || !afterPan || Math.abs(afterPan[0] - beforePan[0]) + Math.abs(afterPan[1] - beforePan[1]) < 20) {
    note(`map did not pan: ${JSON.stringify(beforePan)} -> ${JSON.stringify(afterPan)}`);
  }
  await shot('map-02-pan.png');

  // 3. Select an own unit and issue a move order through the visible layout:
  //    the hit-test coordinates are canvas-local CSS pixels, like the shell.
  const targets = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    const out = { unit: null, ground: null };
    for (let gy = 0.10; gy <= 0.92 && !(out.unit && out.ground); gy += 0.025) {
      for (let gx = 0.04; gx <= 0.96; gx += 0.025) {
        const lx = Math.round(rect.width * gx), ly = Math.round(rect.height * gy);
        let target; try { target = JSON.parse(window.Module.UTF8ToString(window.Module._dune_web_target_screen(lx, ly))); } catch { continue; }
        if (!target || target.context !== 1) continue;
        if (!out.unit && target.target?.own && target.target.kind === 'unit') out.unit = [lx, ly];
        if (!out.ground && target.target?.kind === 'none' && target.tile > 0) out.ground = [lx, ly];
        if (out.unit && out.ground) break;
      }
    }
    return out;
  });
  if (!targets.unit || !targets.ground) {
    note('could not find an own unit and a ground tile on the visible map');
  } else {
    const mapBox = await page.locator('#canvas').boundingBox();
    await page.mouse.click(mapBox.x + targets.unit[0], mapBox.y + targets.unit[1]);
    await page.waitForTimeout(900);
    const selected = await page.evaluate(() => {
      try { return JSON.parse(window.Module.UTF8ToString(window.Module._dune_web_actions_debug())).selected; } catch { return null; }
    });
    if (selected?.kind !== 'unit' || !selected?.own) note(`unit tap did not select the tapped unit: ${JSON.stringify(selected)}`);
    await page.mouse.click(mapBox.x + targets.ground[0], mapBox.y + targets.ground[1], { button: 'right' });
    await page.waitForTimeout(1000);
    const order = await page.evaluate(() => {
      try { return JSON.parse(window.Module.UTF8ToString(window.Module._dune_web_actions_debug())).lastOrder; } catch { return null; }
    });
    if (!order || !(order.seq > 0) || !['move', 'attack', 'harvest'].includes(order.kind)) {
      note(`move order did not reach the native game: ${JSON.stringify(order)}`);
    }
    await shot('map-03-order.png');
  }

  // 4. MENU -> pause -> BACK keeps the reference route and the map full-screen.
  //    Audio must not hiccup on the transition: the transition fast-forward
  //    (timeScale > 1) ducks the device, drains the ring and fades back in, so
  //    the worklet must not record underruns and the output must be open again
  //    (gain 1, turbo off) once the map is back.
  const audioBefore = mapState.audio;
  // Diagnostics for the audio-under-run gate: capture the bridge calls, worklet
  // counter changes and long main-thread tasks across the pause round-trip so a
  // failure explains itself instead of just printing two numbers.
  await page.evaluate(() => {
    const audio = window.__DUNE_HOST?.audio;
    const watch = window.__AUDIO_ROUNDTRIP__ = { events: [], samples: [], longTasks: [] };
    const t0 = performance.now();
    const stamp = () => Math.round(performance.now() - t0);
    for (const name of ['setTurbo', 'flush', 'resume', 'suspend']) {
      const original = audio?.[name];
      if (typeof original !== 'function') continue;
      audio[name] = function (...args) {
        watch.events.push({ t: stamp(), event: name, args: args.map((value) => String(value)), turbo: audio.turbo, gain: audio.gainLevel, underruns: audio.workletStats.underruns, queued: audio.workletStats.queued, primed: audio.workletStats.primed, muted: audio.workletStats.muted });
        return original.apply(audio, args);
      };
    }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) watch.longTasks.push({ t: stamp(), duration: Math.round(entry.duration) });
      }).observe({ type: 'longtask', buffered: true });
    } catch { /* longtask is diagnostic only */ }
    watch.timer = setInterval(() => {
      if (!audio) return;
      const stats = audio.workletStats;
      const last = watch.samples[watch.samples.length - 1];
      if (!last || last.underruns !== stats.underruns) {
        watch.samples.push({ t: stamp(), underruns: stats.underruns, underrunFrames: stats.underrunFrames, turbo: audio.turbo, gain: audio.gainLevel, queued: stats.queued, primed: stats.primed, muted: stats.muted, flushes: stats.flushes, context: audio.context?.state });
      }
    }, 20);
  });
  // Remember the exact view the player leaves; returning from pause must not
  // re-centre the camera on the base (old reference keeps the player's view).
  const viewBeforePause = (await readState()).camera;
  await page.evaluate(() => document.getElementById('native-menu').click());
  const paused = await settle((state) => state.scene === 'pause', 8000, 'pause scene');
  if (paused.scene !== 'pause') note(`MENU did not open pause: scene=${paused.scene}`);
  await shot('map-04-pause.png');
  await page.keyboard.press('Escape').catch(() => {});
  const resumed = await settle((state) => state.scene === 'map' && state.presentation === 'expanded', 10000, 'map after pause');
  if (resumed.scene !== 'map' || resumed.presentation !== 'expanded') {
    note(`return from pause is ${resumed.scene}/${resumed.presentation}, expected map/expanded`);
  }
  if (viewBeforePause && resumed.camera) {
    if (Math.abs(resumed.camera.cameraX - viewBeforePause.cameraX) > 2
      || Math.abs(resumed.camera.cameraY - viewBeforePause.cameraY) > 2) {
      note(`return from pause moved the camera: before ${JSON.stringify([Math.round(viewBeforePause.cameraX), Math.round(viewBeforePause.cameraY)])}, after ${JSON.stringify([Math.round(resumed.camera.cameraX), Math.round(resumed.camera.cameraY)])}`);
    }
  }
  if (!audioBefore) {
    note('audio bridge is not attached');
  } else {
    if (audioBefore.enabled !== true || audioBefore.contextState !== 'running') note(`audio not running before pause: ${JSON.stringify(audioBefore)}`);
    // The bridge fades back in only after the worklet has re-primed; give the
    // 320 ms fallback + 100 ms ramp time before judging the recovered state.
    await page.waitForTimeout(900);
    const audioAfter = (await readState()).audio;
    if (!audioAfter || audioAfter.enabled !== true) note('audio bridge disappeared after pause');
    if (audioAfter?.turbo) note('audio stayed in turbo/muted after returning to the map');
    if (audioAfter && audioAfter.gain != null && audioAfter.gain < 0.95) note(`audio output gain did not recover after pause: ${audioAfter.gain}`);
    if (audioBefore.underruns != null && audioAfter?.underruns != null && audioAfter.underruns > audioBefore.underruns) {
      const diagnostics = await page.evaluate(() => { const watch = window.__AUDIO_ROUNDTRIP__; if (!watch) return null; clearInterval(watch.timer); return { samples: watch.samples, events: watch.events.filter((event) => event.event !== 'setTurbo' || event.args[0] === 'true'), longTasks: watch.longTasks }; });
      note(`audio underruns during pause round-trip: ${audioBefore.underruns} -> ${audioAfter.underruns}; diagnostics=${JSON.stringify(diagnostics)}`);
    }
    if (audioAfter?.rms != null && !(audioAfter.rms > 50)) note(`no music after the pause round-trip: rms=${audioAfter.rms}`);
  }

  // 5. Controlled victory: raise the same quorum fields the offline capture
  //    harness used, then watch the native victory flyover (planes).
  const cheat = await page.evaluate(() => {
    const host = window.__DUNE_HOST;
    const f = host.abi.fields;
    const base = host.exports.dune_cpu_ptr() + f.OFF_RAM;
    const view = new DataView(host.memory.buffer);
    const read32 = (addr) => view.getUint32(base + addr, false);
    const write32 = (addr, value) => view.setUint32(base + addr, value, false);
    const house = read32(0xc278) & 0xffff;
    const before = { house, structures: read32(house + 18), credits: read32(0xc058) };
    write32(house + 18, 1200);
    write32(0xc058, 1200);
    return { before, after: { structures: read32(house + 18), credits: read32(0xc058) } };
  });
  const flyover = await settle((state) => state.flyover === true, 90000, 'native victory flyover');
  if (flyover.flyover !== true) {
    note('victory flyover never started (controlled RAM fixture)');
  } else {
    const flyoverFull = await settle((state) => state.presentation === 'expanded', 5000, 'flyover expanded presentation');
    for (let frame = 1; frame <= 3; frame += 1) {
      await page.waitForTimeout(450);
      await shot(`flyover-${frame}.png`);
    }
    const flyoverState = await readState();
    if (flyoverState.presentation !== 'expanded') note(`flyover presentation is ${flyoverState.presentation}, expected expanded`);
    if (Math.abs(flyoverState.canvas.w - expectedW) > 4 || Math.abs(flyoverState.canvas.h - expectedH) > 4) {
      note(`flyover canvas backing is ${flyoverState.canvas.w}x${flyoverState.canvas.h}, expected ${expectedW}x${expectedH}`);
    }
    const flyoverShare = await page.evaluate(() => {
      const canvas = document.getElementById('canvas');
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let nonBlack = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] || data[i + 1] || data[i + 2]) nonBlack += 1;
      return nonBlack / (canvas.width * canvas.height);
    });
    if (flyoverShare < 0.10) note(`flyover world covers only ${(flyoverShare * 100).toFixed(1)}% of the phone canvas`);
  }

  // 6. The terminal movie stays the reference letterboxed native frame.
  const movie = await settle((state) => ['victory_movie', 'defeat_movie'].includes(state.scene), 90000, 'terminal movie');
  if (!['victory_movie', 'defeat_movie'].includes(movie.scene)) {
    note(`terminal movie not reached: scene=${movie.scene}`);
  } else {
    await page.waitForTimeout(1500);
    await shot('movie-01-letterbox.png');
    const movieState = await readState();
    if (movieState.presentation === 'expanded') note('terminal movie is expanded; the reference keeps the native letterbox');
    if (movieState.canvas.w !== 320 || movieState.canvas.h !== 224) {
      note(`terminal movie frame is ${movieState.canvas.w}x${movieState.canvas.h}, expected native 320x224`);
    }
  }

  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, map: mapState, viewBeforePause, pan: { before: beforePan, after: afterPan }, cheat, flyover, movie, errors, audio: mapState.audio, frontSwitches: { homeHouses: frontHomeHouses, housesMissions: frontHousesMissions } };
  fs.writeFileSync(path.join(OUT, 'phone.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'PHONE PRESENTATION FAILED' : 'PHONE PRESENTATION OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('PHONE PRESENTATION FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  if (server) server.kill('SIGKILL');
}
