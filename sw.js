/* DaQuiPiece — service worker (PWA)
 *
 * Aggiornamento come DaQuiDex:
 * - a ogni rilascio cambiano SW_VERSION, VERSION/meta in index.html e nome
 *   della cache shell;
 * - il nuovo worker si installa in attesa, senza interrompere chi usa l'app;
 * - la pagina lo rileva (updatefound/waiting), mostra un avviso discreto e
 *   invia SKIP_WAITING appena l'interfaccia è libera;
 * - in attivazione le vecchie cache DaQuiPiece vengono eliminate e
 *   clients.claim() passa il controllo alla nuova versione;
 * - la pagina ricarica una sola volta. localStorage (collezione, desideri,
 *   impostazioni) non è mai toccato: niente reinstallazione dalla Home.
 *
 * Cache:
 * - shell versionata per apertura immediata/offline;
 * - runtime separata e conservata tra versioni per immagini e dati pubblici;
 * - navigazioni e shell cache-first, aggiornate dal nuovo service worker;
 * - snapshot CardMochi stale-while-revalidate e API pubbliche network-first con fallback offline;
 * - solo GET; nessun dato personale viene intercettato o salvato.
 */
'use strict';

const SW_VERSION = '2026.12.27.19';
const CACHE_NAME = 'daquipiece-shell-' + SW_VERSION;
const RUNTIME_CACHE = 'daquipiece-runtime-v1';
const INDEX_URL = new URL('./index.html', self.registration.scope).href;
const SNAPSHOT_URL = new URL('./cardmochi-snapshot.json', self.registration.scope).href;
const LATEST_REEL_URL = new URL('./latest-reel.json', self.registration.scope).href;
const LATEST_REEL_COVER_URL = new URL('./latest-reel-cover.jpg', self.registration.scope).href;
const SHELL_ASSETS = [
  './manifest.webmanifest',
  './icon-192.png',
  './partodaqui-profile.jpg'
];
const SHELL_URLS = new Set(
  ['./index.html', './cardmochi-snapshot.json', './latest-reel.json', './latest-reel-cover.jpg', ...SHELL_ASSETS]
    .map((path) => new URL(path, self.registration.scope).href)
);
let runtimePuts = 0;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    /* L'index è indispensabile: se non si scarica, l'installazione fallisce
     * e verrà riprovata, invece di attivare una shell incompleta. */
    const indexResponse = await fetch('./index.html', { cache: 'reload', credentials: 'same-origin' });
    if (!indexResponse.ok) throw new Error('index_fetch_failed');
    const indexText = await indexResponse.clone().text();
    if (!indexText.includes('content="' + SW_VERSION + '"')) throw new Error('index_version_mismatch');
    await cache.put(INDEX_URL, indexResponse);
    await Promise.allSettled(
      ['./latest-reel.json', ...SHELL_ASSETS]
        .map((path) => cache.add(new Request(path, { cache: 'reload' })))
    );
    /* Niente skipWaiting forzato: la pagina decide il momento sicuro e
     * invia SKIP_WAITING. Al primo installo il worker si attiva comunque. */
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) =>
            name.startsWith('daquipiece-') &&
            name !== CACHE_NAME &&
            name !== RUNTIME_CACHE)
          .map((name) => caches.delete(name))
      ))
      .then(async () => { const runtime = await caches.open(RUNTIME_CACHE); await trimRuntimeCache(runtime, 240); })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ type: 'VERSION', version: SW_VERSION });
  }
});

function offlineFallback() {
  return new Response(
    '<!doctype html><html lang="it"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>DaQuiPiece — Offline</title></head>' +
    '<body style="margin:0;background:#05070d;color:#f7f7fa;' +
    'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;' +
    'display:grid;place-items:center;min-height:100dvh;text-align:center;padding:24px">' +
    '<main><div style="font-size:44px">🏴‍☠️</div>' +
    '<h1 style="font-size:22px">Sei offline</h1>' +
    '<p style="color:#aeb4c4;line-height:1.55">DaQuiPiece non è ancora stata ' +
    'salvata su questo dispositivo. Riconnettiti e aprila una volta: poi ' +
    'l’app e i dati salvati si apriranno anche offline.</p></main></body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

/* Apertura immediata dalla shell + rivalidazione in background. La nuova
 * versione vera arriva dal worker in attesa e dalla ricarica controllata. */
async function handleNavigation(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(INDEX_URL, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' });
    if (response && response.ok) {
      event.waitUntil(cache.put(INDEX_URL, response.clone()).catch(() => {}));
      return response;
    }
  } catch (error) {}
  return offlineFallback();
}

/* Manifest e icone: risposta immediata, aggiornamento dietro le quinte. */
async function handleShellAsset(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const keyUrl = new URL(request.url);
  keyUrl.search = '';
  const key = keyUrl.href;
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' });
  if (response && response.ok) event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
  return response;
}

/* Snapshot prezzi: stale-while-revalidate con rivalidazione max ogni 6 ore. */
async function handleSnapshot(request, event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(SNAPSHOT_URL);
  const cachedAt = cached ? Date.parse(cached.headers.get('date') || '') : NaN;
  if (cached && Number.isFinite(cachedAt) && Date.now() - cachedAt < 6 * 3600 * 1000) return cached;
  const network = fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then(async (response) => {
      if (response && response.ok) await cache.put(SNAPSHOT_URL, response.clone());
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  return (await network) || Response.error();
}

/* Ultimo Reel: rete prima, così JSON/copertina aggiornati dal cron
 * arrivano senza reinstallare l'app; cache solo come fallback offline. */
async function handleLatestReel(request, keyUrl, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(keyUrl);
  const network = fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then(async (response) => {
      if (response && response.ok) await cache.put(keyUrl, response.clone()).catch(() => {});
      return response;
    }).catch(() => null);
  if (cached) { if (event) event.waitUntil(network); return cached; }
  return (await network) || Response.error();
}

async function trimRuntimeCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(keys.slice(0, keys.length - maxEntries).map((key) => cache.delete(key)));
}

/* Immagini pubbliche: cache-first, con limite anti-crescita. */
async function handlePublicImage(request, event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    const shouldTrim = (++runtimePuts % 10 === 0);
    event.waitUntil(
      cache.put(request, response.clone())
        .then(() => shouldTrim ? trimRuntimeCache(cache, 240) : null)
        .catch(() => {})
    );
  }
  return response;
}

/* API pubbliche catalogo/cambio: rete prima, copia solo come fallback. */
async function handlePublicApi(request, event) {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const shouldTrim = (++runtimePuts % 10 === 0);
      event.waitUntil(
        cache.put(request, response.clone())
          .then(() => shouldTrim ? trimRuntimeCache(cache, 240) : null)
          .catch(() => {})
      );
    }
    if (!response.ok) return (await cache.match(request)) || response;
    return response;
  } catch (error) {
    return (await cache.match(request)) || Response.error();
  }
}

const PUBLIC_API_HOSTS = new Set([
  'optcgapi.com',
  'www.ecb.europa.eu',
  'valuuttakurssi.fi'
]);

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  if (url.origin !== self.location.origin) {
    if (request.destination === 'image') {
      event.respondWith(handlePublicImage(request, event));
    } else if (PUBLIC_API_HOSTS.has(url.hostname) || url.hostname.endsWith('.optcgapi.com')) {
      event.respondWith(handlePublicApi(request, event));
    }
    return;
  }

  if (request.mode === 'navigate') {
    const scopePath = new URL(self.registration.scope).pathname;
    if (url.pathname === scopePath || url.pathname === scopePath + 'index.html') {
      event.respondWith(handleNavigation(request, event));
    }
    return;
  }

  const cleanUrl = url.origin + url.pathname;
  if (cleanUrl === LATEST_REEL_URL || cleanUrl === LATEST_REEL_COVER_URL) {
    event.respondWith(handleLatestReel(request, cleanUrl, event));
  } else if (cleanUrl === SNAPSHOT_URL) {
    event.respondWith(handleSnapshot(request, event));
  } else if (SHELL_URLS.has(cleanUrl) && cleanUrl !== INDEX_URL) {
    event.respondWith(handleShellAsset(request, event));
  }
});
