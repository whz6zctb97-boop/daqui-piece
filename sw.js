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

const SW_VERSION = '2026.12.31.34';
const CACHE_NAME = 'daquipiece-shell-' + SW_VERSION;
const IMAGE_CACHE = 'daquipiece-images-v1';
const API_CACHE = 'daquipiece-api-v1';
const DATA_CACHE = 'daquipiece-data-v1';
const KEEP_CACHES = new Set([CACHE_NAME, IMAGE_CACHE, API_CACHE, DATA_CACHE]);
const INDEX_URL = new URL('./index.html', self.registration.scope).href;
const SNAPSHOT_URL = new URL('./cardmochi-snapshot.json', self.registration.scope).href;
const LATEST_REEL_URL = new URL('./latest-reel.json', self.registration.scope).href;
const LATEST_REEL_COVER_URL = new URL('./latest-reel-cover.jpg', self.registration.scope).href;
const CURATED_DATA_URL = new URL('./curated-data.json', self.registration.scope).href;
const SHELL_ASSETS = [
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './partodaqui-profile.jpg'
];
const SHELL_URLS = new Set(
  ['./index.html', './cardmochi-snapshot.json', './latest-reel.json', './latest-reel-cover.jpg', './curated-data.json', ...SHELL_ASSETS]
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
      SHELL_ASSETS.map((path) => cache.add(new Request(path, { cache: 'reload' })))
    );
    /* Dati aggiornabili: vanno nella cache dati, la stessa che networkFirst
     * consulta offline (prima finivano nella shell e offline non si
     * ritrovavano). Lo snapshot CardMochi resta pigro: 2 MB solo per JA. */
    const dataCache = await caches.open(DATA_CACHE);
    await Promise.allSettled(
      ['./latest-reel.json', './latest-reel-cover.jpg', './curated-data.json']
        .map(async (path) => {
          const response = await fetch(path, { cache: 'reload', credentials: 'same-origin' });
          if (response && response.ok) {
            await dataCache.put(new URL(path, self.registration.scope).href, response);
          }
        })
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
            !KEEP_CACHES.has(name))
          .map((name) => caches.delete(name))
      ))
      .then(async () => { const images = await caches.open(IMAGE_CACHE); await trimRuntimeCache(images, 300); const api = await caches.open(API_CACHE); await trimRuntimeCache(api, 90); })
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
    '<body style="margin:0;background:#000000;color:#f7f7fa;' +
    'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;' +
    'display:grid;place-items:center;min-height:100dvh;text-align:center;padding:24px">' +
    '<main><div style="font-size:44px">🏴‍☠️</div>' +
    '<h1 style="font-size:22px">Sei offline · You are offline</h1>' +
    '<p style="color:#a9bcd4;line-height:1.55">DaQuiPiece non è ancora stata ' +
    'salvata su questo dispositivo. Riconnettiti e aprila una volta: poi ' +
    'l’app e i dati salvati si apriranno anche offline.</p>' +
    '<p style="color:#a9bcd4;line-height:1.55">DaQuiPiece has not been saved ' +
    'on this device yet. Reconnect and open it once: then the app and your ' +
    'saved data will also open offline.</p>' +
    '<p style="color:#a9bcd4;line-height:1.55">DaQuiPieceはまだこの端末に保存されていません。' +
    '接続して一度開くと、次回からオフラインでも開けます。</p>' +
    '<p style="color:#a9bcd4;line-height:1.55">DaQuiPiece 尚未保存在此设备上。' +
    '请联网打开一次，之后离线也能打开。</p></main></body></html>',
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

/* Manifest e icone: cache-first nella shell versionata; si aggiornano con la nuova versione. */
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

/* Dati aggiornabili senza nuova versione: rete prima con timeout breve,
 * cache dedicata come fallback offline. Così snapshot, Reel e dati curati
 * nuovi arrivano alla prima apertura utile, senza reinstallare. */
async function networkFirst(request, keyUrl, event, timeoutMs = 3500) {
  const cache = await caches.open(DATA_CACHE);
  const cached = await cache.match(keyUrl);
  const network = (async () => {
    const response = await fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' });
    if (response && response.ok) await cache.put(keyUrl, response.clone()).catch(() => {});
    return response;
  })();
  if (!cached) {
    try { return await network; } catch (error) { return Response.error(); }
  }
  /* Con una copia in cache non si aspetta oltre il timeout su rete lenta:
   * si risponde con la copia e il download continua dietro le quinte,
   * aggiornando la cache per la prossima apertura (prima l'abort lo
   * uccideva e su rete lenta la cache non si aggiornava mai). */
  event.waitUntil(network.catch(() => {}));
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    const response = await Promise.race([network, slow]);
    if (response && response.ok) return response;
    return cached;
  } catch (error) {
    return cached;
  } finally { clearTimeout(timer); }
}
async function handleSnapshot(request, event) { return networkFirst(request, SNAPSHOT_URL, event, 5000); }
async function handleLatestReel(request, keyUrl, event) { return networkFirst(request, keyUrl, event, 3500); }

async function trimRuntimeCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(keys.slice(0, keys.length - maxEntries).map((key) => cache.delete(key)));
}

/* Immagini pubbliche (artwork carte): cache-first senza rivalidazione a
 * ogni vista — prima ogni immagine in cache generava comunque una fetch,
 * vanificando la cache. L'artwork a un URL non cambia; il limite di 300
 * voci fa ruotare le più vecchie. */
async function handlePublicImage(request, event) {
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    const shouldTrim = (++runtimePuts % 10 === 0);
    event.waitUntil(
      cache.put(request, response.clone())
        .then(() => shouldTrim ? trimRuntimeCache(cache, 300) : null)
        .catch(() => {})
    );
  }
  return response;
}

function markStale(response) {
  const headers = new Headers(response.headers);
  headers.set('x-dp-stale', '1');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
/* API pubbliche catalogo/cambio: rete prima, copia marcata stale come fallback. */
async function handlePublicApi(request, event) {
  const cache = await caches.open(API_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const shouldTrim = (++runtimePuts % 10 === 0);
      event.waitUntil(
        cache.put(request, response.clone())
          .then(() => shouldTrim ? trimRuntimeCache(cache, 90) : null)
          .catch(() => {})
      );
    }
    if (!response.ok) { const stale = await cache.match(request); return stale ? markStale(stale) : response; }
    return response;
  } catch (error) {
    const stale = await cache.match(request);
    return stale ? markStale(stale) : Response.error();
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
  if (url.pathname.includes('/sealed-img/')) {
    /* Immagini ufficiali prodotti sigillati incluse nell'app (.29):
       cache-first nella cache immagini, niente precache di tutte. */
    event.respondWith(handlePublicImage(request, event));
  } else if (cleanUrl === CURATED_DATA_URL) {
    event.respondWith(networkFirst(request, CURATED_DATA_URL, event, 3500));
  } else if (cleanUrl === LATEST_REEL_URL || cleanUrl === LATEST_REEL_COVER_URL) {
    event.respondWith(handleLatestReel(request, cleanUrl, event));
  } else if (cleanUrl === SNAPSHOT_URL) {
    event.respondWith(handleSnapshot(request, event));
  } else if (SHELL_URLS.has(cleanUrl) && cleanUrl !== INDEX_URL) {
    event.respondWith(handleShellAsset(request, event));
  }
});
