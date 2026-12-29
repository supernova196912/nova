/* Service Worker mínimo de NOVAPELIS: guarda el shell de la app para que la
 * interfaz y la página de Descargas abran también sin conexión (necesario para
 * reproducir las descargas offline del celular). Las APIs y el video online no
 * pasan por esta caché. */
const SHELL_CACHE = "novapelis-shell-v11";
const SHELL_FILES = [
  "./",
  "./index.html",
  "./app.js",
  "./app.css",
  "./cinenova-mobile-tv.css",
  "./components.js",
  "./genres.js",
  "./networks.js",
  "./catalog-data.js",
  "./vendor/hls.min.js",
  "./manifest.json",
  "./icons/logo-novapelis.png",
  "./icons/favicon-16.png",
  "./icons/favicon-32.png",
  "./icons/favicon-48.png",
  "./icons/cinenova-192.png",
  "./icons/cinenova-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(cache => Promise.all(SHELL_FILES.map(url => cache.add(url).catch(() => undefined))))
      .catch(() => undefined)
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== SHELL_CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
      .catch(() => undefined)
  );
});

function isStaticAsset(pathname) {
  return pathname === "/"
    || /\.(?:html|js|css|json|webmanifest|svg|png|jpg|jpeg|webp|ico|woff2?|txt|xml)$/i.test(pathname);
}

function shouldSkip(url) {
  const path = url.pathname;
  if (path.endsWith("/sw.js")) return true;
  if (path.startsWith("/api/") || path.startsWith("/v1/") || path.startsWith("/embed/") || path.startsWith("/p/")) return true;
  if (path.startsWith("/descargas/") || /\.apk$/i.test(path)) return true;
  return !isStaticAsset(path);
}

async function storeResponse(cache, request, response) {
  if (!response || !response.ok || response.type !== "basic") return;
  try {
    await cache.put(request, response.clone());
    const url = new URL(request.url);
    if (url.search) {
      const clean = new URL(url.href);
      clean.search = "";
      await cache.put(clean.href, response.clone());
    }
  } catch (error) {
    // Caché llena o no disponible: la respuesta de red igual se devuelve.
  }
}

async function fetchWithTimeout(request, ms) {
  if (typeof AbortController !== "function") return fetch(request);
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (error) {} }, ms);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function navigateNetworkFirst(event) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetchWithTimeout(event.request, 3200);
    event.waitUntil(storeResponse(cache, event.request, response.clone()));
    return response;
  } catch (error) {
    const cached = await cache.match(event.request, { ignoreSearch: true })
      || await cache.match("./index.html")
      || await cache.match("./");
    if (cached) return cached;
    throw error;
  }
}

async function assetCacheFirst(event) {
  const cache = await caches.open(SHELL_CACHE);
  const request = event.request;
  const cached = await cache.match(request);
  if (cached) {
    // Actualiza en segundo plano sin bloquear la apertura offline.
    event.waitUntil(
      fetch(request)
        .then(response => storeResponse(cache, request, response))
        .catch(() => undefined)
    );
    return cached;
  }
  try {
    const response = await fetch(request);
    event.waitUntil(storeResponse(cache, request, response.clone()));
    return response;
  } catch (error) {
    const fallback = await cache.match(request, { ignoreSearch: true });
    if (fallback) return fallback;
    throw error;
  }
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  let url;
  try { url = new URL(request.url); } catch (error) { return; }
  if (url.origin !== self.location.origin) return;
  if (shouldSkip(url)) return;
  if (request.mode === "navigate") {
    event.respondWith(navigateNetworkFirst(event));
    return;
  }
  event.respondWith(assetCacheFirst(event));
});
