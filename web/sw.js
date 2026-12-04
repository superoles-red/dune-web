/* Dune BYOP (legacy frontend) — offline shell worker.
 *
 * The page is the original Dune Sega Web frontend; the ROM is a local File and
 * the generated game.wasm lives in OPFS, so neither is fetched here. This worker
 * only makes the wrapper/runtime/Pyodide and the original art available offline
 * after the first visit. The shell (index + import-stamped modules/CSS) is
 * pre-cached during install and served cache-first, so a warm start never waits
 * for a slow network (VPN). A new deploy installs a NEW worker; it activates
 * only after the old app closes, so a running page and its cached shell are
 * always one build (the old network-first strategy made every launch wait for
 * the network and could mix builds).
 */
const VERSION = 'dune-byop-517e849c8337';
const SHELL_CACHE = VERSION;
const ASSET_CACHE = VERSION + '-assets';
const IMMUTABLE_PREFIXES = [
  './runtime/runtime.wasm',
  './py-package.zip',
  './vendor/pyodide/',
];
const SHELL_PATH = /(?:^|\/)(?:index\.html|byop-boot\.mjs|shell\.js|entry\.js|[^/]+\.mjs|[^/]+\.js|[^/]+\.css|app\.webmanifest|sw\.js)$/;

const shellAssets = async () => {
  const urls = new Set(['./', './index.html', './app.webmanifest']);
  try {
    const response = await fetch('./shell-assets.json', { cache: 'reload' });
    if (response.ok) {
      const data = await response.json();
      for (const url of Array.isArray(data.assets) ? data.assets : []) {
        if (typeof url === 'string' && url.startsWith('./')) urls.add(url);
      }
    }
  } catch { /* a dev checkout without the generated list still gets the base shell */ }
  return [...urls];
};

/* Pre-cache the whole shell in the background (triggered by the page after the
 * worker is active). It runs outside the install event: a slow or stuck request
 * then can never keep the worker in "installing" and block updates. The first
 * page load already requested most of these files; this fills the cache for the
 * next warm start. */
const precacheShell = async () => {
  const cache = await caches.open(SHELL_CACHE);
  const assets = await shellAssets();
  const fetchWithTimeout = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      return await fetch(url, { cache: 'reload', signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };
  for (let index = 0; index < assets.length; index += 6) {
    const batch = assets.slice(index, index + 6);
    await Promise.all(batch.map(async (url) => {
      try {
        if (await cache.match(url)) return;
        const response = await fetchWithTimeout(url);
        if (response.ok) await cache.put(url, response);
      } catch { /* a missing optional asset must not abort the rest */ }
    }));
  }
};

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    for (const url of ['./', './index.html', './app.webmanifest']) {
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response.ok) await cache.put(url, response);
      } catch { /* first visit may be partially offline */ }
    }
    // Deliberately no skipWaiting(): the update activates only after the old app
    // closes, so the cached shell and the running page cannot mix builds.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== SHELL_CACHE && key !== ASSET_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'DUNE_PRECACHE') {
    event.waitUntil?.(precacheShell());
    return;
  }
  if (!event.data || event.data.type !== 'DUNE_PING') return;
  const payload = { type: 'DUNE_PONG', version: VERSION };
  // The page pings through a MessageChannel; reply on its port (event.source is
  // not guaranteed for service-worker MessageEvents, and a missed reply made the
  // page think its worker was stale, clearing caches and reloading).
  if (event.ports && event.ports[0]) event.ports[0].postMessage(payload);
  else event.source?.postMessage(payload);
});

/* Warm start: serve the cached shell immediately; the network is only used on
 * the very first visit (or when an asset is missing). Shell URLs are build-
 * stamped by tools/stamp_web.py, so a cached entry always belongs to one build. */
const cachedShell = async (request) => {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') cache.put(request, response.clone());
  return response;
};

const cachedNavigation = async (request) => {
  const cache = await caches.open(SHELL_CACHE);
  const cached = (await cache.match('./index.html')) || (await cache.match('./'));
  if (cached) return cached;
  return networkFirst(request);
};

const networkFirst = async (request) => {
  const cache = await caches.open(SHELL_CACHE);
  try {
    // bypass the HTTP cache (Pages serves max-age=600): a deploy must win
    const response = await fetch(request, { cache: 'no-store' });
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
  }
};

const cacheFirst = async (request, backgroundUpdate = true) => {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    if (backgroundUpdate) fetch(request).then((response) => { if (response.ok) cache.put(request, response); }).catch(() => {});
    return cached;
  }
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') cache.put(request, response.clone());
  return response;
};

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // The installed shell starts from cache; a new deploy arrives as a new
    // service worker and applies on the next launch.
    event.respondWith(cachedNavigation(request));
    return;
  }
  const relative = './' + url.pathname.replace(/^\/.*?(?:\/dune-web\/)?/, '').replace(/^\/+/, '');
  if (IMMUTABLE_PREFIXES.some((prefix) => relative.startsWith(prefix))) {
    event.respondWith(cacheFirst(request, false));
    return;
  }
  if (SHELL_PATH.test(url.pathname)) {
    event.respondWith(cachedShell(request));
    return;
  }
  event.respondWith(cacheFirst(request));
});
