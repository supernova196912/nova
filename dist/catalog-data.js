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
(function() {
  "use strict";
  const MEMORY = /* @__PURE__ */ new Map();
  const PENDING = /* @__PURE__ */ new Map();
  const SESSION_PREFIX = "cinenova_tmdb_v3:";
  const SESSION_MAX_BYTES = 48e4;
  const MINUTE = 6e4;
  const HOUR = 60 * MINUTE;
  function ttlForPath(path) {
    const value = String(path || "").split("?")[0];
    if (/^\/trending\//.test(value)) return 30 * MINUTE;
    if (/^\/genre\//.test(value)) return 24 * HOUR;
    if (/^\/search\//.test(value)) return 10 * MINUTE;
    if (/^\/(movie|tv)\/\d+(?:\/season\/\d+)?\/?$/.test(value)) return 6 * HOUR;
    if (/^\/(movie|tv)\/\d+\/(credits|videos|recommendations|similar|watch\/providers|external_ids|keywords|release_dates|content_ratings)\/?$/.test(value)) return 6 * HOUR;
    return 1 * HOUR;
  }
  function memoryGet(key) {
    const entry = MEMORY.get(key);
    if (!entry) return null;
    if (entry.expires <= Date.now()) {
      MEMORY.delete(key);
      return null;
    }
    return entry.data;
  }
  function memorySet(key, data, ttl) {
    try {
      MEMORY.set(key, { data, expires: Date.now() + ttl });
    } catch (e) {
    }
  }
  function sessionGet(key) {
    try {
      const raw = sessionStorage.getItem(SESSION_PREFIX + key);
      if (!raw) return null;
      const entry = JSON.parse(raw);
      if (!entry || !entry.expires || entry.expires <= Date.now()) {
        sessionStorage.removeItem(SESSION_PREFIX + key);
        return null;
      }
      return entry.data;
    } catch (e) {
      return null;
    }
  }
  function sessionSet(key, data, ttl) {
    try {
      const raw = JSON.stringify({ expires: Date.now() + ttl, data });
      if (raw.length > SESSION_MAX_BYTES) return;
      sessionStorage.setItem(SESSION_PREFIX + key, raw);
    } catch (e) {
      try {
        Object.keys(sessionStorage).filter((k) => k.startsWith(SESSION_PREFIX)).forEach((k) => sessionStorage.removeItem(k));
      } catch (ignore) {
      }
    }
  }
  function fetchJSON(url, ttlMs) {
    const ttl = Number(ttlMs) || ttlForPath(new URL(url, location.href).pathname);
    const key = String(url);
    const cached = memoryGet(key);
    if (cached) return Promise.resolve(cached);
    const stored = sessionGet(key);
    if (stored) {
      memorySet(key, stored, ttl);
      return Promise.resolve(stored);
    }
    if (PENDING.has(key)) return PENDING.get(key);
    const request = fetch(url, { headers: { accept: "application/json" } }).then((response) => __async(null, null, function* () {
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = yield response.json();
      memorySet(key, data, ttl);
      sessionSet(key, data, ttl);
      return data;
    })).catch((error) => {
      MEMORY.delete(key);
      throw error;
    }).finally(() => {
      PENDING.delete(key);
    });
    PENDING.set(key, request);
    return request;
  }
  function clear() {
    MEMORY.clear();
    PENDING.clear();
    try {
      Object.keys(sessionStorage).filter((key) => key.startsWith(SESSION_PREFIX)).forEach((key) => sessionStorage.removeItem(key));
    } catch (e) {
    }
  }
  function slugify(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "titulo";
  }
  function numericId(value) {
    var _a;
    return ((_a = String(value || "").match(/^\d+/)) == null ? void 0 : _a[0]) || "";
  }
  function typeOf(item, fallback) {
    return (item == null ? void 0 : item.media_type) === "tv" || (item == null ? void 0 : item.media_type) === "movie" ? item.media_type : fallback || "movie";
  }
  function titleOf(item) {
    return (item == null ? void 0 : item.title) || (item == null ? void 0 : item.name) || "";
  }
  function yearOf(item) {
    return String((item == null ? void 0 : item.release_date) || (item == null ? void 0 : item.first_air_date) || "").slice(0, 4);
  }
  function isFutureRelease(item) {
    const raw = String((item == null ? void 0 : item.release_date) || (item == null ? void 0 : item.first_air_date) || "").slice(0, 10);
    if (!raw) return false;
    const now = /* @__PURE__ */ new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return raw > today;
  }
  function scoreOf(value) {
    return Number(value) > 0 ? Number(value).toFixed(1) : "N/A";
  }
  function image(path, size) {
    return path ? "https://image.tmdb.org/t/p/" + size + path : "";
  }
  function mediaHref(type, itemOrId, slugSource) {
    const mediaType = type === "tv" ? "tv" : "movie";
    const id = numericId(typeof itemOrId === "object" ? itemOrId == null ? void 0 : itemOrId.id : itemOrId);
    const title = slugSource || titleOf(itemOrId) || "";
    return `#/${mediaType === "tv" ? "serie" : "pelicula"}/${id}-${encodeURIComponent(slugify(title))}`;
  }
  function episodeHref(id, slug, season, episode) {
    const numeric = numericId(id);
    const cleanSlug = String(slug || "").replace(new RegExp(`^${numeric}-`), "");
    return `#/serie/${numeric}-${encodeURIComponent(slugify(cleanSlug))}/temporada-${Number(season) || 1}/episodio-${Number(episode) || 1}`;
  }
  window.CineNovaData = {
    ttlForPath,
    fetchJSON,
    clear,
    slugify,
    numericId,
    typeOf,
    titleOf,
    yearOf,
    isFutureRelease,
    scoreOf,
    image,
    mediaHref,
    episodeHref
  };
})();
