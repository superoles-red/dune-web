// The UPDATE GAME button must force a real update when the deployed build
// differs, and tell the player when the installed build is already the latest
// (without reloading in a loop). BrowserFeatures is pure JS with injected
// browser objects, so this is a fast unit test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserFeatures } from '../../web/browser-features.mjs';

const META = (build) => `<meta name="dune-build" content="${build}">`;

function makeFeature({ currentBuild = 'aaaa1111', deployedHtml = '', fetchFails = false } = {}) {
  const calls = { replace: [], deletedCaches: [], unregistered: 0, workerUpdates: 0 };
  const doc = {
    querySelector: (selector) => (selector === 'meta[name="dune-build"]' ? { content: currentBuild } : null),
    addEventListener() {}, documentElement: {}, hidden: false, visibilityState: 'visible',
  };
  const win = {
    location: {
      href: 'https://example.test/dune-web/',
      replace: (url) => { calls.replace.push(url); },
      reload: () => { calls.replace.push('reload'); },
    },
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    fetch: async () => {
      if (fetchFails) throw new Error('offline');
      return { ok: true, text: async () => deployedHtml };
    },
    caches: {
      keys: async () => ['shell', 'assets'],
      delete: async (key) => { calls.deletedCaches.push(key); },
    },
  };
  const registration = {
    waiting: null,
    installing: null,
    update: async () => { calls.workerUpdates += 1; },
    unregister: async () => { calls.unregistered += 1; },
  };
  const nav = {
    userAgent: 'unit-test',
    onLine: true,
    serviceWorker: {
      getRegistrations: async () => [registration],
      getRegistration: async () => null,
      addEventListener() {},
      controller: null,
    },
  };
  return { feature: new BrowserFeatures({ win, doc, nav }), calls };
}

test('latest build: UPDATE GAME reports it instead of reloading', async () => {
  const { feature, calls } = makeFeature({ currentBuild: 'aaaa1111', deployedHtml: META('aaaa1111') });
  await feature.updateNow();
  assert.equal(feature.state.status, 'latest');
  assert.equal(calls.replace.length, 0, 'must not reload when already on the latest build');
  assert.equal(calls.deletedCaches.length, 0, 'must not wipe the offline copy for nothing');
  assert.equal(feature.lastUpdateCheck.updated, false);
});

test('latest build (automatic check) also does not reload', async () => {
  const { feature, calls } = makeFeature({ currentBuild: 'aaaa1111', deployedHtml: META('aaaa1111') });
  await feature.updateNow({ automatic: true });
  assert.equal(calls.replace.length, 0);
  assert.equal(feature.state.status, 'latest');
});

test('new deployed build: UPDATE GAME clears caches/workers and reloads with a cache-buster', async () => {
  const { feature, calls } = makeFeature({ currentBuild: 'aaaa1111', deployedHtml: META('bbbb2222') });
  await feature.updateNow();
  assert.equal(calls.replace.length, 1, 'must reload into the new build');
  const url = new URL(calls.replace[0]);
  assert.equal(url.searchParams.get('v'), 'bbbb2222');
  assert.deepEqual(calls.deletedCaches.sort(), ['assets', 'shell']);
  assert.equal(calls.unregistered, 1);
  assert.equal(feature.lastUpdateCheck.updated, true);
});

test('offline: UPDATE GAME still forces the service-worker update path', async () => {
  const { feature, calls } = makeFeature({ currentBuild: 'aaaa1111', fetchFails: true });
  await feature.updateNow();
  assert.equal(calls.replace.length, 1);
  assert.match(new URL(calls.replace[0]).searchParams.get('v') || '', /\d+/);
  assert.equal(calls.workerUpdates, 1);
});
