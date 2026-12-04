// Repeatable performance probe for the Dune BYOP port.
//
// It measures the same game states that the owner feels on a phone:
//   home       — native menu with the HTML interface visible
//   map-idle   — mission map, no input
//   map-pan    — mission map, continuous camera drag
//   map-audio-off — mission map, audio disabled (isolates synthesis/copy cost)
//
// The numbers are a proxy for energy: Chrome main-thread duty, frame pacing,
// long tasks, host cost split (C / JS / audio / UI), copied bytes, and audio
// underruns. It is not a battery measurement; the owner's iPhone test is.
//
// Usage:
//   DUNE_ROM=".../Dune (USA).gen" node tests/perf/bench.mjs --label baseline
//   node tests/perf/bench.mjs --legacy --label old
//   node tests/perf/bench.mjs --url http://127.0.0.1:4188/ --no-server
//   node tests/perf/bench.mjs --scenarios home,map-idle,map-pan --seconds 10
//
// Output: test-results/perf/<run-id>/{report.json,REPORT.md,profile.json,screens/}
//
// This file is test-only and is not part of the shipped web bundle.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROM = process.env.DUNE_ROM || path.join(ROOT, '.local/wasm-z80/http/rom.gen');
const OLD_WEB = process.env.DUNE_OLD_WEB || path.resolve(ROOT, '../../../../Dune Sega Web/web');
const W = 390;
const H = 844;
const DPR = 3;
const TIMEOUT = 20 * 60 * 1000;

function parseArgs(argv) {
  const args = { scenarios: ['home', 'map-idle', 'map-pan', 'map-audio-off'], seconds: null, repeat: 1, label: 'run' };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--legacy') args.legacy = true;
    else if (key === '--no-server') args.noServer = true;
    else if (key === '--url') { args.url = value; i += 1; }
    else if (key === '--port') { args.port = Number(value); i += 1; }
    else if (key === '--label') { args.label = value; i += 1; }
    else if (key === '--scenarios') { args.scenarios = value.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (key === '--seconds') { args.seconds = Number(value); i += 1; }
    else if (key === '--state') { args.state = value; i += 1; }
    else if (key === '--capture-state') { args.captureState = value; i += 1; }
    else if (key === '--repeat') { args.repeat = Math.max(1, Number(value) || 1); i += 1; }
    else if (key === '--headed') args.headed = true;
    else if (key === '--throttle') { args.throttle = Number(value); i += 1; }
    else if (key === '--keep-profile') args.keepProfile = true;
    else if (key === '--help' || key === '-h') args.help = true;
    else throw new Error(`unknown argument: ${key}`);
  }
  return args;
}

function usage() {
  console.log(`Dune perf probe
  --label <name>       report label (default run)
  --legacy             measure dune-sega-web (old reference)
  --url <url>          use an already running server
  --port <n>           local server port (default: random 4700-4899)
  --scenarios a,b,c    home,map-idle,map-pan,map-audio-off
  --seconds <n>        override each scenario duration
  --repeat <n>         whole-session repeats (default 1)
  --throttle <n>       CDP CPU throttling (default 4 for phone proxy)
  --state <file>       legacy map: load a DSAV v2 save instead of the demo state
  --capture-state <f>  new build: navigate to mission 1 and save host.saveState()
  --headed             run headed Chrome
`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(url, attempts = 200) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (response.ok) return;
    } catch { /* wait */ }
    await sleep(100);
  }
  throw new Error(`server did not become ready: ${url}`);
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, 'Z');
}

function median(values) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return 0;
  return list[Math.floor(list.length / 2)];
}

function percentile(values, p) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return 0;
  const index = Math.min(list.length - 1, Math.max(0, Math.ceil((p / 100) * list.length) - 1));
  return list[index];
}

function sum(values) {
  return values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
}

function makeRunId(label) {
  return `${stamp()}-${label.replace(/[^a-z0-9_-]+/gi, '-')}`;
}

/* --------------------------------------------------------------- server -- */

async function startServer(args) {
  if (args.url && args.noServer) return { url: args.url, stop: async () => {} };
  const port = args.port || 4700 + Math.floor(Math.random() * 190);
  const url = `http://127.0.0.1:${port}/`;
  const serveArgs = [path.join(ROOT, 'tools/serve.py'), '--port', String(port)];
  if (args.legacy) serveArgs.push('--web', OLD_WEB);
  const child = spawn('/usr/bin/python3', serveArgs, {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitForServer(url);
  return {
    url,
    stop: async () => {
      child.kill('SIGKILL');
      await sleep(100);
    },
  };
}

/* --------------------------------------------------------------- browser -- */

function measureCdp(start, end, wallMs) {
  const delta = {};
  for (const key of Object.keys(end)) {
    if (key.startsWith('_')) continue;
    if (typeof end[key] === 'number' && typeof start[key] === 'number') {
      delta[key] = end[key] - start[key];
    }
  }
  const seconds = wallMs / 1000;
  return {
    wallMs,
    taskMs: (delta.TaskDuration ?? 0) * 1000,
    scriptMs: (delta.ScriptDuration ?? 0) * 1000,
    layoutMs: (delta.LayoutDuration ?? 0) * 1000,
    styleMs: (delta.RecalcStyleDuration ?? 0) * 1000,
    duty: seconds > 0 ? (delta.TaskDuration ?? 0) / seconds : 0,
    heapBytes: end.JSHeapUsedSize ?? 0,
    nodes: end.Nodes ?? 0,
  };
}

async function startProfiler(cdp) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
  await cdp.send('Profiler.start');
}

async function stopProfiler(cdp) {
  const { profile } = await cdp.send('Profiler.stop');
  return profile;
}

function summarizeProfile(profile) {
  const nodes = new Map((profile.nodes || []).map((node) => [node.id, node]));
  const counts = new Map();
  for (const sample of profile.samples || []) {
    const node = nodes.get(sample);
    if (!node) continue;
    const callFrame = node.callFrame || {};
    const url = callFrame.url || '';
    const name = callFrame.functionName || '(anonymous)';
    const key = `${name} @ ${url}:${callFrame.lineNumber ?? 0}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([key, samples]) => ({ key, samples }));
}

/* ------------------------------------------------------------- collectors -- */

async function installCollectors(page) {
  await page.evaluate(() => {
    const perf = window.__PERF__ = window.__PERF__ || {
      active: false,
      raf: [],
      longtasks: [],
      calls: {},
      durations: {},
      canvas: {},
      errors: [],
      rafHandle: 0,
      observer: null,
      stepCalls: 0,
    };
    const host = window.__DUNE_HOST;
    const ui = window.__DUNE_UI__;

    const bump = (bucket, key, value = 1) => {
      bucket[key] = (bucket[key] || 0) + value;
    };
    const wrapTimed = (object, name, key) => {
      if (!object || typeof object[name] !== 'function' || object[name].__perfWrapped) return;
      const original = object[name];
      const wrapped = function (...args) {
        const started = performance.now();
        try {
          return original.apply(this, args);
        } finally {
          bump(perf.calls, key, 1);
          bump(perf.durations, key, performance.now() - started);
        }
      };
      wrapped.__perfWrapped = true;
      object[name] = wrapped;
    };

    wrapTimed(host, 'expandedFrame', 'expandedFrame');
    wrapTimed(host, 'expandedHudFrame', 'expandedHudFrame');
    wrapTimed(host, 'drawExpandedFrame', 'drawExpandedFrame');
    wrapTimed(host, 'drawFrame', 'drawFrame');
    wrapTimed(host, 'cameraDebug', 'cameraDebug');
    wrapTimed(host?.audio, 'pump', 'audioPump');
    wrapTimed(ui, 'update', 'uiUpdate');
    wrapTimed(ui, 'render', 'uiRender');

    const ctxProto = window.CanvasRenderingContext2D?.prototype;
    if (ctxProto && !ctxProto.__perfWrapped) {
      const wrapCanvas = (name, key, amount) => {
        const original = ctxProto[name];
        if (typeof original !== 'function') return;
        ctxProto[name] = function (...args) {
          bump(perf.calls, key, 1);
          try {
            const amountValue = amount ? amount(this, args) : 0;
            if (amountValue) bump(perf.canvas, key, amountValue);
          } catch { /* diagnostics only */ }
          const started = performance.now();
          try {
            return original.apply(this, args);
          } finally {
            bump(perf.durations, key, performance.now() - started);
          }
        };
        ctxProto[name].__perfWrapped = true;
      };
      wrapCanvas('putImageData', 'putImageData', (ctx, args) => {
        const data = args[0];
        return data ? data.width * data.height * 4 : 0;
      });
      wrapCanvas('drawImage', 'drawImage', (ctx, args) => {
        const image = args[0];
        if (args.length >= 9) return Math.max(0, args[7]) * Math.max(0, args[8]);
        return image ? image.width * image.height : 0;
      });
      wrapCanvas('clearRect', 'clearRect', (ctx, args) => Math.max(0, args[2]) * Math.max(0, args[3]));
    }

    const onRaf = (now) => {
      if (!perf.active) return;
      perf.raf.push(now);
      perf.rafHandle = requestAnimationFrame(onRaf);
    };

    try {
      perf.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) perf.longtasks.push(entry.duration);
      });
      perf.observer.observe({ entryTypes: ['longtask'] });
    } catch { /* longtask unsupported */ }

    window.__PERF_START__ = () => {
      perf.active = true;
      perf.startedAt = performance.now();
      perf.raf = [];
      perf.longtasks = [];
      perf.calls = {};
      perf.durations = {};
      perf.canvas = {};
      perf.errors = [];
      if (perf.rafHandle) cancelAnimationFrame(perf.rafHandle);
      perf.rafHandle = requestAnimationFrame(onRaf);
    };

    window.__PERF_STOP__ = () => {
      perf.active = false;
      if (perf.rafHandle) cancelAnimationFrame(perf.rafHandle);
      perf.rafHandle = 0;
      try { perf.observer?.disconnect(); } catch { /* ignore */ }
      const raf = perf.raf || [];
      const intervals = [];
      for (let i = 1; i < raf.length; i += 1) intervals.push(raf[i] - raf[i - 1]);
      const canvas = document.getElementById('canvas');
      const uiState = window.__DUNE_UI__?.state || {};
      const host = window.__DUNE_HOST;
      return {
        startedAt: perf.startedAt,
        endedAt: performance.now(),
        raf: intervals,
        longtasks: perf.longtasks,
        calls: { ...perf.calls },
        durations: { ...perf.durations },
        canvas: { ...perf.canvas },
        audio: host?.audio ? {
          enabled: !!host.audio.enabled,
          underruns: host.audio.workletStats?.underruns ?? 0,
          overflow: host.audio.workletStats?.overflow ?? 0,
          queued: host.audio.workletStats?.queued ?? 0,
          state: host.audio.context?.state ?? null,
        } : null,
        host: host ? {
          fps: host.metrics?.fps ?? 0,
          frameMs: host.metrics?.frameMs ?? 0,
          renderedFrames: host.metrics?.renderedFrames ?? 0,
          steps: host.metrics?.steps ?? 0,
          presentation: host.presentation ?? null,
        } : null,
        canvasInfo: canvas ? {
          id: canvas.id,
          width: canvas.width,
          height: canvas.height,
          cssWidth: canvas.clientWidth,
          cssHeight: canvas.clientHeight,
          dpr: devicePixelRatio,
        } : null,
        scene: uiState.scene ?? null,
        activeRunArmed: uiState.activeRunArmed ?? null,
        view: window.__DUNE_UI__?.view ?? null,
      };
    };
  });
}

async function readMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const values = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  values._elapsedMs = performance.now();
  return values;
}

/* ------------------------------------------------------------------ app -- */

async function loadApp(page, args) {
  if (args.legacy && args.legacyMap) {
    // The old reference has no BYOP picker. Seed its legacy save slot with the
    // shipped Harkonnen demo map and open the legacy path: this is the closest
    // apples-to-apples map presentation (no HTML UI, SDL canvas visible).
    const demoPath = args.state ? path.resolve(args.state) : path.join(OLD_WEB, 'demo-harkonnen.state.bin');
    if (!fs.existsSync(demoPath)) throw new Error(`old map state missing: ${demoPath}`);
    const demo = fs.readFileSync(demoPath).toString('base64');
    await page.addInitScript(({ key, value }) => {
      try { localStorage.setItem(key, value); } catch { /* ignore */ }
    }, { key: 'dune-original-aot-state-v2', value: demo });
    const url = `${args.serverUrl}?legacy=1`;
    console.log(`[perf] goto ${url} (legacy map state)`);
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    console.log('[perf] legacy goto done');
    await page.waitForFunction(() => !!window.Module, null, { timeout: TIMEOUT });
    console.log('[perf] legacy module ready');
    // The legacy shell creates the launch overlay independently of the engine
    // module; wait for its button, then start the engine. Without this the
    // probe could observe `Module` before `#start` becomes clickable and then
    // wait forever for the demo map.
    await page.waitForFunction(() => {
      const button = document.querySelector('#start');
      return !!button && !button.hidden && !button.disabled
        && button.getBoundingClientRect().width > 0;
    }, null, { timeout: 30000, polling: 100 }).catch(() => {});
    const start = page.locator('#start');
    if (await start.isVisible().catch(() => false)) { await start.click().catch(() => {}); console.log('[perf] legacy start clicked'); }
    else console.log('[perf] legacy start not visible');
    await page.mouse.move(W / 2, H / 2);
    await page.waitForFunction(() => {
      try {
        const m = window.Module;
        const camera = JSON.parse(m.UTF8ToString(m._dune_web_camera_debug()));
        return camera.map === 1;
      } catch { return false; }
    }, null, { timeout: TIMEOUT, polling: 250 });
    console.log('[perf] legacy map ready');
    return;
  }
  const url = `${args.serverUrl}${args.legacy ? '?qa=1' : '?tapstart=0'}`;
  console.log(`[perf] goto ${url}`);
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  console.log('[perf] goto done');
  if (args.legacy) {
    const start = page.locator('#start');
    if (await start.isVisible().catch(() => false)) {
      await start.click({ timeout: 5000 }).catch(() => {});
    }
    await page.waitForFunction(() => document.querySelector('#new-campaign'), null, { timeout: TIMEOUT });
    return;
  }
  console.log('[perf] waiting for picker/ready');
  await page.waitForFunction(() => document.querySelector('#byop-rom') || window.__BYOP_READY__ === true, null, { timeout: TIMEOUT });
  const hasPicker = await page.locator('#byop-rom').count();
  console.log(`[perf] picker=${hasPicker}`);
  if (hasPicker) {
    console.log(`[perf] uploading ROM ${ROM}`);
    await page.setInputFiles('#byop-rom', ROM);
  }
  console.log('[perf] waiting for __BYOP_READY__');
  await page.waitForFunction(() => window.__BYOP_READY__ === true, null, { timeout: TIMEOUT, polling: 1000 });
  console.log('[perf] __BYOP_READY__');
}

async function waitHome(page) {
  console.log('[perf] waiting for home');
  await page.waitForFunction(() => {
    const button = document.querySelector('#new-campaign');
    return !!button && button.getBoundingClientRect().width > 0;
  }, null, { timeout: 120000, polling: 250 });
  console.log('[perf] home ready');
  await page.waitForTimeout(2000);
}

async function waitMap(page, args) {
  console.log('[perf] waiting for mission map');
  if (args.legacyMap) {
    await page.waitForFunction(() => {
      try {
        const m = window.Module;
        const camera = JSON.parse(m.UTF8ToString(m._dune_web_camera_debug()));
        return camera.map === 1;
      } catch { return false; }
    }, null, { timeout: 120000, polling: 250 });
    await page.waitForTimeout(1500);
    console.log('[perf] legacy map ready');
    return;
  }
  await page.waitForFunction(() => {
    const ui = window.__DUNE_UI__;
    const host = window.__DUNE_HOST;
    return ui?.view === 'native' && ui?.state?.scene === 'map'
      && (!host || host.presentation === 'expanded');
  }, null, { timeout: 120000, polling: 250 });
  await page.waitForTimeout(1500);
  console.log('[perf] mission map ready');
}

async function reachMission(page, args) {
  console.log('[perf] reaching mission');
  await page.evaluate(() => document.getElementById('new-campaign')?.click());
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('house-1')?.click());
  await page.waitForTimeout(900);
  await page.evaluate(() => document.getElementById('mission-1')?.click());
  await page.waitForTimeout(900);
  const confirm = page.locator('#native-confirmation .confirmation-actions button').first();
  if (await confirm.count()) await confirm.click().catch(() => {});
  await page.waitForTimeout(2500);
  for (let i = 0; i < 40; i += 1) {
    if (await page.locator('#native-yes').count()) break;
    await page.mouse.click(W / 2, H * 0.55);
    await page.waitForTimeout(600);
  }
  await page.click('#native-yes').catch(() => {});
  await waitMap(page, args);
}

/* -------------------------------------------------------------- measure -- */

async function cameraState(page, args) {
  return page.evaluate((legacy) => {
    try {
      if (legacy) {
        const m = window.Module;
        return JSON.parse(m.UTF8ToString(m._dune_web_camera_debug()));
      }
      return window.__DUNE_HOST?.cameraDebug?.() || null;
    } catch { return null; }
  }, !!args.legacy);
}

function scenarioSeconds(name, args) {
  if (args.seconds) return Math.max(2, args.seconds);
  if (name === 'home') return 10;
  if (name === 'map-pan') return 12;
  return 15;
}

async function runScenario(page, cdp, name, args) {
  const seconds = scenarioSeconds(name, args);
  const cameraBefore = await cameraState(page, args);
  await page.evaluate(() => window.__PERF_START__?.());
  const before = await readMetrics(cdp);
  await startProfiler(cdp);

  if (name === 'map-pan') {
    const cx = W / 2;
    const cy = H / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    const started = Date.now();
    let tick = 0;
    while (Date.now() - started < seconds * 1000) {
      tick += 1;
      const x = cx + Math.sin(tick / 8) * W * 0.28;
      const y = cy + Math.cos(tick / 11) * H * 0.18;
      await page.mouse.move(x, y);
      await page.waitForTimeout(50);
    }
    await page.mouse.up();
  } else {
    await page.waitForTimeout(seconds * 1000);
  }

  const profile = await stopProfiler(cdp);
  const after = await readMetrics(cdp);
  const cameraAfter = await cameraState(page, args);
  const sample = await page.evaluate(() => window.__PERF_STOP__());
  const startMs = before._elapsedMs;
  const endMs = after._elapsedMs;
  const wallMs = Math.max(1, endMs - startMs);
  const intervals = sample.raf || [];
  const longtasks = sample.longtasks || [];
  return {
    name,
    seconds,
    wallMs,
    cdp: measureCdp(before, after, wallMs),
    raf: {
      frames: intervals.length,
      fps: intervals.length ? (intervals.length * 1000) / Math.max(1, sum(intervals)) : 0,
      p50: median(intervals),
      p95: percentile(intervals, 95),
      max: intervals.length ? Math.max(...intervals) : 0,
      dropped: intervals.filter((value) => value > 25).length,
    },
    longtasks: {
      count: longtasks.length,
      totalMs: sum(longtasks),
      maxMs: longtasks.length ? Math.max(...longtasks) : 0,
    },
    host: sample.host,
    camera: { before: cameraBefore, after: cameraAfter },
    audio: sample.audio,
    canvas: sample.canvasInfo,
    scene: sample.scene,
    view: sample.view,
    presentationCalls: sample.calls || {},
    presentationMs: sample.durations || {},
    copiedBytes: sample.canvas || {},
    profile: summarizeProfile(profile),
    rawProfile: profile,
  };
}

/* --------------------------------------------------------------- session -- */

async function runSession(page, cdp, args) {
  await loadApp(page, args);
  const results = [];
  if (args.legacyMap) {
    await installCollectors(page);
    await page.waitForTimeout(1500);
    for (const name of args.scenarios) {
      if (name === 'map-idle') results.push(await runScenario(page, cdp, name, args));
      if (name === 'map-pan') results.push(await runScenario(page, cdp, name, args));
    }
    return results;
  }
  await waitHome(page);
  await installCollectors(page);
  await page.waitForTimeout(1500);
  if (args.scenarios.includes('home')) {
    results.push(await runScenario(page, cdp, 'home', args));
  }
  const mapNeeded = args.scenarios.some((name) => name.startsWith('map'));
  if (mapNeeded) {
    await reachMission(page, args);
    await waitMap(page, args);
    for (const name of args.scenarios) {
      if (name === 'map-idle') results.push(await runScenario(page, cdp, name, args));
      if (name === 'map-pan') results.push(await runScenario(page, cdp, name, args));
      if (name === 'map-audio-off') {
        await page.evaluate(() => window.__DUNE_HOST?.audio?.disable?.());
        await page.waitForTimeout(500);
        results.push(await runScenario(page, cdp, name, args));
      }
    }
  }
  return results;
}

function aggregate(runs) {
  const byName = new Map();
  for (const run of runs) {
    for (const scenario of run.scenarios) {
      if (!byName.has(scenario.name)) byName.set(scenario.name, []);
      byName.get(scenario.name).push(scenario);
    }
  }
  const out = {};
  for (const [name, list] of byName) {
    out[name] = {
      runs: list.length,
      duty: median(list.map((s) => s.cdp.duty)),
      taskMs: median(list.map((s) => s.cdp.taskMs)),
      scriptMs: median(list.map((s) => s.cdp.scriptMs)),
      fps: median(list.map((s) => s.raf.fps)),
      p95: median(list.map((s) => s.raf.p95)),
      maxFrame: median(list.map((s) => s.raf.max)),
      longTasks: median(list.map((s) => s.longtasks.totalMs)),
      expandedCalls: median(list.map((s) => s.presentationCalls.drawExpandedFrame || 0)),
      expandedMs: median(list.map((s) => s.presentationMs.drawExpandedFrame || 0)),
      expandedFrameMs: median(list.map((s) => s.presentationMs.expandedFrame || 0)),
      hudFrameMs: median(list.map((s) => s.presentationMs.expandedHudFrame || 0)),
      drawFrameMs: median(list.map((s) => s.presentationMs.drawFrame || 0)),
      audioPumpMs: median(list.map((s) => s.presentationMs.audioPump || 0)),
      putImageDataBytes: median(list.map((s) => s.copiedBytes.putImageData || 0)),
      drawImagePixels: median(list.map((s) => s.copiedBytes.drawImage || 0)),
      underruns: median(list.map((s) => s.audio?.underruns || 0)),
    };
  }
  return out;
}

function writeReport(runDir, args, runs, aggregateData, env) {
  const reportRuns = runs.map((run) => ({
    ...run,
    scenarios: run.scenarios.map(({ rawProfile, ...scenario }) => scenario),
  }));
  const report = {
    label: args.label,
    legacy: !!args.legacy,
    created: new Date().toISOString(),
    env,
    runs: reportRuns,
    aggregate: aggregateData,
  };
  fs.writeFileSync(path.join(runDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  const lines = [];
  lines.push(`# Dune perf — ${args.label}${args.legacy ? ' (old reference)' : ''}`);
  lines.push('');
  lines.push(`- Created: ${report.created}`);
  lines.push(`- URL: ${env.url}`);
  lines.push(`- Commit: ${env.commit}`);
  lines.push(`- Runtime: ${env.runtimeSha}`);
  lines.push(`- Viewport: ${env.viewport}, DPR ${env.dpr}, CPU throttle ${env.throttle}×`);
  lines.push(`- Runs: ${runs.length}`);
  lines.push('');
  lines.push('| Scenario | duty | fps | p95 ms | long tasks ms | expanded/s | expanded ms | HUD ms | drawFrame ms | audio ms | putImage MB | draw MP/s | underruns |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [name, s] of Object.entries(aggregateData)) {
    const duration = runs.flatMap((r) => r.scenarios).find((x) => x.name === name)?.seconds || 1;
    const drawMPs = duration > 0 ? (s.drawImagePixels / duration / 1e6).toFixed(1) : '0.0';
    lines.push(`| ${name} | ${s.duty.toFixed(3)} | ${s.fps.toFixed(1)} | ${s.p95.toFixed(2)} | ${s.longTasks.toFixed(1)} | ${(s.expandedCalls / duration).toFixed(1)} | ${s.expandedMs.toFixed(1)} | ${s.hudFrameMs.toFixed(1)} | ${s.drawFrameMs.toFixed(1)} | ${s.audioPumpMs.toFixed(1)} | ${(s.putImageDataBytes / 1e6).toFixed(1)} | ${drawMPs} | ${s.underruns} |`);
  }
  lines.push('');
  const top = runs[0]?.scenarios?.[0]?.profile || [];
  if (top.length) {
    lines.push('## Top CPU profile frames (first scenario)');
    lines.push('');
    for (const row of top.slice(0, 15)) lines.push(`- ${row.samples} — ${row.key}`);
    lines.push('');
  }
  lines.push('Raw runs and profiles are in `report.json` / `profile.json`.');
  fs.writeFileSync(path.join(runDir, 'REPORT.md'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(runDir, 'profile.json'), `${JSON.stringify(runs.map((r) => r.scenarios.map((s) => s.rawProfile || null)), null, 2)}\n`);
}

/* ------------------------------------------------------------------ main -- */

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) { usage(); return; }
  if (!args.legacy && (!ROM || !fs.existsSync(ROM))) {
    throw new Error(`ROM missing: ${ROM} (set DUNE_ROM or place the pinned USA ROM at .local/wasm-z80/http/rom.gen)`);
  }
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found: ${CHROME}`);
  const server = await startServer(args);
  args.serverUrl = server.url;
  args.legacyMap = !!args.legacy && args.scenarios.some((name) => name.startsWith('map'));
  const runId = makeRunId(args.label);
  const runDir = path.join(ROOT, 'test-results', 'perf', runId);
  fs.mkdirSync(path.join(runDir, 'screens'), { recursive: true });
  const profileDir = path.join(ROOT, 'test-results', 'perf', 'profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const launchArgs = ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'];
  const contextOptions = {
    viewport: { width: W, height: H },
    deviceScaleFactor: DPR,
    isMobile: true,
    hasTouch: true,
    locale: 'ru-RU',
    serviceWorkers: 'block',
  };
  let browser = null;
  let context;
  if (args.legacy) {
    // The legacy reference does not use the BYOP core cache; a normal browser
    // context is more reliable than a persistent profile for it.
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: !args.headed,
      args: launchArgs,
    });
    context = await browser.newContext(contextOptions);
  } else {
    context = await chromium.launchPersistentContext(profileDir, {
      executablePath: CHROME,
      headless: !args.headed,
      args: launchArgs,
      ...contextOptions,
    });
  }
  const page = context.pages()[0] || await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => { errors.push(`pageerror: ${error.message}`); if (process.env.PERF_DEBUG) console.log('[pageerror]', error.message); });
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
    if (process.env.PERF_DEBUG) console.log(`[console.${message.type()}]`, message.text());
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  if (args.throttle !== 0) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: args.throttle || 4 });
  }

  if (args.captureState) {
    try {
      await loadApp(page, args);
      await waitHome(page);
      await reachMission(page, args);
      await waitMap(page, args);
      const bytes = await page.evaluate(() => Array.from(window.__DUNE_HOST.saveState()));
      fs.writeFileSync(path.resolve(args.captureState), Buffer.from(bytes));
      console.log(`[perf] captured ${bytes.length} bytes -> ${path.resolve(args.captureState)}`);
    } finally {
      await Promise.race([context.close().catch(() => {}), sleep(5000)]);
      if (browser) await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
      await server.stop();
    }
    process.exit(0);
  }

  const allRuns = [];
  let failure = null;
  try {
    for (let repeat = 0; repeat < args.repeat; repeat += 1) {
      console.log(`[perf] ${args.label} run ${repeat + 1}/${args.repeat}`);
      await page.goto('about:blank');
      console.log('[perf] loading app');
      const scenarios = await runSession(page, cdp, args);
      for (const scenario of scenarios) {
        const shot = path.join(runDir, 'screens', `${repeat + 1}-${scenario.name}.png`);
        await page.screenshot({ path: shot }).catch(() => {});
        scenario.screenshot = path.relative(ROOT, shot);
      }
      allRuns.push({ repeat: repeat + 1, scenarios });
      console.log(`[perf] run ${repeat + 1}: ${scenarios.map((s) => `${s.name} duty=${(s.cdp.duty * 100).toFixed(1)}%`).join(', ')}`);
    }
  } catch (error) {
    failure = error;
  } finally {
    const rawProfiles = [];
    for (const run of allRuns) {
      for (const scenario of run.scenarios) rawProfiles.push(scenario.rawProfile || null);
    }
    const aggregateData = aggregate(allRuns);
    const env = {
      url: server.url,
      legacy: !!args.legacy,
      commit: execText('git', ['rev-parse', 'HEAD']),
      runtimeSha: sha256(path.join(ROOT, 'web/runtime/runtime.wasm')),
      buildStamp: readBuildStamp(),
      viewport: `${W}x${H}`,
      dpr: DPR,
      throttle: args.throttle ?? 4,
      chrome: execText(CHROME, ['--version']),
      node: process.version,
      errors,
    };
    writeReport(runDir, args, allRuns, aggregateData, env);
    console.log(`[perf] report: ${path.relative(ROOT, runDir)}/REPORT.md`);
    await Promise.race([context.close().catch(() => {}), sleep(5000)]);
    if (browser) await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
    await server.stop();
  }
  if (failure) throw failure;
  // A persistent Chromium profile can keep the Node process alive after
  // close on macOS; the report is already written, so exit deterministically.
  process.exit(0);
}

function execText(command, args) {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    return (result.stdout || '').trim();
  } catch { return ''; }
}

function sha256(file) {
  if (!fs.existsSync(file)) return '';
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch { return ''; }
}

function readBuildStamp() {
  try {
    const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
    return /name="dune-build" content="([^"]+)"/.exec(html)?.[1] || '';
  } catch { return ''; }
}

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

main().catch((error) => {
  console.error(`[perf] FAILED: ${error.stack || error}`);
  process.exitCode = 1;
});
