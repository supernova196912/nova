var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};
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
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => Promise.all(SHELL_FILES.map((url) => cache.add(url).catch(() => void 0)))).catch(() => void 0)
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()).catch(() => void 0)
  );
});
function isStaticAsset(pathname) {
  return pathname === "/" || /\.(?:html|js|css|json|webmanifest|svg|png|jpg|jpeg|webp|ico|woff2?|txt|xml)$/i.test(pathname);
}
function shouldSkip(url) {
  const path = url.pathname;
  if (path.endsWith("/sw.js")) return true;
  if (path.startsWith("/api/") || path.startsWith("/v1/") || path.startsWith("/embed/") || path.startsWith("/p/")) return true;
  if (path.startsWith("/descargas/") || /\.apk$/i.test(path)) return true;
  return !isStaticAsset(path);
}
function storeResponse(cache, request, response) {
  return __async(this, null, function* () {
    if (!response || !response.ok || response.type !== "basic") return;
    try {
      yield cache.put(request, response.clone());
      const url = new URL(request.url);
      if (url.search) {
        const clean = new URL(url.href);
        clean.search = "";
        yield cache.put(clean.href, response.clone());
      }
    } catch (error) {
    }
  });
}
function fetchWithTimeout(request, ms) {
  return __async(this, null, function* () {
    if (typeof AbortController !== "function") return fetch(request);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch (error) {
      }
    }, ms);
    try {
      return yield fetch(request, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  });
}
function navigateNetworkFirst(event) {
  return __async(this, null, function* () {
    const cache = yield caches.open(SHELL_CACHE);
    try {
      const response = yield fetchWithTimeout(event.request, 3200);
      event.waitUntil(storeResponse(cache, event.request, response.clone()));
      return response;
    } catch (error) {
      const cached = (yield cache.match(event.request, { ignoreSearch: true })) || (yield cache.match("./index.html")) || (yield cache.match("./"));
      if (cached) return cached;
      throw error;
    }
  });
}
function assetCacheFirst(event) {
  return __async(this, null, function* () {
    const cache = yield caches.open(SHELL_CACHE);
    const request = event.request;
    const cached = yield cache.match(request);
    if (cached) {
      event.waitUntil(
        fetch(request).then((response) => storeResponse(cache, request, response)).catch(() => void 0)
      );
      return cached;
    }
    try {
      const response = yield fetch(request);
      event.waitUntil(storeResponse(cache, request, response.clone()));
      return response;
    } catch (error) {
      const fallback = yield cache.match(request, { ignoreSearch: true });
      if (fallback) return fallback;
      throw error;
    }
  });
}
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (shouldSkip(url)) return;
  if (request.mode === "navigate") {
    event.respondWith(navigateNetworkFirst(event));
    return;
  }
  event.respondWith(assetCacheFirst(event));
});
