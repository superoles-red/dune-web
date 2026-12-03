// Regression: a warm start of the installed shell must not wait for the network.
// With the old service worker (network-first for index.html and every shell
// module) a slow link — e.g. a VPN — delayed the first paint by 6+ seconds even
// though all files were already cached. The worker now pre-caches the stamped
// shell and serves it cache-first; the update installs in the background and
// applies on the next cold launch.
//
// The test runs a local static server whose response delay can be switched on;
// it loads the page once normally (SW install + shell pre-cache), then reloads
// with a 1.5 s delay per request and expects the cached shell to start fast.
//
//   node tests/browser/startup-latency.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEB = path.join(ROOT, 'web');
const OUT = path.join(ROOT, 'test-results', 'startup-latency');
const PORT = Number(process.env.STARTUP_PORT || 4628);
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DELAY_MS = 1500;
const FAST_LIMIT_MS = 3000;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (message) => { problems.push(message); console.log('STARTUP-LATENCY PROBLEM: ' + message); };

const TYPES = {
  '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.wasm': 'application/wasm', '.zip': 'application/zip',
};
let delayMs = 0;
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  let file = path.join(WEB, decodeURIComponent(url.pathname));
  if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
  let body;
  try { body = fs.readFileSync(file); } catch { response.writeHead(404); response.end('not found'); return; }
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  setTimeout(() => {
    response.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    response.end(body);
  }, delayMs);
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
const URL_BASE = `http://127.0.0.1:${PORT}/`;
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // First load: install the service worker and let it pre-cache the shell.
  await page.goto(URL_BASE, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForSelector('#byop-launch', { state: 'attached', timeout: 120000 });
  const sw = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    const counts = {};
    for (const key of keys) counts[key] = (await (await caches.open(key)).keys()).length;
    return { active: !!registration.active, controlled: !!navigator.serviceWorker.controller, counts };
  });
  console.log('sw:', JSON.stringify(sw));
  if (!sw.active) note('service worker did not activate');
  // The page asks the worker to pre-cache the shell in the background; wait for
  // that cache to fill before simulating the warm start.
  let shellEntries = 0;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    shellEntries = await page.evaluate(async () => {
      const keys = await caches.keys();
      let total = 0;
      for (const key of keys) if (!key.includes('-assets')) total += (await (await caches.open(key)).keys()).length;
      return total;
    });
    if (shellEntries >= 60) break;
    await page.waitForTimeout(250);
  }
  console.log('shell cache entries:', shellEntries);
  if (shellEntries < 20) note(`the pre-cached shell is too small: ${shellEntries} entries`);
  // Warm start over a slow link: the cached shell must start without waiting.
  delayMs = DELAY_MS;
  const startedAt = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
  const domContentLoadedMs = Date.now() - startedAt;
  await page.waitForSelector('#byop-launch', { state: 'attached', timeout: 120000 });
  const pickerMs = Date.now() - startedAt;
  const navigation = await page.evaluate(() => {
    const entry = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource');
    return {
      domContentLoaded: Math.round(entry.domContentLoadedEventEnd),
      load: Math.round(entry.loadEventEnd),
      transferSize: entry.transferSize,
      resourceCount: resources.length,
      slowResources: resources.filter((item) => item.duration > 100).length,
    };
  });
  console.log('warm start:', JSON.stringify({ domContentLoadedMs, pickerMs, navigation }));
  if (navigation.slowResources > 0) note(`${navigation.slowResources} shell resources still went to the network on a warm start`);
  if (domContentLoadedMs > FAST_LIMIT_MS) note(`warm start waited ${domContentLoadedMs} ms for the network (limit ${FAST_LIMIT_MS} ms, per-request delay ${DELAY_MS} ms)`);
  if (pickerMs > FAST_LIMIT_MS + 1000) note(`the ROM picker appeared after ${pickerMs} ms (limit ${FAST_LIMIT_MS + 1000} ms)`);
  const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
  if (!controlled) note('the warm start was not controlled by the service worker');
  await page.screenshot({ path: path.join(OUT, '01-warm-start.png') });
  if (errors.length) note(`console errors: ${errors.slice(0, 3).join(' | ')}`);
  const report = { ok: problems.length === 0, problems, delayMs: DELAY_MS, sw, shellEntries, domContentLoadedMs, pickerMs, navigation, errors };
  fs.writeFileSync(path.join(OUT, 'startup-latency.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: report.ok, problems, screenshots: fs.readdirSync(OUT).filter((name) => name.endsWith('.png')) }, null, 2));
  console.log(problems.length ? 'STARTUP-LATENCY FAILED' : 'STARTUP-LATENCY OK');
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error('STARTUP-LATENCY FAILED', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
