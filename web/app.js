"use strict";
const CONFIG = { LANG: "es-MX", REGION: "AR" };

const IMG = "https://image.tmdb.org/t/p/";
const REGIONS = {AR:"Argentina",MX:"México",ES:"España",CL:"Chile",CO:"Colombia",PE:"Perú",UY:"Uruguay",PY:"Paraguay",VE:"Venezuela",EC:"Ecuador",US:"Estados Unidos"};
const CINE = window.CineNovaData || {};
const CATALOG_GENRES = window.CINENOVA_GENRES || { movie:{}, tv:{} };
const CATALOG_NETWORKS = window.CINENOVA_NETWORKS || { networks:{}, nameFor:() => "" };
const UI = window.CineNovaComponents || {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const store = {
  get(k, d){ try{ const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} },
  remove(k){ try{ localStorage.removeItem(k); }catch(e){} }
};
let API_BASE_URL = location.origin;
const VIDEO_GATEWAY_DEFAULT = "https://vg-core.novapelis.workers.dev";
const GATEWAY_URL_KEY = "cinenova_video_gateway_url";
const REMOTE_GATEWAY_CONFIG_KEY = "cinenova_remote_config_url";
const PLAYER_SOURCE_KEY = "cinenova_player_source";
const TV_PROFILE_KEY = "cinenova_tv_profile";
let VIDEO_GATEWAY_URL = VIDEO_GATEWAY_DEFAULT;
let REGION = CONFIG.REGION;
const GENRES = { movie:{}, tv:{} };
const ITEMS = new Map();          // datos mínimos para "Mi lista"
const cleanup = [];
let routeToken = 0;
let episodeRequestToken = 0;
// Compuerta de anuncios de prueba en ⬇ Descargar / ↻ Renovar:
// false = ejecuta la operación directo; true = vuelve a exigir /v1/stream/gate/*.
const ENABLE_DOWNLOAD_ADS = false;
const VAULT_MIN_FREE_BYTES = 500000000;
const GATE_DEVICE_ID_KEY = "cinenova_gate_device_id";
const ENTITLEMENT_KEY = "cinenova_entitlement";
let entitlement = store.get(ENTITLEMENT_KEY, null);
if (!entitlement || typeof entitlement !== "object" || !entitlement.token) entitlement = null;
function entitlementToken(){
  if (!entitlement) return "";
  if (Number(entitlement.expiresAt) > 0 && Date.now() > Number(entitlement.expiresAt)){ entitlement = null; store.remove(ENTITLEMENT_KEY); return ""; }
  return String(entitlement.token || "");
}
function entitlementTier(){ return entitlementToken() ? String(entitlement.tier || "free") : "free"; }
function isVipEntitlement(){ return entitlementTier() === "vip"; }
function isAdFreeEntitlement(){ const t = entitlementTier(); return t === "premium" || t === "vip"; }
async function verifyStoredEntitlement(){
  const token = entitlementToken(); if (!token) return;
  try {
    const base = String(VIDEO_GATEWAY_URL || VIDEO_GATEWAY_DEFAULT).replace(/\/+$/, "");
    const r = await fetch(base + "/v1/entitlement/verify", { method:"POST", headers:{ "content-type":"application/json", accept:"application/json" }, body: JSON.stringify({ token, deviceId: gateDeviceId() }) });
    const data = await r.json().catch(() => ({}));
    if (!data.ok){ entitlement = null; store.remove(ENTITLEMENT_KEY); }
    else {
      entitlement = { ...entitlement, tier: data.tier === "vip" ? "vip" : "premium", expiresAt: Number(data.expiresAt) || Number(entitlement.expiresAt) || 0 };
      store.set(ENTITLEMENT_KEY, entitlement);
    }
    updateDeviceMode();
  } catch(e){}
}
async function activateEntitlementCode(rawCode){
  const code = String(rawCode || "").trim();
  if (!code) return { ok:false, error:"Ingresá un código." };
  const base = String(VIDEO_GATEWAY_URL || VIDEO_GATEWAY_DEFAULT).replace(/\/+$/, "");
  try {
    const r = await fetch(base + "/v1/entitlement/redeem", { method:"POST", headers:{ "content-type":"application/json", accept:"application/json" }, body: JSON.stringify({ code, deviceId: gateDeviceId() }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok || !data.token){
      return { ok:false, error: r.status === 401 ? "Código inválido." : (r.status === 503 ? "El acceso premium no está configurado." : (data.error === "invalid_code" ? "Código inválido." : "No se pudo activar el código.")) };
    }
    const tier = data.tier === "vip" ? "vip" : "premium";
    entitlement = { tier, token: String(data.token), expiresAt: Number(data.expiresAt) || 0, deviceId: String(data.deviceId || gateDeviceId()) };
    store.set(ENTITLEMENT_KEY, entitlement);
    updateDeviceMode();
    return { ok:true, tier };
  } catch(e){ return { ok:false, error:"Sin conexión con el servidor. Intentá de nuevo." }; }
}
const RENEW_OFFLINE_MESSAGE = "Conéctate a internet unos segundos para ver 1 anuncio y habilitar la película por 24 horas más";
let offlineDownloads = [];
let releaseGateBusy = false;
let downloadTicker = 0;
// Ningún embed puede abrir pestañas ni robar el foco de la ventana principal.
const nativeWindowOpen = typeof window.open === "function" ? window.open.bind(window) : null;
try {
  Object.defineProperty(window, "open", { configurable: false, writable: false, value: () => null });
} catch(e) { try { window.open = () => null; } catch(e2) {} }
window.addEventListener("blur", () => { setTimeout(() => { try { window.focus(); } catch(e) {} }, 30); });
function configurePlayerHlsBuffer(){
  const apply = Hls => {
    if (!Hls) return Hls;
    const config = Hls.DefaultConfig || {};
    config.maxBufferLength = 300;
    config.maxMaxBufferLength = 600;
    config.maxBufferSize = 120 * 1024 * 1024;
    Hls.DefaultConfig = config;
    return Hls;
  };
  if (window.Hls) apply(window.Hls);
  try {
    let value = window.Hls;
    Object.defineProperty(window, "Hls", { configurable: true, get: () => value, set: next => { value = apply(next); } });
  } catch(e) {}
}
configurePlayerHlsBuffer();
const app = $("#app");
const KIDS_MODE_KEY = "cinenova-kids-mode";
const KIDS_PIN_KEY = "cinenova-parent-pin";
// Modo infantil (<7 años): películas Familia PG; series Infantil/Animación TV-PG.
const KIDS_MOVIE_GENRES = "10751";
const KIDS_TV_GENRES = "10762|16";
const KIDS_EXCLUDED_GENRES = "27,53,80,10749,10752";
const KIDS_TV_EXCLUDED_GENRES = "27,53,80,10749,10752,10763,10764,10766,10767,10768";
const KIDS_MOVIE_EXCLUDED_IDS = [27,53,80,10749,10752];
const KIDS_TV_EXCLUDED_IDS = [27,53,80,10749,10752,10763,10764,10766,10767,10768];
const KIDS_MOVIE_CERT_MAX = "PG";
const KIDS_TV_CERT_MAX = "TV-PG";
const FOREIGN_SCRIPT = /[\u0400-\u04FF\u0530-\u058F\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;
function isReadableTitleItem(item){
  if (!item || typeof item !== "object") return true;
  const primary = String(item.title || item.name || "").trim();
  if (!primary || !FOREIGN_SCRIPT.test(primary)) return true;
  const latinAlt = [item.original_title, item.original_name, item.title, item.name]
    .find(value => typeof value === "string" && value.trim() && !FOREIGN_SCRIPT.test(value));
  if (latinAlt){
    if (item.title && FOREIGN_SCRIPT.test(item.title)) item.title = latinAlt;
    if (item.name && FOREIGN_SCRIPT.test(item.name)) item.name = latinAlt;
    return true;
  }
  return false;
}
function filterApiResponse(data){
  if (data && Array.isArray(data.results)) data.results = data.results.filter(isReadableTitleItem);
  return data;
}
let kidsModeEnabled = store.get(KIDS_MODE_KEY, false) === true;
let currentDetailContext = null;
let currentEpisodeCount = 1;
function setSeo(title, description, path = "/", schema = null, robots = "index, follow") {
  document.title = title;
  const desc = $("meta[name='description']"); if (desc) desc.content = description.slice(0, 300);
  const robot = $("meta[name='robots']"); if (robot) robot.content = robots;
  const canonical = $("link[rel='canonical']"); if (canonical) canonical.href = new URL(path, location.origin).href;
  const ogTitle = $("meta[property='og:title']"); if (ogTitle) ogTitle.content = title;
  const ogDesc = $("meta[property='og:description']"); if (ogDesc) ogDesc.content = description.slice(0, 300);
  const ld = $("#structuredData"); if (ld) ld.textContent = JSON.stringify(schema || {"@context":"https://schema.org","@type":"WebSite",name:"NOVAPELIS",url:location.origin,description, potentialAction:{"@type":"SearchAction",target:location.origin+"/#/buscar?q={search_term_string}","query-input":"required name=search_term_string"}});
}
let isTvMode = false;
let tvSkipHeroAutoFocusUntil = 0;
let nativeDpadTvMode = false;
let lastPlaybackTrigger = null;
let suppressPlayerNativeFullscreenExit = false;
let lastPlayerBackTime = 0;
let playerHudTimer = 0;
let subtitlesEnabled = false;
let currentPlayerContext = null;
let playerSources = [];
let playerSourceId = "";
let pendingPlayerServerFocus = false;
let playerOpenedAt = 0;
let isServerMenuOpen = false;
// Barra/menú TV del gateway abierto dentro del iframe (estado reportado u optimista).
let gatewayPlayerHudOpen = false;
let gatewayPlayerMenuOpen = false;
// Modo y HUD reales reportados por el iframe del gateway (cinenova-player-state).
let playerGatewayState = { mode: "native", hudOpen: false };
let tvCategoryIndex = 0;
let tvHomeRequest = 0;
let tvBackdropUrl = "";
let tvBackdropSide = 0;
let tvPlaybackReturn = null;
const tvRowCache = new Map();
const tvDetailCache = new Map();
const tvDetailRequested = new WeakSet();
function isNativeApp(){
  try { if (window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform()) return true; } catch(e){}
  // Fallback para WebView antiguos donde el puente de Capacitor no inyecta
  // window.Capacitor: MainActivity expone estas interfaces en toda WebView de la app.
  try { if (window.CinenovaTvRemote || window.CinenovaVault || window.CinenovaLive) return true; } catch(e){}
  return location.hostname === "localhost" && /Android/i.test(navigator.userAgent || "");
}
function canUseOfflineDownloads(){ return isNativeApp() && !isTvMode && isVipEntitlement() && Boolean(window.CinenovaVault?.isMobileDownloadsSupported?.()); }
function nativeLocalProxyVersion(){
  if (!isNativeApp()) return 0;
  try { return Number(window.CinenovaVault?.localProxyVersion?.() || 0) || 0; } catch(e){ return 0; }
}
function hasNativeLocalProxyV2(){ return nativeLocalProxyVersion() >= 2; }
function updateDeviceMode(){
  const ua = navigator.userAgent || "";
  const nativeApp = isNativeApp();
  const tvUa = /Android TV|SmartTV|BRAVIA|AFT|Chromecast|GoogleTV|HbbTV/i.test(ua);
  let nativeTv = false;
  try { nativeTv = window.CinenovaTvRemote?.isTelevisionDevice?.() === true; } catch(e) {}
  const forced = new URLSearchParams(location.search).get("tv") === "1";
  const coarseLarge = matchMedia("(min-width: 1024px) and (pointer: coarse)").matches;
  isTvMode = forced || tvUa || coarseLarge || nativeTv || (nativeApp && nativeDpadTvMode);
  document.body.classList.toggle("native-app", nativeApp);
  document.documentElement.classList.toggle("native-app", nativeApp);
  document.body.classList.toggle("tv-mode", isTvMode);
  document.body.classList.toggle("kids-mode", kidsModeEnabled);
  const badge = $("#kidsBadge"); if (badge) badge.hidden = !kidsModeEnabled;
  const offlineReady = canUseOfflineDownloads();
  $$('[data-r="descargas"]').forEach(downloadsTab => {
    downloadsTab.hidden = !offlineReady;
    downloadsTab.style.display = offlineReady ? "" : "none";
  });
  updateDownloadBadge();
}
function activateNativeTvMode(){
  if (!isNativeApp()) return false;
  nativeDpadTvMode = true;
  updateDeviceMode();
  document.body.classList.add("tv-mode");
  const player = $(".player-frame.player-fullscreen"), frame = player?.querySelector("iframe");
  if (player && frame) { createPlayerHud(player, frame); showPlayerHud(); }
  return true;
}
updateDeviceMode();
window.addEventListener("resize", updateDeviceMode, {passive:true});
window.addEventListener("orientationchange", updateDeviceMode, {passive:true});
$("#tvCollapse").onclick = () => {
  const collapsed = document.body.classList.toggle("tv-sidebar-collapsed");
  $("#tvCollapse").textContent = collapsed ? "›" : "‹";
  $("#tvCollapse").setAttribute("aria-label", collapsed ? "Expandir menú" : "Contraer menú");
};

/* ===== API ===== */
const cache = new Map();
function kidsApiParams(path, params){
  if (!kidsModeEnabled) return params;
  const out = {...params, include_adult:false};
  const listPath = /\/discover\/|\/trending\/|\/search\/|\/movie\/(popular|top_rated|now_playing|upcoming)|\/tv\/(popular|top_rated|on_the_air|airing_today)/.test(path);
  if (listPath){
    const tvList = /^\/(tv|discover\/tv|trending\/tv|search\/tv)(\/|$)/.test(path);
    if (!out.with_genres) out.with_genres = tvList ? KIDS_TV_GENRES : KIDS_MOVIE_GENRES;
    out.without_genres = tvList ? KIDS_TV_EXCLUDED_GENRES : KIDS_EXCLUDED_GENRES;
    out.certification_country = "US";
    out["certification.lte"] = tvList ? KIDS_TV_CERT_MAX : KIDS_MOVIE_CERT_MAX;
  }
  return out;
}
function kidsDiscoverRequest(path, params){
  if (!kidsModeEnabled) return {path, params};
  if (/^\/search\//.test(path) || /^\/discover\//.test(path) || /^\/movie\/\d+/.test(path) || /^\/tv\/\d+/.test(path)) return {path, params};
  const day = 86400000, iso = d => new Date(Date.now() + d * day).toISOString().slice(0,10);
  if (path === "/movie/popular") return {path:"/discover/movie", params:{...params, sort_by:"popularity.desc"}};
  if (path === "/movie/top_rated") return {path:"/discover/movie", params:{...params, sort_by:"vote_average.desc", "vote_count.gte":200}};
  if (path === "/movie/now_playing") return {path:"/discover/movie", params:{...params, sort_by:"popularity.desc", "primary_release_date.gte":iso(-45), "primary_release_date.lte":iso(0)}};
  if (path === "/movie/upcoming") return {path:"/discover/movie", params:{...params, sort_by:"popularity.desc", "primary_release_date.gte":iso(0), "primary_release_date.lte":iso(90)}};
  if (/^\/tv\/(popular|top_rated|on_the_air|airing_today)$/.test(path)){
    const top = path.endsWith("top_rated");
    return {path:"/discover/tv", params:{...params, sort_by:top ? "vote_average.desc" : "popularity.desc", ...(top ? {"vote_count.gte":100} : {})}};
  }
  if (/^\/trending\//.test(path)){
    const tv = /^\/trending\/tv\//.test(path);
    return {path:tv ? "/discover/tv" : "/discover/movie", params:{...params, sort_by:"popularity.desc"}};
  }
  return {path, params};
}
function api(path, params = {}){
  if (kidsModeEnabled){ const req = kidsDiscoverRequest(path, params); path = req.path; params = req.params; }
  const u = new URL(API_BASE_URL.replace(/\/$/, "") + "/api/tmdb" + path);
  u.searchParams.set("language", CONFIG.LANG);
  for (const [k, v] of Object.entries(kidsApiParams(path, params))) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, v);
  const ck = u.toString();
  if (CINE.fetchJSON) return CINE.fetchJSON(ck, CINE.ttlForPath ? CINE.ttlForPath(path) : 3600000).then(filterApiResponse);
  if (cache.has(ck)) return cache.get(ck);
  const p = fetch(u, { headers: { accept: "application/json" } })
    .then(async r => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return filterApiResponse(await r.json());
    })
    .catch(e => { cache.delete(ck); throw e; });
  cache.set(ck, p);
  return p;
}
function normalizeGatewayUrl(value){
  const text = String(value ?? "").trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");
  return /^https?:\/\/\S+$/i.test(text) ? text : "";
}
function gatewayUrlOverride(){
  try { return normalizeGatewayUrl(localStorage.getItem(GATEWAY_URL_KEY)); } catch(e) { return ""; }
}
function gatewayEmbedSrc(type, id, season, episode, backdropPath){
  const base = VIDEO_GATEWAY_URL.replace(/\/+$/, "");
  if (!base) return "";
  const numericId = String(id ?? "").match(/\d+/)?.[0] || "";
  if (!numericId) return "";
  const path = type === "tv" ? `/embed/tv/${numericId}/${Number(season) || 1}/${Number(episode) || 1}` : `/embed/movie/${numericId}`;
  const u = new URL(base + path, location.href);
  // nova dibuja el único selector de servidores (dentro del reproductor).
  u.searchParams.set("embed", "1");
  // Imagen de la película visible mientras arranca el reproductor del gateway.
  const backdropUrl = img(String(backdropPath || ""), "w780");
  if (backdropUrl) u.searchParams.set("backdrop", backdropUrl);
  const preferredSource = String(store.get(PLAYER_SOURCE_KEY, "") || "");
  if (preferredSource) u.searchParams.set("candidateId", preferredSource);
  if (isTvMode) u.searchParams.set("cn_tv", "1");
  else if (isNativeApp()) u.searchParams.set("cn_app", "1");
  // Idioma preferido en Web, celular y TV (es-MX → LAT primero en /v1/sources).
  u.searchParams.set("lang", CONFIG.LANG);
  // Premium/VIP: el gateway quita la publicidad de este reproductor.
  const entToken = entitlementToken();
  if (entToken && isAdFreeEntitlement()){ u.searchParams.set("et", entToken); u.searchParams.set("eid", gateDeviceId()); }
  return u.href;
}
async function applyGatewayConfig(data = {}){
  VIDEO_GATEWAY_URL = normalizeGatewayUrl(data.videoGatewayUrl ?? VIDEO_GATEWAY_DEFAULT);
  const override = gatewayUrlOverride(); if (override) VIDEO_GATEWAY_URL = override;
  // Misma clave que MainActivity (loadConfiguredApiHost): videoGatewayApiKey → apiKey → dev-key.
  const configKey = String(data.videoGatewayApiKey ?? data.apiKey ?? "").trim();
  if (configKey) GATEWAY_API_KEY = configKey;
  let remoteUrl = normalizeGatewayUrl(data.remoteConfigUrl || data.videoGatewayConfigUrl);
  if (!remoteUrl){ try { remoteUrl = normalizeGatewayUrl(localStorage.getItem(REMOTE_GATEWAY_CONFIG_KEY)); } catch(e) {} }
  if (remoteUrl){
    try{
      const r = await fetch(remoteUrl, {headers:{accept:"application/json"}});
      if (r.ok){
        const remote = await r.json();
        const fromRemote = normalizeGatewayUrl(remote.videoGatewayUrl ?? remote.video_gateway_url ?? remote.gatewayUrl);
        if (fromRemote) VIDEO_GATEWAY_URL = fromRemote;
      }
    }catch(e){}
  }
  const finalOverride = gatewayUrlOverride(); if (finalOverride) VIDEO_GATEWAY_URL = finalOverride;
}

/* ===== BÓVEDA OFFLINE (SOLO ANDROID MÓVIL) ===== */
function vaultCall(name, ...args){
  try { return window.CinenovaVault?.[name]?.(...args) ?? ""; } catch(e) { return ""; }
}
function vaultJson(raw, fallback){
  try { const parsed = JSON.parse(raw || ""); return parsed ?? fallback; } catch(e) { return fallback; }
}
function vaultResult(raw){
  const data = vaultJson(raw, {});
  return data && typeof data === "object" ? data : {};
}
function loadOfflineDownloads(){
  if (!canUseOfflineDownloads()){ offlineDownloads = []; updateDownloadBadge(); return; }
  const parsed = vaultJson(vaultCall("listDownloads"), []);
  offlineDownloads = Array.isArray(parsed) ? parsed : [];
  updateDownloadBadge();
  updateDownloadButtons();
}
function refreshDownloads(){
  if (canUseOfflineDownloads() && (parseHash().parts[0] || "") === "descargas") renderDownloads();
  else loadOfflineDownloads();
}
function fmtDownloadBytes(value){
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}
function fmtStorageGb(value){ return `${((Number(value) || 0) / 1000000000).toFixed(1)} GB`; }
function remainingText(expiresAt){
  const left = (Number(expiresAt) || 0) - Date.now();
  if (left <= 0) return "Disponible por 0h 0m";
  const hours = Math.floor(left / 3600000);
  const minutes = Math.floor((left % 3600000) / 60000);
  return `Disponible por ${hours}h ${minutes}m`;
}
function downloadErrorText(reason){
  const text = String(reason || "").trim();
  // El detalle ya trae servidor y etapa (ej. "HTTP 403 · Vimeos (segmento)"):
  // se conserva tal cual, nunca se resume bajo un texto genérico.
  if (/HTTP\s*\d{3}/.test(text) || text.includes("·") || text.startsWith("Falló:")) return text.slice(0, 120);
  const known = {
    stream_unavailable:"No se pudo obtener el video",
    source_write_failed:"No se pudo guardar el video",
    source_unavailable:"No se pudo reanudar",
    insufficient_storage:"Espacio insuficiente",
    invalid_metadata:"Datos inválidos",
    duplicate:"Ya existe esta descarga",
    invalid_state:"La descarga no se puede reintentar ahora",
    not_found:"No se encontró la descarga"
  };
  return known[text] || (text ? text.slice(0, 80) : "Falló la descarga");
}
function sameOfflineItem(a, b){
  if (!a || !b) return false;
  if (Number(a.tmdbId) !== Number(b.tmdbId)) return false;
  const mediaType = (a.mediaType === "tv" || b.mediaType === "tv") ? "tv" : "movie";
  if ((a.mediaType || mediaType) !== mediaType || (b.mediaType || mediaType) !== mediaType) return false;
  if (mediaType === "tv") return Number(a.season) === Number(b.season) && Number(a.episode) === Number(b.episode);
  return true;
}
function findOfflineDownload(meta){ return offlineDownloads.find(item => sameOfflineItem(item, meta)) || null; }
function offlineMetaFromElement(el){
  return {
    itemId: el.dataset.itemId || "",
    tmdbId: Number(el.dataset.tmdbId) || 0,
    mediaType: el.dataset.mediaType === "tv" ? "tv" : "movie",
    season: Number(el.dataset.season) || 0,
    episode: Number(el.dataset.episode) || 0,
    title: el.dataset.title || "",
    posterPath: el.dataset.posterPath || ""
  };
}
function offlineMetaFromItem(item){
  return {
    itemId: item.itemId || "", tmdbId: item.tmdbId, mediaType: item.mediaType,
    season: item.season, episode: item.episode, title: item.title, posterPath: item.posterPath
  };
}
function gateDeviceId(){
  let id = "";
  try { id = String(localStorage.getItem(GATE_DEVICE_ID_KEY) || "").trim(); } catch(e) {}
  if (!id){
    try { id = window.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; } catch(e) { id = `${Date.now()}-${Math.random()}`; }
    try { localStorage.setItem(GATE_DEVICE_ID_KEY, id); } catch(e) {}
  }
  return id;
}
function gateSafeUrl(value){
  const url = String(value || "").trim();
  return /^https?:\/\//i.test(url) ? url : "";
}
function gateFirePixels(urls, fired){
  (Array.isArray(urls) ? urls : []).forEach(value => {
    const url = String(value || "");
    if (!url || fired[url]) return;
    fired[url] = true;
    try {
      const pending = fetch(url, { mode: "no-cors", keepalive: true });
      if (pending && pending.catch) pending.catch(() => { try { new Image().src = url; } catch(e) {} });
    } catch(e) {
      try { new Image().src = url; } catch(e2) {}
    }
  });
}
async function postGate(path, payload){
  const base = VIDEO_GATEWAY_URL.replace(/\/+$/, "");
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload)
  });
  let data = {};
  try { data = await response.json(); } catch(e) {}
  if (!response.ok || data.ok === false){ const error = new Error(data.error || `HTTP ${response.status}`); error.data = data; error.status = response.status; throw error; }
  return data;
}
function gateBody(action, item){
  const body = {
    action,
    tmdbId: Number(item.tmdbId) || 0,
    mediaType: item.mediaType === "tv" ? "tv" : "movie",
    deviceId: gateDeviceId()
  };
  if (body.mediaType === "tv"){
    if (Number(item.season) > 0) body.season = Number(item.season);
    if (Number(item.episode) > 0) body.episode = Number(item.episode);
  }
  const ent = entitlementToken();
  if (ent) body.entitlement = ent;
  return body;
}
function updateDownloadBadge(){
  const count = offlineDownloads.filter(item => ["downloading", "paused", "ready"].includes(item.status)).length;
  $$('[data-r="descargas"]').forEach(tab => {
    const badge = $(".download-count", tab);
    if (!badge) return;
    badge.textContent = String(count);
    badge.hidden = count <= 0;
  });
}
function offlineButtonLabel(record){
  if (!record) return "⬇ Descargar";
  if (record.status === "downloading" || record.status === "paused") return `Descargando ${Math.max(0, Math.min(100, Number(record.progress) || 0))}%`;
  return "✓ En Descargas";
}
function offlineDownloadButton(meta){
  const record = findOfflineDownload(meta);
  const state = !record ? "new" : (["downloading", "paused"].includes(record.status) ? "active" : "saved");
  return `<button type="button" class="btn ghost offline-download-btn" data-offline-download-btn data-state="${state}" data-act="${record ? "open-downloads" : "offline-download"}" data-item-id="${esc(record?.itemId || "")}" data-tmdb-id="${esc(meta.tmdbId)}" data-media-type="${esc(meta.mediaType)}" data-season="${esc(meta.season || 0)}" data-episode="${esc(meta.episode || 0)}" data-title="${esc(meta.title || "")}" data-poster-path="${esc(meta.posterPath || "")}">${offlineButtonLabel(record)}</button>`;
}
function updateDownloadButtons(){
  $$("[data-offline-download-btn]").forEach(button => {
    const record = findOfflineDownload(offlineMetaFromElement(button));
    button.dataset.itemId = record?.itemId || "";
    button.dataset.state = !record ? "new" : (["downloading", "paused"].includes(record.status) ? "active" : "saved");
    button.dataset.act = record ? "open-downloads" : "offline-download";
    button.textContent = offlineButtonLabel(record);
  });
}
function activeGatewayBaseUrl(){ return String(VIDEO_GATEWAY_URL || VIDEO_GATEWAY_DEFAULT || "").replace(/\/+$/, ""); }
function downloadAppOrigin(){
  const origin = String(window.location.origin || "");
  return /^https?:\/\/localhost(:\d+)?$/i.test(origin) || /^capacitor:\/\//i.test(origin)
    ? "https://novapelis.com" : origin;
}
/** Cabeceras reales del Gateway: la x-api-key que viaja en cada consulta /v1/sources. */
function getVideoGatewayHeaders(){ return { accept: "application/json", "x-api-key": String(GATEWAY_API_KEY || "") }; }
/** Credenciales activas que viajan a la bóveda con iniciar/reintentar/reanudar. */
function downloadGatewayContext(){
  return {
    gatewayUrl: activeGatewayBaseUrl(),
    gatewayKey: getVideoGatewayHeaders()["x-api-key"],
    appOrigin: downloadAppOrigin(),
    userAgent: String(navigator.userAgent || "")
  };
}
async function startOfflineDownload(meta){
  if (!isVipEntitlement()){
    if (isNativeApp() && !isTvMode) toast("Las descargas son exclusivas para usuarios VIP. Activá tu código VIP en Configuración.");
    return;
  }
  if (!canUseOfflineDownloads()) return;
  if (releaseGateBusy) return toast("Hay una operación en curso.");
  const tmdbId = Number(meta.tmdbId) || 0;
  if (!tmdbId) return toast("No se pudo identificar este título.");
  const storage = vaultJson(vaultCall("getStorageInfo"), {});
  if ((Number(storage.freeBytes) || 0) < VAULT_MIN_FREE_BYTES) return toast("Espacio insuficiente en el dispositivo (se requieren al menos 500 MB libres)");
  const mediaType = meta.mediaType === "tv" ? "tv" : "movie";
  const season = Number(meta.season) || 0;
  const episode = Number(meta.episode) || 0;
  const embedUrl = gatewayEmbedSrc(mediaType, tmdbId, season, episode);
  if (!embedUrl) return toast("No se pudo preparar la descarga.");
  const runStart = async (releaseToken) => {
    const deviceId = gateDeviceId();
    const separator = embedUrl.includes("?") ? "&" : "?";
    // Sin compuerta el token va vacío: la bóveda no exige releaseToken.
    const downloadUrl = releaseToken
      ? `${embedUrl}${separator}rt=${encodeURIComponent(releaseToken)}&deviceId=${encodeURIComponent(deviceId)}`
      : embedUrl;
    const payload = {
      itemId: meta.itemId || "", tmdbId, mediaType, season, episode,
      title: String(meta.title || ""), posterPath: String(meta.posterPath || ""),
      // downloadGatewayContext() ya incluye el UA real del WebView; la bóveda
      // descarga con la misma resolución del reproductor y /v1/sources de respaldo.
      ...downloadGatewayContext()
    };
    const prefetched = cachedGatewaySources(mediaType, tmdbId, season, episode);
    if (prefetched) payload.prefetchedSources = prefetched;
    const result = vaultResult(vaultCall("startDownload", JSON.stringify(payload), downloadUrl));
    if (!result.ok){
      toast(result.reason === "duplicate" ? "Este título ya está en Descargas"
        : result.reason === "insufficient_storage" ? "Espacio insuficiente en el dispositivo (se requieren al menos 500 MB libres)"
        : "No se pudo iniciar la descarga.");
      return false;
    }
    toast("Descarga iniciada en segundo plano");
    refreshDownloads();
    return true;
  };
  // VIP: siempre valida en /v1/stream/gate/start (aunque los anuncios estén
  // apagados) para que el servidor exija entitlement VIP; responde releaseToken
  // al instante si no hay pasos pendientes.
  return runReleaseGate("download", meta, runStart);
}
async function runReleaseGate(action, item, onRelease, failureMessage){
  if (releaseGateBusy) return false;
  releaseGateBusy = true;
  let start;
  try { start = await postGate("/v1/stream/gate/start", gateBody(action, item)); }
  catch(e){ releaseGateBusy = false; if (failureMessage !== false) toast(failureMessage || (e && e.data && e.data.error === "vip_required" ? "Las descargas son exclusivas para usuarios VIP." : "No se pudo iniciar la compuerta. Intentá de nuevo.")); return false; }
  if (start && start.releaseToken){
    releaseGateBusy = false;
    try { return Boolean(await onRelease(start.releaseToken)); } catch(e) { return false; }
  }
  return new Promise(resolve => {
    let currentStep = Number(start.currentStep) || 1;
    let totalSteps = Math.max(1, Number(start.totalSteps) || 1);
    let clip = start.clip || {};
    let activeClip = {};
    let firedImpressions = {};
    let firedClicks = {};
    let seconds = Math.max(1, Number(start.skipAfterSeconds) || 5);
    let timer = 0, ready = false, ended = false, advancing = false, settled = false;
    openModal(`<section class="release-gate-modal">
      <h2>${action === "renew" ? "Renovar disponibilidad" : action === "play" ? "Preparando reproducción" : "Preparar descarga"}</h2>
      <p class="muted">Mirá ${action === "renew" ? "1 video" : "los 2 videos"} para continuar.</p>
      <div class="release-stage"><video id="gateVideo" autoplay playsinline title="Abrir enlace del patrocinador" style="cursor:pointer"></video>
        <div class="release-info"><span id="gateStepLabel">Anuncio 1 de ${totalSteps}</span><span id="gateCountdown">${seconds}s</span></div>
      </div>
      <a id="gateClick" class="btn ghost" href="#" rel="noopener noreferrer" hidden>Visitar anunciante</a>
      <button id="gateSkip" class="btn primary" type="button" disabled>Saltar anuncio en ${seconds}s</button>
    </section>`, "release-gate-modal", true);
    const label = $("#gateStepLabel"), counter = $("#gateCountdown"), skip = $("#gateSkip"), video = $("#gateVideo"), clickLink = $("#gateClick");
    const stopTimer = () => { if (timer){ clearInterval(timer); timer = 0; } };
    const settle = async (ok, message) => {
      if (settled) return;
      settled = true; stopTimer(); video.onplaying = video.onloadeddata = video.onplay = null;
      releaseGateBusy = false; modalLocked = false; closeModal();
      if (message) toast(message);
      resolve(Boolean(ok));
    };
    const openClip = () => {
      // El píxel de clic también sale del dispositivo, aunque el clip no traiga destino.
      gateFirePixels(activeClip.clickTrackingUrls, firedClicks);
      const destination = gateSafeUrl(activeClip.clickUrl);
      if (!destination) return;
      // Solo el enlace de patrocinador propio puede abrir pestaña; nunca se
      // navega la ventana principal fuera de novapelis.com.
      try {
        if (nativeWindowOpen) nativeWindowOpen(destination, "_blank", "noopener,noreferrer");
      } catch(e) {}
    };
    video.addEventListener("click", openClip);
    clickLink.addEventListener("click", event => { event.preventDefault(); openClip(); });
    const advance = async () => {
      if (advancing || !ready || settled) return;
      advancing = true; stopTimer(); skip.disabled = true;
      try {
        const next = await postGate("/v1/stream/gate/next", { sessionId: start.sessionId, stepCompleted: currentStep });
        if (next.completed){
          let ok = false;
          try { ok = Boolean(await onRelease(next.releaseToken)); } catch(e) { ok = false; }
          await settle(ok);
          return;
        }
        currentStep = Number(next.currentStep) || currentStep + 1;
        totalSteps = Math.max(1, Number(next.totalSteps) || totalSteps);
        clip = next.clip || {};
        seconds = Math.max(1, Number(next.skipAfterSeconds) || seconds);
        ready = false; ended = false; advancing = false;
        showStep();
      } catch(e){
        await settle(false, failureMessage === false ? "" : (failureMessage || "No se pudo completar la compuerta. Intentá de nuevo."));
      }
    };
    const showStep = () => {
      label.textContent = `Anuncio ${currentStep} de ${totalSteps}`;
      counter.textContent = `${seconds}s`;
      skip.textContent = `Saltar anuncio en ${seconds}s`;
      skip.disabled = true;
      activeClip = clip || {};
      firedImpressions = {};
      firedClicks = {};
      const destination = gateSafeUrl(activeClip.clickUrl);
      if (destination){
        clickLink.href = destination;
        clickLink.hidden = false;
      } else {
        clickLink.removeAttribute("href");
        clickLink.hidden = true;
      }
      // El píxel de impresión sale del WebView del usuario; se reintenta en loadeddata/play
      // porque algunos clips no emiten "playing" antes del salto.
      const fireImpression = () => gateFirePixels(activeClip.impressionUrls, firedImpressions);
      video.onplaying = fireImpression;
      video.onloadeddata = fireImpression;
      video.onplay = fireImpression;
      video.src = String(activeClip.url || "");
      try { video.play?.().catch?.(() => {}); } catch(e) {}
      let remaining = seconds;
      stopTimer();
      timer = setInterval(() => {
        remaining -= 1;
        if (remaining > 0){ counter.textContent = `${remaining}s`; skip.textContent = `Saltar anuncio en ${remaining}s`; return; }
        stopTimer(); ready = true; counter.textContent = "0s"; skip.textContent = "Saltar anuncio"; skip.disabled = false;
        if (ended) advance();
      }, 1000);
    };
    skip.addEventListener("click", advance);
    video.addEventListener("ended", () => { ended = true; if (ready) advance(); });
    video.addEventListener("error", () => { ended = true; if (ready) advance(); });
    showStep();
  });
}
async function renewExpiredItem(item){
  if (!canUseOfflineDownloads()) return;
  // Sin anuncios la renovación es 100% local: ni siquiera requiere red.
  if (ENABLE_DOWNLOAD_ADS && navigator.onLine === false) return toast(RENEW_OFFLINE_MESSAGE);
  const runRenew = async () => {
    const result = vaultResult(vaultCall("renewDownload", item.itemId));
    if (!result.ok){ toast("No se pudo renovar la descarga."); return false; }
    toast("Disponible por 24 horas más");
    refreshDownloads();
    return true;
  };
  if (!ENABLE_DOWNLOAD_ADS) return runRenew();
  return runReleaseGate("renew", item, runRenew, RENEW_OFFLINE_MESSAGE);
}
async function retryDownload(item){
  if (!canUseOfflineDownloads()) return;
  // Java decide si conviene reanudar (source.json vigente) o pedir un enlace
  // fresco a /v1/sources: con HTTP 403/410 borra la fuente bloqueada. Las
  // credenciales activas del gateway (URL + x-api-key real) viajan con el reintento.
  const retried = vaultResult(vaultCall("retryDownload", item.itemId, JSON.stringify(downloadGatewayContext())));
  if (retried.ok){ toast("Reintentando descarga"); refreshDownloads(); return; }
  toast(downloadErrorText(retried.reason) || "No se pudo reintentar la descarga");
  refreshDownloads();
}
function playOfflineDownload(item){
  if (!canUseOfflineDownloads() || !item) return;
  const url = vaultCall("getPlaybackUrl", item.itemId);
  if (!url){ refreshDownloads(); toast("Esta descarga venció. Renovala para seguir viéndola."); return; }
  window.cinenovaExitPlayerFullscreen?.();
  const player = document.createElement("div");
  player.className = "player-frame player-fullscreen app-player-overlay offline-player-overlay";
  player.dataset.title = String(item.title || "");
  const video = document.createElement("video");
  video.controls = true; video.autoplay = true; video.playsInline = true; video.tabIndex = 0;
  video.setAttribute("playsinline", ""); video.preload = "auto";
  const hud = document.createElement("div"); hud.className = "player-hud visible";
  const exit = document.createElement("button");
  exit.type = "button"; exit.className = "player-exit-btn"; exit.textContent = "← Salir";
  exit.setAttribute("aria-label", "Salir del reproductor");
  exit.addEventListener("click", exitPlayerFullscreen);
  hud.append(exit); player.append(video, hud); document.body.append(player);
  document.body.classList.add("player-open");
  window.CinenovaTvRemote?.setPlayerFullscreen(true);
  // Offline puro: el servidor loopback (127.0.0.1) sirve los .cnv descifrados;
  // HLS va por Hls.js local, MP4 directo en <video>. Sin red ni Referer externos.
  if (String(item.streamType || "").toLowerCase() === "m3u8" && window.Hls && window.Hls.isSupported()){
    const hls = new window.Hls({
      capLevelToPlayerSize: true,
      maxBufferLength: 180,
      backBufferLength: 30,
      manifestLoadingTimeOut: 15000,
      manifestLoadingMaxRetry: 2,
      fragLoadingMaxRetry: 4
    });
    player._hls = hls;
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => { try { video.play().catch(() => {}); } catch(e){} });
    hls.on(window.Hls.Events.ERROR, (event, data) => {
      if (!data?.fatal) return;
      destroyPlayerHls(player);
      toast("No se pudo reproducir la descarga.");
    });
    hls.loadSource(url);
    hls.attachMedia(video);
  } else {
    video.src = String(url);
  }
  try { video.play?.().catch?.(() => {}); } catch(e) {}
  requestAnimationFrame(() => video.focus({preventScroll:true}));
}
function downloadCardHTML(item){
  const status = ["downloading", "paused", "ready", "expired", "error"].includes(item.status) ? item.status : "error";
  const active = status === "downloading" || status === "paused";
  const title = String(item.title || "Descarga");
  const poster = item.posterPath
    ? `<img loading="lazy" src="${img(item.posterPath, "w342")}" alt="">`
    : `<div class="noimg">${esc(title)}</div>`;
  const subtitle = item.mediaType === "tv" ? `T${Number(item.season) || 1} · E${Number(item.episode) || 1}` : "Película";
  const progress = Math.max(0, Math.min(100, Number(item.progress) || 0));
  const extracting = status === "downloading" && !Number(item.bytesDownloaded) && !progress;
  const reasonText = esc(downloadErrorText(item.errorReason));
  const reasonHTML = item.errorReason ? `<span class="download-error">${reasonText}</span>` : "";
  let stateHTML = "", controlsHTML = "";
  if (active){
    stateHTML = `<div class="download-progress"><div class="download-bar"><i style="width:${progress}%"></i></div><span class="download-progress-text"><b data-dl-progress>${progress}%</b> · <span data-dl-bytes>${fmtDownloadBytes(item.bytesDownloaded)} / ${fmtDownloadBytes(item.totalBytes)}</span></span></div>${status === "paused" ? reasonHTML : ""}`;
    controlsHTML = `<button class="btn ghost" data-vault="${status === "paused" ? "resume" : "pause"}" data-item-id="${esc(item.itemId)}" type="button">${status === "paused" ? "Reanudar" : "Pausar"}</button>
      <button class="btn ghost download-remove" data-vault="delete" data-item-id="${esc(item.itemId)}" type="button">✕ Cancelar y borrar</button>`;
  } else if (status === "ready"){
    stateHTML = `<span class="download-state dl-ready">Lista para ver</span><span class="download-time" data-dl-time>${remainingText(item.expiresAt)}</span>`;
    controlsHTML = `<button class="btn primary" data-vault="watch" data-item-id="${esc(item.itemId)}" type="button">▶ Ver ahora</button>
      <button class="btn ghost download-remove" data-vault="delete" data-item-id="${esc(item.itemId)}" type="button">🗑 Borrar</button>`;
  } else if (status === "expired"){
    stateHTML = `<span class="download-state dl-expired">Vencida (24h cumplidas)</span>`;
    controlsHTML = `<button class="btn primary" data-vault="renew" data-item-id="${esc(item.itemId)}" type="button">${ENABLE_DOWNLOAD_ADS ? "↻ Renovar (1 anuncio)" : "↻ Renovar"}</button>
      <button class="btn ghost download-remove" data-vault="delete" data-item-id="${esc(item.itemId)}" type="button">🗑 Borrar</button>`;
  } else {
    stateHTML = `<span class="download-state dl-error">Error</span><span class="download-error">${reasonText}</span>`;
    controlsHTML = `<button class="btn primary" data-vault="retry" data-item-id="${esc(item.itemId)}" type="button">↻ Reintentar</button>
      <button class="btn ghost download-remove" data-vault="delete" data-item-id="${esc(item.itemId)}" type="button">🗑 Borrar</button>`;
  }
  return `<article class="download-card" data-download-item="${esc(item.itemId)}" data-status="${status}">
    <div class="download-poster">${poster}</div>
    <div class="download-info"><h3>${esc(title)}</h3><p class="muted">${esc(subtitle)} · ${fmtDownloadBytes(item.totalBytes)}</p>
      <div class="download-state-line" data-dl-state>${active ? (status === "paused" ? "Pausada" : extracting ? "Buscando enlace de video..." : "Descargando") : ""}</div>
      ${stateHTML}<div class="download-controls">${controlsHTML}</div>
    </div>
  </article>`;
}
function renderDownloads(){
  if (!canUseOfflineDownloads()) return notFound();
  loadOfflineDownloads();
  clearInterval(downloadTicker); downloadTicker = 0;
  const storage = vaultJson(vaultCall("getStorageInfo"), {});
  const expiredCount = offlineDownloads.filter(item => item.status === "expired").length;
  app.innerHTML = `<div class="page downloads-page">
    <div class="downloads-head"><div><h1>Descargas</h1><p class="muted" id="downloadsStorageLine">${fmtStorageGb(storage.vaultUsedBytes)} usados · ${fmtStorageGb(storage.freeBytes)} libres</p></div>
      <div class="downloads-head-actions">
        ${expiredCount ? '<button class="btn ghost" data-vault="delete-expired" type="button">Borrar vencidas</button>' : ""}
        ${offlineDownloads.length ? '<button class="btn ghost download-remove" data-vault="clear-all" type="button">Vaciar todo</button>' : ""}
      </div>
    </div>
    ${offlineDownloads.length ? `<div class="download-list">${offlineDownloads.map(downloadCardHTML).join("")}</div>` : '<p class="muted">Todavía no descargaste nada. Usá «⬇ Descargar» en una película o episodio.</p>'}
  </div>`;
  downloadTicker = setInterval(() => {
    if ((parseHash().parts[0] || "") !== "descargas") return;
    loadOfflineDownloads();
    const liveStorage = vaultJson(vaultCall("getStorageInfo"), {});
    const storageLine = $("#downloadsStorageLine");
    if (storageLine) storageLine.textContent = `${fmtStorageGb(liveStorage.vaultUsedBytes)} usados · ${fmtStorageGb(liveStorage.freeBytes)} libres`;
    let needsRender = false;
    $$("[data-download-item]").forEach(row => {
      const item = offlineDownloads.find(entry => entry.itemId === row.dataset.downloadItem);
      if (!item || row.dataset.status !== item.status){ needsRender = true; return; }
      const progress = Math.max(0, Math.min(100, Number(item.progress) || 0));
      const bar = $(".download-bar i", row); if (bar) bar.style.width = `${progress}%`;
      const label = $("[data-dl-progress]", row); if (label) label.textContent = `${progress}%`;
      const bytes = $("[data-dl-bytes]", row); if (bytes) bytes.textContent = `${fmtDownloadBytes(item.bytesDownloaded)} / ${fmtDownloadBytes(item.totalBytes)}`;
      const time = $("[data-dl-time]", row); if (time) time.textContent = remainingText(item.expiresAt);
      const state = $("[data-dl-state]", row);
      if (state) {
        const extracting = item.status === "downloading" && !Number(item.bytesDownloaded) && !progress;
        state.textContent = item.status === "paused" ? "Pausada" : item.status === "downloading" ? (extracting ? "Buscando enlace de video..." : "Descargando") : "";
      }
    });
    if (needsRender) renderDownloads();
  }, 1000);
  cleanup.push(() => clearInterval(downloadTicker));
}
function downloadsView(){
  setSeo("Descargas — NOVAPELIS", "Gestiona tus descargas offline protegidas.", "/descargas", null, "noindex, follow");
  renderDownloads();
}
function updateDownloadView(info){
  if (!info?.itemId || (parseHash().parts[0] || "") !== "descargas") return;
  const row = $$("[data-download-item]").find(node => node.dataset.downloadItem === info.itemId);
  if (!row || row.dataset.status !== info.status){ renderDownloads(); return; }
  const progress = Math.max(0, Math.min(100, Number(info.progress) || 0));
  const bar = $(".download-bar i", row); if (bar) bar.style.width = `${progress}%`;
  const label = $("[data-dl-progress]", row); if (label) label.textContent = `${progress}%`;
  const bytes = $("[data-dl-bytes]", row); if (bytes) bytes.textContent = `${fmtDownloadBytes(info.bytesDownloaded)} / ${fmtDownloadBytes(info.totalBytes)}`;
  const time = $("[data-dl-time]", row); if (time) time.textContent = remainingText(info.expiresAt);
  const stage = info.stage || (info.status === "downloading" && !Number(info.bytesDownloaded) && !progress ? "extracting" : "downloading");
  const state = $("[data-dl-state]", row);
  if (state) state.textContent = info.status === "paused" ? "Pausada" : info.status === "downloading" ? (stage === "extracting" ? "Buscando enlace de video..." : "Descargando") : "";
}
function handleVaultAction(button){
  if (!canUseOfflineDownloads()) return;
  const action = button.dataset.vault, itemId = button.dataset.itemId || "";
  const item = offlineDownloads.find(entry => entry.itemId === itemId);
  if (action === "delete"){
    if (!window.confirm("¿Eliminar esta descarga y liberar espacio?")) return;
    vaultCall("deleteDownload", itemId); toast("Descarga eliminada"); refreshDownloads(); return;
  }
  if (action === "clear-all"){
    if (!window.confirm("¿Eliminar esta descarga y liberar espacio?")) return;
    vaultCall("deleteAllDownloads"); toast("Descargas eliminadas"); refreshDownloads(); return;
  }
  if (action === "delete-expired"){
    vaultCall("deleteExpiredDownloads"); toast("Vencidas eliminadas"); refreshDownloads(); return;
  }
  if (action === "pause"){ vaultCall("pauseDownload", itemId); toast("Descarga pausada"); refreshDownloads(); return; }
  if (action === "resume"){ vaultCall("resumeDownload", itemId, JSON.stringify(downloadGatewayContext())); toast("Descarga reanudada"); refreshDownloads(); return; }
  if (action === "watch"){ playOfflineDownload(item); return; }
  if (action === "renew"){ renewExpiredItem(item); return; }
  if (action === "retry"){ retryDownload(item); }
}
window.addEventListener("cinenova-download-progress", event => {
  if (!canUseOfflineDownloads() || !event.detail?.itemId) return;
  const info = event.detail;
  const at = offlineDownloads.findIndex(item => item.itemId === info.itemId);
  if (at >= 0) offlineDownloads[at] = {...offlineDownloads[at], ...info};
  else offlineDownloads.push({...info});
  updateDownloadBadge(); updateDownloadButtons(); updateDownloadView(info);
});
window.addEventListener("cinenova-download-deleted", event => {
  const id = event.detail?.itemId;
  if (!id) return;
  offlineDownloads = offlineDownloads.filter(item => item.itemId !== id);
  updateDownloadBadge(); updateDownloadButtons(); refreshDownloads();
});
// Al volver del segundo plano, sincroniza el estado real de las descargas.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !canUseOfflineDownloads()) return;
  if ((parseHash().parts[0] || "") === "descargas") renderDownloads();
  else loadOfflineDownloads();
});
async function loadGenres(){
  try{
    const [m, t] = await Promise.all([api("/genre/movie/list"), api("/genre/tv/list")]);
    (m.genres || []).forEach(g => GENRES.movie[g.id] = g.name);
    (t.genres || []).forEach(g => GENRES.tv[g.id] = g.name);
  }catch(e){}
}

/* ===== HELPERS ===== */
const titleOf = it => it.title || it.name || "";
const year = it => (it.release_date || it.first_air_date || "").slice(0, 4);
const typeOf = (it, t) => it.media_type || t;
const score = v => v ? Number(v).toFixed(1) : "N/A";
const img = (p, s) => p ? IMG + s + p : "";
const typeName = t => t === "tv" ? "Serie" : "Película";
const publicType = t => t === "tv" ? "serie" : "pelicula";
function fmtDate(s){ if (!s) return "—"; try{ return new Date(s + "T00:00:00").toLocaleDateString("es-AR", {day:"numeric", month:"long", year:"numeric"}); }catch(e){ return s; } }
function fmtRuntime(m){ if (!m) return ""; const h = Math.floor(m / 60), r = m % 60; return h ? `${h} h ${r} min` : `${r} min`; }
const money = n => n ? new Intl.NumberFormat("es-AR", {style:"currency", currency:"USD", maximumFractionDigits:0}).format(n) : "—";
function remember(it, t){ const type = typeOf(it, t); ITEMS.set(type + ":" + it.id, {id:it.id, type, title:titleOf(it), poster_path:it.poster_path, backdrop_path:it.backdrop_path, overview:it.overview, vote_average:it.vote_average, release_date:it.release_date, first_air_date:it.first_air_date, genre_ids:it.genre_ids || (it.genres || []).map(g => g.id)}); }
function genreNames(it, t){ const type = typeOf(it, t); const map = GENRES[type] || {}; return (it.genre_ids || []).map(id => map[id] || CATALOG_GENRES.nameFor?.(type, id)).filter(Boolean).slice(0, 3).join(" · "); }
function genreHref(type, genre){ return `#/explorar?tipo=${type === "tv" ? "serie" : "pelicula"}&genre=${encodeURIComponent(genre)}`; }
function networkHref(network){ return `#/explorar?tipo=serie&network=${encodeURIComponent(network)}`; }

function posterImg(it){ const src = img(it.poster_path, "w342"); return src ? `<img loading="lazy" src="${src}" alt="${esc(titleOf(it))}">` : `<div class="noimg">${esc(titleOf(it))}</div>`; }
function card(it, t, opts = {}){
  const type = typeOf(it, t);
  if (type === "person") return personCard(it);
  const html = UI.mediaCard ? UI.mediaCard(it, type, opts) : `<a class="card" href="${detailHref(type,it)}"><div class="poster">${posterImg(it)}</div><div class="ctitle">${esc(titleOf(it))}</div></a>`;
  return tvCardData(html, it, type);
}
function tvCardData(html, it, type){
  if (!html || !/^<a\s/.test(html)) return html;
  const yearText = year(it) || "";
  const genres = genreNames(it, type);
  const vote = Number(it.vote_average) || 0;
  const attrs = [
    `data-tv-id="${esc(String(it.id ?? ""))}"`,
    `data-media-type="${esc(type)}"`,
    `data-title="${esc(titleOf(it))}"`,
    `data-overview="${esc(String(it.overview || it.description || it.sinopsis || ""))}"`,
    `data-backdrop-path="${esc(String(it.backdrop_path || ""))}"`,
    `data-poster-path="${esc(String(it.poster_path || ""))}"`,
    `data-year="${esc(String(yearText))}"`,
    `data-genres="${esc(genres)}"`,
    `data-vote-average="${esc(String(vote))}"`
  ].join(" ");
  return html.replace(/^<a\s/, `<a ${attrs} `);
}
function slugifyTitle(text){ return CINE.slugify ? CINE.slugify(text) : String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"") || "titulo"; }
function detailHref(type,it){ return `#/${publicType(type)}/${it.id}-${encodeURIComponent(slugifyTitle(titleOf(it)))}`; }
function episodeHref(id, slug, season, episode){
  const numeric = String(id).match(/^\d+/)?.[0] || id;
  const cleanSlug = String(slug || "").replace(new RegExp(`^${numeric}-`), "");
  return `#/serie/${numeric}-${encodeURIComponent(slugifyTitle(cleanSlug))}/temporada-${Number(season)||1}/episodio-${Number(episode)||1}`;
}
function personCard(p, sub){
  return `<a class="card person" href="#/person/${p.id}"><div class="poster round">${p.profile_path ? `<img loading="lazy" src="${img(p.profile_path, "w185")}" alt="">` : `<div class="noimg">👤</div>`}</div><div class="ctitle">${esc(p.name)}</div><div class="cmeta">${esc(sub ?? p.character ?? p.known_for_department ?? "")}</div></a>`;
}
function topCard(it, i, t){ return card(it, t, { rank: i + 1 }); }
const skel = n => UI.skeletons ? UI.skeletons(n) : Array.from({length:n}, () => `<div class="card sk"><div class="poster"></div></div>`).join("");
function staticRow(title, inner, extra = ""){ return inner ? `<section class="block"><div class="rhead"><h2>${esc(title)}</h2>${extra}</div><div class="rwrap"><button class="arr l" tabindex="-1" aria-hidden="true" hidden>‹</button><div class="scroller">${inner}</div><button class="arr r" tabindex="-1" aria-hidden="true" hidden>›</button></div></section>` : ""; }

/* ===== LISTAS ===== */
const today = new Date().toISOString().slice(0, 10);
function isReleased(item){
  const raw = String(item?.release_date || item?.first_air_date || "").slice(0, 10);
  return !raw || raw <= today;
}
const LISTS = {
  "top-peliculas":     {t:"Top películas hoy", type:"movie", path:"/trending/movie/day", top:true},
  "top-series":        {t:"Top series hoy", type:"tv", path:"/trending/tv/day", top:true},
  "estrenos":          {t:"En cines ahora", type:"movie", path:"/movie/now_playing", p:() => ({region:REGION})},
  "proximamente":      {t:"Próximamente", type:"movie", path:"/movie/upcoming", p:() => ({region:REGION})},
  "populares-peliculas":{t:"Películas populares", type:"movie", path:"/movie/popular"},
  "mejor-peliculas":   {t:"Películas mejor valoradas", type:"movie", path:"/movie/top_rated"},
  "populares-series":  {t:"Series populares", type:"tv", path:"/tv/popular"},
  "mejor-series":      {t:"Series mejor valoradas", type:"tv", path:"/tv/top_rated"},
  "en-emision":        {t:"Series en emisión", type:"tv", path:"/tv/on_the_air"},
  "netflix":           {t:"Series de Netflix", type:"tv", path:"/discover/tv", p:() => ({with_networks:213, sort_by:"popularity.desc"})},
  "disney":            {t:"Series de Disney+", type:"tv", path:"/discover/tv", p:() => ({with_networks:2739, sort_by:"popularity.desc"})},
  "hbo":               {t:"Series de HBO / Max", type:"tv", path:"/discover/tv", p:() => ({with_networks:"49|3186", sort_by:"popularity.desc"})},
  "prime":             {t:"Series de Prime Video", type:"tv", path:"/discover/tv", p:() => ({with_networks:1024, sort_by:"popularity.desc"})},
  "anime":             {t:"Anime", type:"tv", path:"/discover/tv", p:() => ({with_genres:16, with_original_language:"ja", sort_by:"popularity.desc"}), tabs:["anime","anime-peliculas"]},
  "anime-peliculas":   {t:"Películas de anime", type:"movie", path:"/discover/movie", p:() => ({with_genres:16, with_original_language:"ja", sort_by:"popularity.desc"}), tabs:["anime","anime-peliculas"]},
  "doramas":           {t:"Doramas coreanos", type:"tv", path:"/discover/tv", p:() => ({with_original_language:"ko", without_genres:16, sort_by:"popularity.desc"}), tabs:["doramas","peliculas-coreanas","doramas-chinos","doramas-japoneses"]},
  "peliculas-coreanas":{t:"Películas coreanas", type:"movie", path:"/discover/movie", p:() => ({with_original_language:"ko", sort_by:"popularity.desc"}), tabs:["doramas","peliculas-coreanas","doramas-chinos","doramas-japoneses"]},
  "doramas-chinos":    {t:"Doramas chinos", type:"tv", path:"/discover/tv", p:() => ({with_original_language:"zh", without_genres:16, sort_by:"popularity.desc"}), tabs:["doramas","peliculas-coreanas","doramas-chinos","doramas-japoneses"]},
  "doramas-japoneses": {t:"Doramas japoneses", type:"tv", path:"/discover/tv", p:() => ({with_original_language:"ja", without_genres:16, sort_by:"popularity.desc"}), tabs:["doramas","peliculas-coreanas","doramas-chinos","doramas-japoneses"]},
  "argentinas":        {t:"Cine argentino", type:"movie", path:"/discover/movie", p:() => ({with_origin_country:"AR", sort_by:"popularity.desc"})},
  "latinas":           {t:"Series latinoamericanas", type:"tv", path:"/discover/tv", p:() => ({with_origin_country:"AR|MX|CO|CL|BR", sort_by:"popularity.desc"})},
  "infantiles":        {t:"Infantil", type:"movie", path:"/discover/movie", p:() => ({with_genres:KIDS_MOVIE_GENRES, without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"}), tabs:["infantiles","infantiles-series","infantiles-animacion","infantiles-dibujos"]},
  "infantiles-series": {t:"Series infantiles", type:"tv", path:"/discover/tv", p:() => ({with_genres:KIDS_TV_GENRES, without_genres:KIDS_TV_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_TV_CERT_MAX, sort_by:"popularity.desc"}), tabs:["infantiles","infantiles-series","infantiles-animacion","infantiles-dibujos"]},
  "infantiles-animacion":{t:"Animación familiar", type:"movie", path:"/discover/movie", p:() => ({with_genres:"16", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"}), tabs:["infantiles","infantiles-series","infantiles-animacion","infantiles-dibujos"]},
  "infantiles-dibujos":{t:"Dibujos animados", type:"tv", path:"/discover/tv", p:() => ({with_genres:"16|10762", without_genres:KIDS_TV_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_TV_CERT_MAX, sort_by:"popularity.desc"}), tabs:["infantiles","infantiles-series","infantiles-animacion","infantiles-dibujos"]},
  "telenovelas":       {t:"Telenovelas", type:"tv", path:"/discover/tv", p:() => ({with_genres:10766, sort_by:"popularity.desc"})},
  "guerra-politica":   {t:"Guerra y política", type:"tv", path:"/discover/tv", p:() => ({with_genres:10768, sort_by:"popularity.desc"})},
  "documentales-series":{t:"Series documentales", type:"tv", path:"/discover/tv", p:() => ({with_genres:99, sort_by:"popularity.desc"})},
};
const GENRE_ROWS = [[28,"Acción"],[35,"Comedia"],[27,"Terror"],[10749,"Romance"],[12,"Aventura"],[878,"Ciencia ficción"],[14,"Fantasía"],[53,"Suspenso"],[9648,"Misterio"],[80,"Crimen"],[18,"Drama"],[10751,"Familia"],[16,"Animación"],[99,"Documental"],[36,"Historia"],[10402,"Música"],[10752,"Bélicas"],[37,"Western"]];
GENRE_ROWS.forEach(([g, n]) => LISTS["genero-" + g] = {t:n, type:"movie", path:"/discover/movie", p:() => ({with_genres:g, sort_by:"popularity.desc", "vote_count.gte":50})});

const KIDS_ROWS = [
  {id:"kids-animadas", title:"Animadas", type:"movie", path:"/discover/movie", p:() => ({with_genres:"16", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"})},
  {id:"kids-familia", title:"Familia", type:"movie", path:"/discover/movie", p:() => ({with_genres:"10751", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"})},
  {id:"kids-series", title:"Series infantiles", type:"tv", path:"/discover/tv", p:() => ({with_genres:KIDS_TV_GENRES, without_genres:KIDS_TV_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_TV_CERT_MAX, sort_by:"popularity.desc"})},
  {id:"kids-aventuras", title:"Aventuras", type:"movie", path:"/discover/movie", p:() => ({with_genres:"12|16|10751", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"})},
  {id:"kids-comedias", title:"Comedias", type:"movie", path:"/discover/movie", p:() => ({with_genres:"35|16|10751", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"})},
  {id:"kids-disney", title:"Disney/Pixar", type:"movie", path:"/discover/movie", p:() => ({with_companies:"2|3", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"})},
  {id:"kids-superheroes", title:"Superhéroes/acción", type:"movie", path:"/discover/movie", p:() => ({with_genres:"28|16|10751", without_genres:KIDS_EXCLUDED_GENRES, include_adult:false, certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"})}
];
const KIDS_HOME_ROWS = KIDS_ROWS.map(row => ({...row, href:"#/lista/infantiles"}));

const HOME_ROWS = [
  {id:"popular-movies", title:"Películas más vistas", type:"movie", path:"/movie/popular", href:"#/explorar?tipo=pelicula&sort=popular"},
  {id:"now-playing", title:"Estrenos ya disponibles", type:"movie", path:"/movie/now_playing", p:() => ({region:REGION}), href:"#/explorar?tipo=pelicula&sort=newest"},
  {id:"on-the-air", title:"Nuevos capítulos disponibles", type:"tv", path:"/tv/on_the_air", href:"#/explorar?tipo=serie&sort=on-the-air", episodeFromItem:true},
  {id:"top-movies-day", title:"TOP películas hoy", type:"movie", path:"/trending/movie/day", ranking:true, href:"#/tendencias?tipo=pelicula&time=day"},
  {id:"top-series-day", title:"TOP series hoy", type:"tv", path:"/trending/tv/day", ranking:true, href:"#/tendencias?tipo=serie&time=day"},
  {id:"netflix", title:"Series de Netflix", type:"tv", path:"/discover/tv", p:() => ({with_networks:213, sort_by:"popularity.desc"}), href:"#/explorar?tipo=serie&network=netflix"},
  {id:"top-series", title:"Series mejor valoradas", type:"tv", path:"/tv/top_rated", href:"#/explorar?tipo=serie&sort=top-rated"},
  {id:"korean-movies", title:"Películas coreanas", type:"movie", path:"/discover/movie", p:() => ({with_original_language:"ko", sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&original_language=ko&sort=popular"},
  {id:"movie-comedy", title:"Películas de comedia", type:"movie", path:"/discover/movie", p:() => ({with_genres:35, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=comedy"},
  {id:"movie-action", title:"Películas de acción", type:"movie", path:"/discover/movie", p:() => ({with_genres:28, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=action"},
  {id:"movie-romance", title:"Películas románticas", type:"movie", path:"/discover/movie", p:() => ({with_genres:10749, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=romance"},
  {id:"movie-horror", title:"Películas de terror", type:"movie", path:"/discover/movie", p:() => ({with_genres:27, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=horror"},
  {id:"movie-adventure", title:"Películas de aventuras", type:"movie", path:"/discover/movie", p:() => ({with_genres:12, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=adventure"},
  {id:"movie-fantasy", title:"Películas de fantasía", type:"movie", path:"/discover/movie", p:() => ({with_genres:14, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=fantasy"},
  {id:"movie-history", title:"Películas de historia", type:"movie", path:"/discover/movie", p:() => ({with_genres:36, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=history"},
  {id:"movie-music", title:"Películas de música", type:"movie", path:"/discover/movie", p:() => ({with_genres:10402, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=music"},
  {id:"movie-mystery", title:"Películas de misterio", type:"movie", path:"/discover/movie", p:() => ({with_genres:9648, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=mystery"},
  {id:"movie-war", title:"Películas de guerra", type:"movie", path:"/discover/movie", p:() => ({with_genres:10752, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=war"},
  {id:"movie-western", title:"Películas del oeste", type:"movie", path:"/discover/movie", p:() => ({with_genres:37, sort_by:"popularity.desc"}), href:"#/explorar?tipo=pelicula&genre=western"},
  {id:"tv-action", title:"Series de acción y aventuras", type:"tv", path:"/discover/tv", p:() => ({with_genres:10759, sort_by:"popularity.desc"}), href:"#/explorar?tipo=serie&genre=action-adventure"},
  {id:"tv-kids", title:"Series para niños y niñas", type:"tv", path:"/discover/tv", p:() => ({with_genres:10762, sort_by:"popularity.desc"}), href:"#/explorar?tipo=serie&genre=kids"},
  {id:"tv-scifi", title:"Series de ciencia ficción y fantasía", type:"tv", path:"/discover/tv", p:() => ({with_genres:10765, sort_by:"popularity.desc"}), href:"#/explorar?tipo=serie&genre=sci-fi-fantasy"},
  {id:"tv-soap", title:"Series de telenovelas", type:"tv", path:"/discover/tv", p:() => ({with_genres:10766, sort_by:"popularity.desc"}), href:"#/explorar?tipo=serie&genre=soap"},
  {id:"tv-war-politics", title:"Series de guerra y política", type:"tv", path:"/discover/tv", p:() => ({with_genres:10768, sort_by:"popularity.desc"}), href:"#/explorar?tipo=serie&genre=war-politics"}
];
const HOME_ROW_BY_ID = new Map([...HOME_ROWS, ...KIDS_ROWS].map(row => [row.id, row]));

function rowsHTML(rows){
  return rows.map(row => UI.rowHTML ? UI.rowHTML({
    id:row.id, title:row.title, href:row.href, ranking:Boolean(row.ranking), extended:Boolean(row.extended), count:row.ranking ? 10 : 8
  }) : `<section class="row" data-row="${row.id}"><div class="rhead"><h2>${esc(row.title)}</h2><a href="${row.href}">Ver todo ›</a></div><div class="rwrap"><div class="scroller">${skel(8)}</div></div></section>`).join("");
}
function isChildGenres(media, genres){
  const excluded = media === "tv" ? KIDS_TV_EXCLUDED_IDS : KIDS_MOVIE_EXCLUDED_IDS;
  if (genres.some(id => excluded.includes(id))) return false;
  // Dibujitos para adultos: animación sin Familia/Infantil ni acción/aventura.
  if (genres.includes(16) && !genres.some(id => [10751,10762,28,12,10759].includes(id))) return false;
  return true;
}
function isChildContentGenres(media, genres){
  const family = genres.includes(10751);
  const kids = genres.includes(10762);
  const animation = genres.includes(16);
  // Menores de 7: películas solo de género Familia; series Infantil o Animación familiar.
  return media === "tv" ? (kids || (animation && family)) : family;
}
function isChildCatalogItem(item, type = item.media_type){
  if (!item || type === "person" || item.adult === true) return false;
  const media = type === "tv" || type === "movie" ? type : item.media_type;
  if (media !== "tv" && media !== "movie") return false;
  const genres = item.genre_ids || (item.genres || []).map(g => g.id) || [];
  return isChildContentGenres(media, genres) && isChildGenres(media, genres);
}
function rowEpisode(item){
  const episode = item?.last_episode_to_air;
  if (!episode || !Number(episode.episode_number)) return null;
  return { season:Number(episode.season_number) || 1, episode:Number(episode.episode_number) || 1 };
}
function personalRows(){
  const out = [];
  if (favs().length) out.push({ id:"mi-lista", title:"Mi lista", href:"#/mi-lista" });
  if (continueItems().length) out.push({ id:"seguir-viendo", title:"Seguir viendo", href:"#/mi-lista" });
  return out;
}
async function fillRow(sec){
  const rowId = sec.dataset.row, sc = $(".scroller", sec);
  if (!sc) return;
  if (rowId === "mi-lista" || rowId === "seguir-viendo"){
    let items = rowId === "mi-lista" ? favs() : continueItems();
    if (kidsModeEnabled) items = items.filter(x => isChildCatalogItem(x, x.type));
    items = items.slice(0, 20);
    if (!items.length){ sc.innerHTML = '<div class="empty">Todavía no hay títulos acá.</div>'; return; }
    sc.innerHTML = items.map(it => card(it, it.type, {
      episode: rowId === "seguir-viendo" && it.type === "tv" && it.season ? {season:it.season, episode:it.episode || 1} : null
    })).join("");
    return;
  }
  const L = HOME_ROW_BY_ID.get(rowId);
  if (!L) return;
  try{
    const d = await api(L.path, L.p ? L.p() : {});
    const items = (d.results || [])
      .filter(x => x.poster_path && x.media_type !== "person" && (!kidsModeEnabled || isChildCatalogItem(x, L.type)))
      .filter(isReleased)
      .slice(0, L.ranking ? 10 : 20);
    if (!items.length){
      if (kidsModeEnabled) sec.remove();
      else sc.innerHTML = '<div class="empty">No hay títulos disponibles.</div>';
      return;
    }
    sc.innerHTML = items.map((it, i) => {
      const episode = L.episodeFromItem ? rowEpisode(it) : null;
      return card(it, L.type, { rank:L.ranking ? i + 1 : 0, episode });
    }).join("");
  }catch(e){ sc.innerHTML = `<div class="err">No se pudo cargar esta sección.</div>`; }
}
function observeRows(root){
  if (UI.observeRows) return UI.observeRows(root, fillRow, cleanup);
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting){ io.unobserve(e.target); fillRow(e.target); } }), {rootMargin:"700px"});
  $$("section.row[data-row]", root).forEach(s => io.observe(s));
  cleanup.push(() => io.disconnect());
}

/* ===== GRILLA CON SCROLL INFINITO ===== */
function syncCatalogPage(page){
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  if (page > 1) params.set("page", String(page)); else params.delete("page");
  const query = params.toString();
  const base = location.hash.split("?")[0] || "#/";
  history.replaceState(null, "", `#${base.slice(1)}${query ? "?" + query : ""}`);
}
function infiniteGrid(grid, path, params, type, filter, onFirstPage, options = {}){
  let page = Math.max(1, Number(options.page) || 1), total = 500, loading = false, loaded = 0;
  const t = routeToken;
  const sentinel = document.createElement("div");
  sentinel.className = "sentinel";
  grid.after(sentinel);
  const renderer = options.render || (x => card(x, type));
  const countEl = options.countSelector ? $(options.countSelector) : null;
  const sync = options.syncPage !== false;
  async function load(){
    if (loading || page > total || page > 500 || t !== routeToken) return;
    loading = true;
    sentinel.innerHTML = '<div class="spinner" aria-label="Cargando"></div>';
    try{
      const d = await api(path, {...params, page});
      if (t !== routeToken) return;
      total = Math.min(Number(d.total_pages) || 1, 500);
      let items = d.results || [];
      if (filter) items = items.filter(filter);
      if (kidsModeEnabled) items = items.filter(x => isChildCatalogItem(x, type || x.media_type));
      if (page === 1 && !items.length) grid.innerHTML = '<div class="empty">No se encontraron resultados.</div>';
      grid.insertAdjacentHTML("beforeend", items.map((x, index) => renderer(x, (page - 1) * 20 + index)).join(""));
      loaded += items.length;
      if (page === 1) onFirstPage?.(grid, items, d);
      if (countEl) countEl.textContent = d.total_results ? `${Number(d.total_results).toLocaleString("es-AR")} títulos` : `${loaded} títulos`;
      page++;
      sentinel.innerHTML = page <= total ? '<button class="btn ghost grid-more" type="button" data-grid-more>Cargar más</button>' : "";
      if (sync) syncCatalogPage(page - 1);
    }catch(e){
      sentinel.innerHTML = '<button class="btn ghost" type="button" data-retry>Reintentar</button>';
      loading = false; return;
    }
    loading = false;
    if (page <= total && sentinel.getBoundingClientRect().top < innerHeight + 800) load();
  }
  sentinel.addEventListener("click", e => {
    if (e.target.closest("[data-retry],[data-grid-more]")) load();
  });
  const io = new IntersectionObserver(es => { if (es[0].isIntersecting) load(); }, {rootMargin:"800px"});
  io.observe(sentinel);
  cleanup.push(() => io.disconnect());
}

/* ===== PÁGINAS ===== */
function tvHomeCategories(){
  const rows = [...personalRows(), ...(kidsModeEnabled ? KIDS_HOME_ROWS : HOME_ROWS)];
  return rows.filter(row => row.id !== "mi-lista");
}
function tvSetBackdrop(backdrop, poster){
  if (!isTvMode) return;
  const layers = $$(".tv-backdrop-layer");
  if (!layers.length) return;
  const path = backdrop ? img(backdrop, "w1280") : poster ? img(poster, "w780") : "";
  if (!path){ tvBackdropUrl = ""; layers.forEach(layer => layer.classList.remove("on")); return; }
  if (path === tvBackdropUrl) return;
  tvBackdropUrl = path;
  const next = layers[tvBackdropSide % layers.length];
  tvBackdropSide += 1;
  next.style.backgroundImage = `url("${path}")`;
  layers.forEach(layer => { if (layer !== next) layer.classList.remove("on"); });
  next.classList.add("on");
}
function tvClearCinematic(){
  $("#tvFocusInfo")?.classList.remove("visible");
  tvSetBackdrop("", "");
}
function tvPaintFocus(title, parts, overview, visible = true){
  const paint = (root, titleSel, metaSel, ovSel) => {
    if (!root) return;
    const t = root.querySelector(titleSel), m = root.querySelector(metaSel), o = root.querySelector(ovSel);
    if (t) t.textContent = title;
    if (m) m.innerHTML = parts.map(part => `<span>${esc(part)}</span>`).join('<span class="tv-meta-dot" aria-hidden="true">•</span>');
    if (o){ o.textContent = overview || ""; o.style.display = overview ? "" : "none"; }
    root.classList.toggle("visible", visible);
  };
  paint($("#tvFocusInfo"), "#tvFocusTitle", "#tvFocusMeta", "#tvFocusOverview");
  paint($("#tvHomeStage .tv-stage-info"), ".tv-stage-title", ".tv-stage-meta", ".tv-stage-overview");
}
function tvUpdateFocusInfo(card){
  if (!isTvMode || !document.body.classList.contains("tv-cinematic")) return;
  if (!card){ tvPaintFocus("", [], "", false); tvSetBackdrop("", ""); return; }
  const ds = card.dataset || {};
  let backdrop = ds.backdropPath || "", poster = ds.posterPath || "";
  if (card.classList.contains("tv-see-more")){
    const prev = card.previousElementSibling;
    if (prev?.dataset){ backdrop = backdrop || prev.dataset.backdropPath || ""; poster = poster || prev.dataset.posterPath || ""; }
  }
  const title = ds.title || card.querySelector(".ctitle")?.textContent || "";
  const type = ds.mediaType === "tv" ? "SERIE" : ds.mediaType === "more" ? "CATEGORÍA" : "PELÍCULA";
  const vote = Number(ds.voteAverage) || 0;
  const parts = [ds.year || "", type, ds.genres || "", vote > 0 ? `★ ${vote.toFixed(1)}` : ""].filter(Boolean);
  const overview = ds.overview || (ds.mediaType === "more" ? "Abrí la lista completa de esta categoría." : "");
  tvPaintFocus(title, parts, overview, true);
  tvSetBackdrop(backdrop, poster);
  if (ds.mediaType !== "more" && (!ds.overview || !backdrop) && !tvDetailRequested.has(card)) tvFetchFocusDetails(card);
}
function tvApplyFocusDetails(card, data){
  if (!card || !card.isConnected || !data) return;
  if (data.overview) card.dataset.overview = data.overview;
  if (data.backdrop_path) card.dataset.backdropPath = data.backdrop_path;
  if (document.activeElement === card || card.contains(document.activeElement)) tvUpdateFocusInfo(card);
}
function tvFetchFocusDetails(card){
  const ds = card?.dataset || {};
  if (!ds.tvId) return;
  const type = ds.mediaType === "tv" ? "tv" : "movie";
  const key = type + ":" + ds.tvId;
  const cached = tvDetailCache.get(key);
  if (cached){ tvApplyFocusDetails(card, cached); return; }
  if (tvDetailRequested.has(card)) return;
  tvDetailRequested.add(card);
  const langs = ["es-MX", "es-ES"];
  const request = i => api(`/${type}/${encodeURIComponent(ds.tvId)}`, {language: langs[i]})
    .then(d => d && (d.overview || d.backdrop_path) ? d : i + 1 < langs.length ? request(i + 1) : d)
    .catch(() => i + 1 < langs.length ? request(i + 1) : null);
  request(0).then(d => {
    if (d) tvDetailCache.set(key, d); else tvDetailCache.delete(key);
    if (d) tvApplyFocusDetails(card, d);
  });
}
document.addEventListener("focusin", e => {
  if (!isTvMode) return;
  const card = e.target.closest?.("#app .card");
  if (card) tvUpdateFocusInfo(card);
  // Precarga de fuentes al enfocar un capítulo en la ficha TV: al pulsar OK
  // el reproductor abre con la lista ya resuelta.
  const episodeCard = e.target.closest?.(".episode-card");
  const detailCtx = currentDetailContext;
  if (episodeCard && detailCtx?.type === "tv" && detailCtx.id){
    const season = Number(episodeCard.dataset.season) || 1;
    const episode = Number(episodeCard.dataset.episode) || 1;
    if (season > 0 && episode > 0) prefetchGatewaySources("tv", detailCtx.id, season, episode);
  }
});
document.addEventListener("click", e => {
  if (!isTvMode) return;
  const card = e.target.closest?.("#app .card");
  if (!card || card.classList.contains("tv-see-more")) return;
  if (tvCardMediaType(card) !== "movie") return;
  e.preventDefault(); e.stopImmediatePropagation();
  tvPlayMovieCard(card);
}, true);
function tvSeeMoreCard(row, last){
  const backdrop = last?.backdrop_path || "", poster = last?.poster_path || "";
  return `<a class="card tv-see-more" href="${esc(row.href || "#/")}" data-media-type="more" data-title="+ VER MÁS" data-overview="${esc("Abrí la lista completa de " + row.title + ".")}" data-backdrop-path="${esc(backdrop)}" data-poster-path="${esc(poster)}" data-year="" data-genres="${esc(row.title)}" data-vote-average="0"><span class="poster tv-see-more-poster"><span aria-hidden="true">+</span></span><span class="mc-body"><span class="ctitle">+ VER MÁS</span><span class="cmeta">${esc(row.title)}</span></span></a>`;
}
function drawTvCategory(row, items, scroller, focusFirst){
  const cards = items.map((it, index) => card(it, it.media_type || it.type || (row.type === "all" ? "movie" : row.type), {
    rank: row.ranking ? index + 1 : 0,
    episode: row.episodeFromItem ? rowEpisode(it) : null
  })).join("");
  scroller.innerHTML = cards + tvSeeMoreCard(row, items[items.length - 1]);
  [...scroller.querySelectorAll("a.card[data-tv-id]")].slice(0, 10).forEach(card => {
    if (!card.dataset.overview) tvFetchFocusDetails(card);
  });
  scroller.scrollLeft = 0;
  if (!focusFirst) return;
  requestAnimationFrame(() => {
    const first = scroller.querySelector("a.card");
    if (!first) return;
    first.focus({preventScroll:true});
    first.scrollIntoView?.({block:"nearest",inline:"start"});
    tvUpdateFocusInfo(first);
  });
}
async function renderTvCategory(index, focusFirst = true){
  const rows = tvHomeCategories();
  index = Math.max(0, Math.min(rows.length - 1, index));
  tvCategoryIndex = index;
  const row = rows[index];
  const stage = $("#tvHomeStage"); if (!stage) return;
  const title = $("#tvCategoryTitle"); if (title) title.textContent = row.title.toUpperCase();
  const count = $("#tvCategoryCount"); if (count) count.textContent = `${index + 1} / ${rows.length}`;
  const scroller = $("#tvCategoryRow"); if (!scroller) return;
  const cacheKey = `${row.id}:${kidsModeEnabled ? "kids" : "all"}:${REGION}`;
  const cached = tvRowCache.get(cacheKey);
  if (cached){ drawTvCategory(row, cached, scroller, focusFirst); return; }
  if (row.id === "mi-lista" || row.id === "seguir-viendo"){
    let source = row.id === "mi-lista" ? favs() : continueItems();
    if (kidsModeEnabled) source = source.filter(x => isChildCatalogItem(x, x.type));
    const items = source.slice(0, 18);
    tvRowCache.set(cacheKey, items);
    drawTvCategory(row, items, scroller, focusFirst);
    return;
  }
  const token = ++tvHomeRequest;
  scroller.innerHTML = skel(8);
  tvPaintFocus(row.title.toUpperCase(), ["CATEGORÍA"], "Cargando títulos…", true);
  tvSetBackdrop("", "");
  try{
    const d = await api(row.path, row.p ? row.p() : {});
    if (token !== tvHomeRequest || !$("#tvHomeStage")) return;
    let items = (d.results || []).filter(x => {
      if (!x || !x.poster_path || x.media_type === "person" || !isReleased(x)) return false;
      if (!kidsModeEnabled) return true;
      return isChildCatalogItem(x, row.type === "all" ? (x.media_type || "movie") : row.type);
    }).slice(0, 18);
    tvRowCache.set(cacheKey, items);
    drawTvCategory(row, items, scroller, focusFirst);
  }catch(e){
    if (token !== tvHomeRequest) return;
    scroller.innerHTML = '<div class="empty">No se pudo cargar esta categoría.</div>';
  }
}
function tvHomeKey(e){
  if (!isTvMode || !$("#tvHomeStage")) return false;
  const card = document.activeElement?.closest?.("#tvCategoryRow .card");
  if (!card) return false;
  const rows = tvHomeCategories();
  if (e.key === "ArrowLeft" || e.key === "ArrowRight"){
    const scroller = $("#tvCategoryRow");
    const cards = scroller ? $$("a.card", scroller).filter(el => el.getClientRects().length) : [];
    const at = cards.indexOf(card);
    if (at >= 0){
      const next = cards[at + (e.key === "ArrowLeft" ? -1 : 1)];
      if (next){
        e.preventDefault(); e.stopImmediatePropagation();
        next.focus({preventScroll:true});
        next.scrollIntoView?.({block:"nearest",inline:"center",behavior:"smooth"});
        tvUpdateFocusInfo(next);
        return true;
      }
      if (e.key === "ArrowLeft" && at === 0){
        e.preventDefault(); e.stopImmediatePropagation();
        focusTvSidebar();
        return true;
      }
    }
    return false;
  }
  if (e.key === "ArrowDown" && tvCategoryIndex < rows.length - 1){
    e.preventDefault(); e.stopImmediatePropagation();
    renderTvCategory(tvCategoryIndex + 1, true);
    return true;
  }
  if (e.key === "ArrowUp" && tvCategoryIndex > 0){
    e.preventDefault(); e.stopImmediatePropagation();
    renderTvCategory(tvCategoryIndex - 1, true);
    return true;
  }
  return false;
}
function tvHome(){
  document.body.classList.add("tv-cinematic", "tv-home-route");
  const rows = tvHomeCategories();
  const index = Math.max(0, Math.min(rows.length - 1, tvCategoryIndex));
  app.innerHTML = `<section class="tv-home" id="tvHomeStage">
    <div class="tv-stage-info visible">
      <h1 class="tv-stage-title"></h1>
      <div class="tv-stage-meta"></div>
      <p class="tv-stage-overview"></p>
    </div>
    <div class="tv-stage-bottom">
      <div class="tv-category-head"><span class="tv-category-bar" aria-hidden="true"></span><h2 id="tvCategoryTitle"></h2><span id="tvCategoryCount" class="tv-category-count"></span></div>
      <div class="tv-category-strip"><div class="scroller" id="tvCategoryRow"></div></div>
    </div>
  </section>`;
  return renderTvCategory(index, true);
}
function tvCardMediaType(card){
  const declared = card?.dataset?.mediaType || "";
  if (declared === "movie" || declared === "tv") return declared;
  const href = card?.getAttribute?.("href") || "";
  return href.includes("/serie/") || href.startsWith("#/tv/") ? "tv" : "movie";
}
function tvPlayMovieCard(card){
  if (!card) return false;
  const id = card.dataset.tvId || (card.getAttribute("href") || "").match(/(\d+)/)?.[1] || "";
  if (!id) return false;
  const title = card.dataset.title || card.querySelector(".ctitle")?.textContent || "";
  const poster = card.dataset.posterPath || "";
  tvPlaybackReturn = { hash: location.hash || "#/", categoryIndex: tvCategoryIndex, itemId: String(id) };
  currentDetailContext = { id, type:"movie", title, runTime:0, posterPath: poster, backdropPath: card.dataset.backdropPath || poster };
  startDetailPlayback(id, "movie", 1, 1, { title, poster_path: poster });
  return true;
}
async function home(){
  const t = routeToken;
  document.title = "NOVAPELIS — Películas y series";
  setSeo("NOVAPELIS — Películas y series", "Descubre películas, series, tendencias y fichas de entretenimiento con metadatos de TMDB.", "/");
  if (isTvMode) return tvHome();
  const rows = [...personalRows(), ...(kidsModeEnabled ? KIDS_HOME_ROWS : HOME_ROWS)];
  app.innerHTML = `<section class="hero" id="hero"></section>` + rowsHTML(rows);
  observeRows(app);
  try{
    const d = await api(kidsModeEnabled ? "/discover/movie" : "/trending/all/day", kidsModeEnabled ? {sort_by:"popularity.desc"} : {});
    if (t !== routeToken) return;
    renderHero(d.results.filter(x => x.backdrop_path && x.media_type !== "person" && isReleased(x) && (!kidsModeEnabled || isChildCatalogItem(x, x.media_type || "movie"))).slice(0, 5));
  }catch(e){
    $("#hero").remove();
    if (isTvMode) requestAnimationFrame(() => $("#tvSidebar [data-r='']")?.focus());
  }
}

function renderHero(items){
  const hero = $("#hero"); if (!hero || !items.length) return;
  items.forEach(it => remember(it));
  hero.setAttribute("role", "region");
  hero.setAttribute("aria-roledescription", "carrusel");
  hero.setAttribute("aria-label", "Películas y series destacadas");
  hero.innerHTML = items.map((it, i) => `<div class="slide ${i ? "" : "on"}" role="img" aria-label="${esc(titleOf(it))}" style="background-image:url('${img(it.backdrop_path, "w1280")}')"></div>`).join("") + `<div id="hc"></div>`;
  let cur = 0;
  let timer;
  const stopTimer = () => clearInterval(timer);
  const startTimer = () => {
    stopTimer();
    if (items.length > 1) timer = setInterval(() => show((cur + 1) % items.length), 7000);
  };
  const show = i => {
    const oldFocus = document.activeElement?.closest("#hc [data-hero-action], #hc [data-slide]");
    const oldAction = oldFocus?.dataset.heroAction, oldSlide = oldFocus?.dataset.slide;
    cur = (i + items.length) % items.length;
    $$(".slide", hero).forEach((s, k) => {
      s.classList.toggle("on", k === cur);
      s.setAttribute("aria-hidden", String(k !== cur));
    });
    const it = items[cur], type = typeOf(it,"movie"), fav = isFav(type, it.id);
    const ov = (it.overview || "").length > 230 ? it.overview.slice(0, 230).trim() + "…" : (it.overview || "");
    $("#hc").innerHTML = `<div class="hcontent" key="${cur}">
      <div class="hero-meta"><span class="hero-type-pill">${typeName(it)}</span>${Number(it.vote_average) > 0 ? `<span class="hero-score">★ ${score(it.vote_average)}</span>` : ""}<span class="hero-year">${year(it)}</span></div>
      <h1>${esc(titleOf(it))}</h1>
      <div class="hgen">${esc(genreNames(it))}</div>
      <p>${esc(ov)}</p>
      <div class="actions">
        <a class="btn" data-hero-action="watch" href="${detailHref(type,it)}">▶ Ver ahora</a>
        ${isTvMode ? "" : `<button class="btn ghost" data-hero-action="trailer" data-act="trailer" data-type="${type}" data-id="${it.id}">Tráiler</button>`}
        <button class="btn ghost ${fav ? "fav-on" : ""}" data-hero-action="favorite" data-act="fav" data-type="${type}" data-id="${it.id}">${fav ? "✓ En Mi lista" : "+ Mi lista"}</button>
      </div>
    <div class="hero-carousel-controls" aria-label="Destacados">
        <button class="hero-arrow" type="button" data-hero-step="-1" aria-label="Destacado anterior">‹</button>
        <div class="hero-indicators hero-thumbnails" role="group" aria-label="Elegir destacado">
          ${items.map((x, k) => `<button class="hero-thumb ${k === cur ? "active" : ""}" type="button" data-slide="${k}" aria-label="Mostrar ${esc(titleOf(x))}" aria-pressed="${k === cur}"><span class="hero-thumb-poster"><img loading="lazy" src="${img(x.poster_path || x.backdrop_path, "w342")}" alt=""></span><span class="hero-thumb-title">${esc(titleOf(x))}</span></button>`).join("")}
        </div>
        <button class="hero-arrow" type="button" data-hero-step="1" aria-label="Siguiente destacado">›</button>
    </div>`;
    if (isTvMode && (oldAction || oldSlide !== undefined)) requestAnimationFrame(() =>
      (oldAction ? $(`#hc [data-hero-action="${oldAction}"]`) : $(`#hc [data-slide="${oldSlide}"]`))?.focus({preventScroll:true})
    );
  };
  show(0);
  startTimer();
  if (isTvMode && Date.now() >= tvSkipHeroAutoFocusUntil) requestAnimationFrame(() => $("#hc .actions a.btn")?.focus({preventScroll:true}));
  hero.addEventListener("click", e => {
    const dot = e.target.closest("[data-slide]"), step = e.target.closest("[data-hero-step]");
    if (!dot && !step) return;
    const stepDirection = step ? Number(step.dataset.heroStep) : null;
    const dotIndex = dot ? Number(dot.dataset.slide) : null;
    show(step ? cur + stepDirection : dotIndex);
    startTimer();
    const selector = step ? `[data-hero-step="${stepDirection}"]` : `[data-slide="${dotIndex}"]`;
    $(selector, hero)?.focus({ preventScroll: true });
  });
  hero.addEventListener("mouseenter", stopTimer);
  hero.addEventListener("mouseleave", () => { if (!hero.matches(":focus-within")) startTimer(); });
  let touchStartX = 0;
  hero.addEventListener("touchstart", e => { touchStartX = e.changedTouches[0]?.clientX || 0; }, {passive:true});
  hero.addEventListener("touchend", e => {
    const delta = (e.changedTouches[0]?.clientX || touchStartX) - touchStartX;
    if (Math.abs(delta) < 48) return;
    show(cur + (delta < 0 ? 1 : -1));
    startTimer();
  }, {passive:true});
  cleanup.push(stopTimer);
}

const SORT_OPTIONS = {
  movie: [["popular","Más populares"],["top-rated","Mejor valoradas"],["newest","Más recientes"],["revenue","Más taquilleras"],["upcoming","Próximos estrenos"]],
  tv: [["popular","Más populares"],["top-rated","Mejor valoradas"],["newest","Más recientes"],["on-the-air","En emisión"]]
};
const SORT_BY = {
  movie: {popular:"popularity.desc","top-rated":"vote_average.desc",newest:"primary_release_date.desc",revenue:"revenue.desc",upcoming:"primary_release_date.asc"},
  tv: {popular:"popularity.desc","top-rated":"vote_average.desc",newest:"first_air_date.desc","on-the-air":"first_air_date.desc"}
};
const LANGUAGES = [["","Todos los idiomas"],["es","Español"],["en","Inglés"],["ja","Japonés"],["ko","Coreano"],["zh","Chino"],["fr","Francés"],["it","Italiano"],["de","Alemán"],["pt","Portugués"],["hi","Hindi"],["tr","Turco"]];
function catalogHref(type, values){
  const params = new URLSearchParams({tipo:type === "tv" ? "serie" : "pelicula", ...values});
  [...params.keys()].forEach(key => { if (!params.get(key)) params.delete(key); });
  const query = params.toString();
  return `#/explorar${query ? "?" + query : ""}`;
}
function catalogPage(forcedType, q){
  const type = forcedType || (["tv","serie"].includes(q.get("tipo")) ? "tv" : "movie");
  const genreSlug = q.get("genre") || "", networkSlug = q.get("network") || "", lang = q.get("original_language") || "", yr = q.get("year") || "";
  const sortKey = SORT_BY[type][q.get("sort")] ? q.get("sort") : "popular";
  const sort = SORT_BY[type][sortKey];
  const genreId = CATALOG_GENRES.idFor(type, genreSlug) || 0;
  const networkId = CATALOG_NETWORKS.idFor(networkSlug) || 0;
  const genreName = CATALOG_GENRES.nameFor(type, genreId) || "";
  const networkName = CATALOG_NETWORKS.nameFor(networkId) || "";
  const label = type === "tv" ? "Series" : "Películas";
  const title = genreName ? `${label} de ${genreName}` : networkName ? `Series de ${networkName}` : sortKey === "upcoming" ? "Próximos estrenos" : sortKey === "top-rated" ? `${label} mejor valoradas` : label;
  document.title = `${title} — NOVAPELIS`;
  setSeo(`${title} — NOVAPELIS`, `Explora ${title.toLowerCase()} con filtros por género, plataforma, idioma y año.`, type === "tv" ? "/series" : "/peliculas");
  const link = values => catalogHref(type, {genre:genreSlug, sort:sortKey, network:networkSlug, original_language:lang, year:yr, ...values});
  const years = [""]; for (let y = new Date().getFullYear() + 1; y >= 1940; y--) years.push(String(y));
  let genreOptions = CATALOG_GENRES.options(type);
  if (kidsModeEnabled){
    const kidGenres = type === "tv"
      ? ["animation","family","kids","action-adventure","comedy","sci-fi-fantasy"]
      : ["animation","family","adventure","comedy","fantasy","science-fiction","music"];
    genreOptions = genreOptions.filter(g => kidGenres.includes(g.slug));
  }
  const active = [];
  if (genreName) active.push([genreName, link({genre:""})]);
  if (networkName) active.push([networkName, link({network:""})]);
  if (lang) active.push([LANGUAGES.find(x => x[0] === lang)?.[1] || lang.toUpperCase(), link({original_language:""})]);
  if (yr) active.push([yr, link({year:""})]);
  if (sortKey !== "popular") active.push([SORT_OPTIONS[type].find(x => x[0] === sortKey)?.[1] || sortKey, link({sort:""})]);
  app.innerHTML = `<div class="page catalog-page">
    ${UI.breadcrumbs ? UI.breadcrumbs([{label:"Inicio", href:"#/"}, {label}], {static:isTvMode}) : ""}
    <div class="catalog-head"><div><h1>${esc(title)}</h1><p class="catalog-count muted" id="catalogCount">Cargando títulos…</p></div>
      <div class="tabs catalog-type-tabs"><a class="chip ${type === "movie" ? "on" : ""}" href="${catalogHref("movie", {})}">Películas</a><a class="chip ${type === "tv" ? "on" : ""}" href="${catalogHref("tv", {})}">Series</a></div></div>
    <div class="filters catalog-filters">
      <label>Orden<select id="fSort">${SORT_OPTIONS[type].map(([v,n]) => `<option value="${v}" ${v === sortKey ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <label>Año<select id="fYear">${years.map(y => `<option value="${y}" ${y === yr ? "selected" : ""}>${y || "Todos"}</option>`).join("")}</select></label>
      <label>Idioma<select id="fLang">${LANGUAGES.map(([v,n]) => `<option value="${v}" ${v === lang ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <label>Género<select id="fGenre"><option value="">Todos</option>${genreOptions.map(g => `<option value="${g.slug}" ${g.slug === genreSlug ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></label>
      ${type === "tv" ? `<label>Plataforma<select id="fNetwork"><option value="">Todas</option>${CATALOG_NETWORKS.options().map(n => `<option value="${n.slug}" ${n.slug === networkSlug ? "selected" : ""}>${esc(n.name)}</option>`).join("")}</select></label>` : ""}
    </div>
    <div class="chips genre-chips"><a class="chip ${genreSlug ? "" : "on"}" href="${link({genre:""})}">Todos</a>${genreOptions.map(g => `<a class="chip ${g.slug === genreSlug ? "on" : ""}" href="${link({genre:g.slug})}">${esc(g.name)}</a>`).join("")}</div>
    ${active.length ? `<div class="active-chips"><span>Filtros:</span>${active.map(([name, href]) => `<a class="chip on" href="${href}">${esc(name)} ×</a>`).join("")}<a class="clear-filters" href="${catalogHref(type, {})}">Limpiar todo</a></div>` : ""}
    <div class="grid catalog-grid" id="grid"></div></div>`;
  $("#fSort").onchange = e => location.hash = link({sort:e.target.value});
  $("#fYear").onchange = e => location.hash = link({year:e.target.value});
  $("#fLang").onchange = e => location.hash = link({original_language:e.target.value});
  $("#fGenre").onchange = e => location.hash = link({genre:e.target.value});
  const networkSelect = $("#fNetwork"); if (networkSelect) networkSelect.onchange = e => location.hash = link({network:e.target.value});
  const params = {sort_by:sort, include_adult:false};
  if (genreId) params.with_genres = genreId;
  if (networkId) params.with_networks = networkId;
  if (lang) params.with_original_language = lang;
  if (yr) params[type === "movie" ? "primary_release_year" : "first_air_date_year"] = yr;
  if (sortKey === "top-rated") params["vote_count.gte"] = 200;
  if (sortKey === "upcoming"){ params["primary_release_date.gte"] = today; params.region = REGION; }
  infiniteGrid($("#grid"), "/discover/" + type, params, type, x => x.poster_path && x.media_type !== "person", null, {
    page:Number(q.get("page")) || 1,
    countSelector:"#catalogCount",
    render:(item, index) => card(item, type, { rank:0, extended:q.get("view") === "extendido" })
  });
}

function trending(q){
  const win = q.get("time") === "week" ? "week" : "day";
  const mediaParam = q.get("tipo") || "todas";
  const media = mediaParam === "pelicula" ? "movie" : mediaParam === "serie" ? "tv" : "all";
  const winLabel = win === "week" ? "esta semana" : "hoy";
  document.title = `Tendencias ${winLabel} — NOVAPELIS`;
  setSeo(`Tendencias ${winLabel} — NOVAPELIS`, "Consulta las películas y series más populares del momento.", "/tendencias");
  const link = (time, tipo) => `#/tendencias?time=${time}&tipo=${tipo}`;
  app.innerHTML = `<div class="page catalog-page">
    ${UI.breadcrumbs ? UI.breadcrumbs([{label:"Inicio", href:"#/"}, {label:"Tendencias"}], {static:isTvMode}) : ""}
    <div class="catalog-head"><div><h1>Tendencias ${win === "week" ? "semanales" : "de hoy"}</h1><p class="catalog-count muted" id="catalogCount">Cargando títulos…</p></div></div>
    <div class="tabs"><a class="chip ${win === "day" ? "on" : ""}" href="${link("day", mediaParam)}">Hoy</a><a class="chip ${win === "week" ? "on" : ""}" href="${link("week", mediaParam)}">Semanal</a></div>
    <div class="tabs"><a class="chip ${mediaParam === "todas" ? "on" : ""}" href="${link(win, "todas")}">Todos</a><a class="chip ${mediaParam === "pelicula" ? "on" : ""}" href="${link(win, "pelicula")}">Películas</a><a class="chip ${mediaParam === "serie" ? "on" : ""}" href="${link(win, "serie")}">Series</a></div>
    <div class="grid catalog-grid ranking-grid" id="grid"></div></div>`;
  infiniteGrid($("#grid"), `/trending/${media}/${win}`, {}, media === "all" ? undefined : media, x => x.poster_path && x.media_type !== "person", null, {
    countSelector:"#catalogCount",
    render:(item, index) => card(item, media === "all" ? item.media_type : media, { rank:index + 1 })
  });
}

function kidsCatalogPage(){
  const L = LISTS.infantiles;
  document.title = "Infantil — NOVAPELIS";
  setSeo("Infantil — NOVAPELIS", "Películas y series aptas para toda la familia, con clasificación familiar verificada.", "/lista/infantiles");
  const tabs = `<div class="tabs">${L.tabs.map(x => `<a class="chip ${x === "infantiles" ? "on" : ""}" href="#/lista/${x}">${esc(LISTS[x].t)}</a>`).join("")}</div>`;
  const rowsHTML = KIDS_ROWS.map(row => `<section class="row media-row kids-block kids-row" data-kids-row="${row.id}"><div class="rhead"><h2>${esc(row.title)}</h2></div><div class="rwrap"><div class="scroller">${skel(8)}</div></div></section>`).join("");
  app.innerHTML = `<div class="page catalog-page">
    ${UI.breadcrumbs ? UI.breadcrumbs([{label:"Inicio", href:"#/"},{label:"Infantil"}], {static:isTvMode}) : ""}
    <div class="catalog-head"><div><h1>Infantil</h1><p class="muted">Contenido familiar: sin terror, crimen, romance ni animación para adultos.</p></div></div>
    ${tabs}
    ${rowsHTML}
    <section class="block kids-block"><div class="rhead"><h2>Películas</h2><span id="kidsMovieCount" class="catalog-count muted">Cargando títulos…</span></div><div class="grid catalog-grid" id="kidsMoviesGrid"></div></section>
    <section class="block kids-block"><div class="rhead"><h2>Series</h2><span id="kidsSeriesCount" class="catalog-count muted">Cargando títulos…</span></div><div class="grid catalog-grid" id="kidsSeriesGrid"></div></section>
  </div>`;
  const token = routeToken;
  KIDS_ROWS.forEach(async row => {
    const sec = app.querySelector(`[data-kids-row="${row.id}"]`);
    if (!sec) return;
    try{
      const d = await api(row.path, row.p ? row.p() : {});
      if (token !== routeToken || !sec.isConnected) return;
      const raw = d.results || [];
      if (!raw.length){ sec.remove(); return; }
      const sc = $(".scroller", sec);
      const items = raw.filter(x => x.poster_path && x.adult !== true && isReleased(x) && isChildCatalogItem(x, row.type)).slice(0, 12);
      if (!items.length){ sc.innerHTML = '<div class="empty">No hay títulos disponibles.</div>'; return; }
      sc.innerHTML = items.map(it => card(it, row.type)).join("");
      UI.updateRowArrows?.(sec);
    }catch(e){
      if (token === routeToken && sec.isConnected){ const sc = $(".scroller", sec); if (sc) sc.innerHTML = '<div class="err">No se pudo cargar esta sección.</div>'; }
    }
  });
  // Doble blindaje: filtros del servidor (géneros/edad) + descarte local de
  // adultos y animación para adultos.
  const safeMovie = x => x.poster_path && x.adult !== true && isReleased(x) && isChildCatalogItem(x, "movie");
  const safeSeries = x => x.poster_path && x.adult !== true && isReleased(x) && isChildCatalogItem(x, "tv");
  infiniteGrid($("#kidsMoviesGrid"), "/discover/movie", {
    with_genres:KIDS_MOVIE_GENRES, without_genres:KIDS_EXCLUDED_GENRES, include_adult:false,
    certification_country:"US", "certification.lte":KIDS_MOVIE_CERT_MAX, sort_by:"popularity.desc"
  }, "movie", safeMovie, null, {countSelector:"#kidsMovieCount", syncPage:false});
  infiniteGrid($("#kidsSeriesGrid"), "/discover/tv", {
    with_genres:KIDS_TV_GENRES, without_genres:KIDS_TV_EXCLUDED_GENRES, include_adult:false,
    certification_country:"US", "certification.lte":KIDS_TV_CERT_MAX, sort_by:"popularity.desc"
  }, "tv", safeSeries, null, {countSelector:"#kidsSeriesCount", syncPage:false});
}

function listPage(k){
  const L = LISTS[k];
  if (!L) return notFound();
  if (k === "infantiles") return kidsCatalogPage();
  document.title = L.t + " — NOVAPELIS";
  setSeo(L.t + " — NOVAPELIS", `Explora ${L.t} en NOVAPELIS.`, k === "infantiles" ? "/lista/infantiles" : "/" + k);
  const tabs = L.tabs ? `<div class="tabs">${L.tabs.map(x => `<a class="chip ${x === k ? "on" : ""}" href="#/lista/${x}">${esc(LISTS[x].t)}</a>`).join("")}</div>` : "";
  app.innerHTML = `<div class="page"><h1>${esc(L.t)}</h1>${tabs}<div class="grid" id="grid"></div></div>`;
  infiniteGrid($("#grid"), L.path, L.p ? L.p() : {}, L.type, x => x.poster_path && (!kidsModeEnabled || isChildCatalogItem(x,L.type)));
}

function search(q){
  const query = (q.get("q") || "").trim();
  const tipoParam = ["pelicula","serie","persona"].includes(q.get("tipo")) ? q.get("tipo") : ["movie","tv","person"].includes(q.get("tipo")) ? ({movie:"pelicula",tv:"serie",person:"persona"}[q.get("tipo")]) : "todas";
  const tipo = tipoParam === "pelicula" ? "movie" : tipoParam === "serie" ? "tv" : tipoParam === "persona" ? "person" : "multi";
  const quickLinks = kidsModeEnabled ? [["Películas infantiles","#/explorar?tipo=pelicula&genre=family"],["Series infantiles","#/explorar?tipo=serie&genre=kids"],["Animación","#/explorar?tipo=pelicula&genre=animation"]] : [["Tendencias","#/tendencias"],["Acción","#/explorar?tipo=pelicula&genre=action"],["Anime","#/explorar?tipo=serie&genre=animation"],["Ciencia ficción","#/explorar?tipo=pelicula&genre=science-fiction"],["Comedia","#/explorar?tipo=pelicula&genre=comedy"],["Terror","#/explorar?tipo=pelicula&genre=horror"],["Doramas","#/explorar?tipo=serie&original_language=ko"]];
  document.title = `Buscar: ${query} — NOVAPELIS`;
  setSeo(query ? `Buscar: ${query} — NOVAPELIS` : "Buscar — NOVAPELIS", query ? `Resultados de búsqueda para ${query} en NOVAPELIS.` : "Busca películas, series y personas.", "/buscar", null, "noindex, follow");
  const form = `<form class="search-page-form" id="searchForm" autocomplete="off"><input id="searchQuery" type="search" value="${esc(query)}" ${isTvMode ? "readonly" : ""} placeholder="Buscar películas, series o actores" aria-label="Buscar películas, series o actores"><button type="button" class="btn ghost search-clear" data-search-clear aria-label="Limpiar búsqueda">✕ Limpiar</button><button class="btn primary" type="submit">Buscar</button></form>`;
  if (!query){
    app.innerHTML = `<div class="page search-page"><h1>Buscar</h1>${form}<p class="muted">Escribí un título${kidsModeEnabled ? " infantil o familiar" : ", una serie o el nombre de un actor"}.</p><nav class="search-quick-links" aria-label="Búsquedas rápidas">${quickLinks.map(([label,href])=>`<a class="chip" href="${href}">${label}</a>`).join("")}</nav></div>`;
    bindSearchForm();
    return;
  }
  const l = t => `#/buscar?q=${encodeURIComponent(query)}&tipo=${t}`;
  app.innerHTML = `<div class="page search-page"><h1>Resultados para “${esc(query)}”</h1>${form}
    <p class="catalog-count muted" id="searchCount">Buscando…</p>
    <div class="tabs">${[["todas","Todo"],["pelicula","Películas"],["serie","Series"],...(kidsModeEnabled?[]:[["persona","Personas"]])].map(([v, n]) => `<a class="chip ${v === tipoParam ? "on" : ""}" href="${l(v)}">${n}</a>`).join("")}</div>
    <div class="grid" id="grid"></div></div>`;
  bindSearchForm();
  infiniteGrid($("#grid"), "/search/" + tipo, {query, include_adult:false}, tipo === "multi" ? undefined : tipo, x => (x.poster_path || x.profile_path) && (!kidsModeEnabled || isChildCatalogItem(x, tipo === "multi" ? x.media_type : tipo)), null, {
    countSelector:"#searchCount",
    render:(item, index) => tipo === "person" || item.media_type === "person" ? personCard(item) : card(item, tipo === "multi" ? item.media_type : tipo, { rank:index + 1 })
  });
}
function bindSearchForm(){
  const input = $("#searchQuery");
  if (input && isTvMode) input.addEventListener("click", () => {
    if (!input.readOnly) return;
    input.readOnly = false; input.blur(); input.focus();
  });
  $("[data-search-clear]")?.addEventListener("click", () => {
    const current = $("#searchQuery");
    if (location.hash === "#/buscar" || location.hash === "#/buscar?"){
      if (current){ current.value = ""; current.readOnly = false; current.focus({preventScroll:true}); }
      return;
    }
    location.hash = "#/buscar";
  });
  $("#searchForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const value = $("#searchQuery")?.value.trim();
    if (value) location.hash = `#/buscar?q=${encodeURIComponent(value)}`;
  });
  if (input) requestAnimationFrame(() => { if (input.isConnected) input.focus({preventScroll:true}); });
}

function pickVideo(list = []){
  const yt = list.filter(v => v.site === "YouTube");
  const rank = v => (v.type === "Trailer" ? 0 : v.type === "Teaser" ? 1 : 2) + (v.iso_639_1 === "es" ? 0 : 3) + (v.official ? 0 : .5);
  return yt.sort((a, b) => rank(a) - rank(b))[0];
}
async function playTrailer(type, id){
  try{
    const d = await api(`/${type}/${id}/videos`, {include_video_language:"es,en,null"});
    const v = pickVideo(d.results);
    if (!v) return toast("No hay tráiler disponible.");
    playVideo(v.key);
  }catch(e){ toast("No se pudo cargar el tráiler."); }
}
function playVideo(key){ openModal(`<div class="vid"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&rel=0" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`, "wide"); }

function getCert(d, type){
  if (type === "movie"){
    const r = d.release_dates?.results || [];
    for (const c of [REGION, "US"]){ const x = r.find(a => a.iso_3166_1 === c); const cert = x?.release_dates?.find(z => z.certification)?.certification; if (cert) return cert; }
  } else {
    const r = d.content_ratings?.results || [];
    for (const c of [REGION, "US"]){ const x = r.find(a => a.iso_3166_1 === c); if (x?.rating) return x.rating; }
  }
  return "";
}
function isChildApprovedDetail(data,type){
  if (data.adult === true) return false;
  const genres = (data.genres || []).map(g => g.id);
  if (!isChildContentGenres(type, genres) || !isChildGenres(type, genres)) return false;
  let cert = "";
  if (type === "movie"){
    const us = (data.release_dates?.results || []).find(a => a.iso_3166_1 === "US");
    cert = String(us?.release_dates?.find(z => z.certification)?.certification || "").trim();
  } else {
    const us = (data.content_ratings?.results || []).find(a => a.iso_3166_1 === "US");
    cert = String(us?.rating || "").trim();
  }
  if (!cert) cert = getCert(data, type).trim();
  if (!cert) return true;
  return type === "tv"
    ? /^(ATP|G|PG|U|AL|0|TV-Y|TV-Y7|TV-G|TV-PG)$/i.test(cert)
    : /^(ATP|G|PG|U|AL|0)$/i.test(cert);
}
function providersHTML(p){
  if (!p) return `<p class="muted">No hay información de plataformas para ${esc(REGIONS[REGION] || REGION)}.</p>`;
  const grp = (arr, label) => arr?.length ? `<div class="pgroup"><h4>${label}</h4><div class="plist">${arr.map(x => `<a href="${esc(p.link)}" target="_blank" rel="noopener" class="prov" title="${esc(x.provider_name)}"><img loading="lazy" src="${img(x.logo_path, "w92")}" alt=""><span>${esc(x.provider_name)}</span></a>`).join("")}</div></div>` : "";
  const h = grp(p.flatrate, "Suscripción") + grp(p.free, "Gratis") + grp(p.ads, "Gratis con anuncios") + grp(p.rent, "Alquiler") + grp(p.buy, "Compra");
  return h || `<p class="muted">Sin plataformas disponibles en esta región.</p>`;
}

async function detail(type, id, options = {}){
  const numericId = String(id).match(/^\d+/)?.[0] || "";
  if (!numericId) return notFound();
  id = numericId;
  const t = routeToken;
  app.innerHTML = `<div class="dsk"></div>`;
  const append = ["videos","credits","recommendations","similar","watch/providers","external_ids","keywords", type === "movie" ? "release_dates" : "content_ratings"].join(",");
  let d;
  try{ d = await api(`/${type}/${id}`, {append_to_response:append, include_video_language:"es,en,null"}); }
  catch(e){ if (t === routeToken) notFound(); return; }
  if (t !== routeToken) return;
  if (kidsModeEnabled && !isChildApprovedDetail(d,type)){
    app.innerHTML = `<div class="page"><h1>No disponible en modo infantil</h1><p class="muted">Este título no tiene una clasificación infantil confirmada.</p><a class="btn primary" href="#/">Volver al inicio</a></div>`; return;
  }
  currentDetailContext = {id,type,title:titleOf(d),runTime:Number(d.episode_run_time?.[0]) || 45,posterPath:d.poster_path || "",backdropPath:d.backdrop_path || d.poster_path || ""};
  const overviewFallback = !d.overview ? api(`/${type}/${id}`, {language:"en-US"}).catch(() => null) : null;
  remember(d, type);
  const title = titleOf(d);
  const currentParts=parseHash().parts;
  const expectedSlug = `${id}-${encodeURIComponent(slugifyTitle(title))}`;
  if (currentParts[1] !== expectedSlug) history.replaceState(null,"",`/#/${publicType(type)}/${expectedSlug}`);
  const overlayPlayback = isNativeApp() || isTvMode;
  const tvApp = isNativeApp() && isTvMode;
  const tvDetail = Boolean(isTvMode);
  document.title = title + " — NOVAPELIS";
  const canonicalPath = `/${type === "tv" ? "serie" : "pelicula"}/${id}`;
  setSeo(`${title} — NOVAPELIS`, d.overview || `${title}: ficha, reparto, tráiler y más información.`, canonicalPath, {"@context":"https://schema.org","@type":type === "tv" ? "TVSeries" : "Movie",name:title,description:d.overview || "",image:img(d.poster_path,"w500"),datePublished:d.release_date || d.first_air_date,aggregateRating:d.vote_average ? {"@type":"AggregateRating",ratingValue:d.vote_average,ratingCount:d.vote_count} : undefined});
  const otitle = d.original_title || d.original_name;
  const futureRelease = Boolean(CINE.isFutureRelease?.(d));
  const cert = getCert(d, type);
  const trailer = pickVideo(d.videos?.results);
  const fav = isFav(type, d.id);
  const facts = [
    `<span class="rating">★ ${score(d.vote_average)}</span><span class="muted">(${(d.vote_count || 0).toLocaleString("es-AR")} votos)</span>`,
    cert ? `<span class="cert">${esc(cert)}</span>` : "",
    type === "movie" ? (d.runtime ? `<span>${fmtRuntime(d.runtime)}</span>` : "") : `<span>${d.number_of_seasons || 0} temporada${d.number_of_seasons === 1 ? "" : "s"} · ${d.number_of_episodes || 0} episodios</span>`,
    `<span>${fmtDate(d.release_date || d.first_air_date)}</span>`
  ].join("");
  const crew = d.credits?.crew || [];
  const crewBits = [];
  if (type === "movie"){
    const dir = crew.filter(c => c.job === "Director"), wr = crew.filter(c => ["Screenplay","Writer","Novel"].includes(c.job)).slice(0, 3);
    dir.forEach(c => crewBits.push(`<a href="#/person/${c.id}"><b>${esc(c.name)}</b><span>Dirección</span></a>`));
    wr.forEach(c => crewBits.push(`<a href="#/person/${c.id}"><b>${esc(c.name)}</b><span>${c.job === "Novel" ? "Novela" : "Guion"}</span></a>`));
  } else {
    (d.created_by || []).forEach(c => crewBits.push(`<a href="#/person/${c.id}"><b>${esc(c.name)}</b><span>Creación</span></a>`));
  }
  const cast = (d.credits?.cast || []).slice(0, 24).map(p => personCard(p)).join("");
  const defaultOverlayTab = tvDetail ? "similares" : (cast ? "reparto" : "similares");
  const vids = (d.videos?.results || []).filter(v => v.site === "YouTube").slice(0, 12)
    .map(v => `<div class="vcard" role="button" tabindex="0" data-act="video" data-key="${esc(v.key)}"><div class="vthumb"><img loading="lazy" src="https://i.ytimg.com/vi/${esc(v.key)}/hqdefault.jpg" alt=""></div><div class="ctitle">${esc(v.name)}</div><div class="cmeta">${esc(v.type)}</div></div>`).join("");
  const kidFilter = x => x.poster_path && (!kidsModeEnabled || isChildCatalogItem(x, type));
  const recs = (d.recommendations?.results || []).filter(kidFilter).map(x => card(x, type)).join("");
  const sim = (d.similar?.results || []).filter(kidFilter).map(x => card(x, type)).join("");
  const seasons = type === "tv" ? (d.seasons || []).filter(s => s.season_number > 0) : [];
  const seasonList = seasons.length ? seasons : (d.seasons || []);
  const requestedSeason = Number(options.season) || 0;
  const initialSeason = seasonList.find(s => s.season_number === requestedSeason) || seasonList.find(s => s.season_number === 1) || seasonList[0];
  const initialSeasonNumber = initialSeason?.season_number || 1;
  const initialEpisodeCount = initialSeason?.episode_count || 1;
  const initialEpisodeNumber = Number(options.episode) || 0;
  const episodeBrowserHTML = type === "tv" ? `<section class="episode-browser ${overlayPlayback ? "episode-browser-app" : ""}" aria-label="Capítulos de la serie">
      <div class="episode-browser-head"><label class="season-picker">Temporada<select id="playSeason">${seasonList.map(s => `<option value="${s.season_number}" data-episodes="${s.episode_count}" ${s.season_number === initialSeasonNumber ? "selected" : ""}>${esc(s.name)}</option>`).join("") || '<option value="1" data-episodes="1">Temporada 1</option>'}</select></label>
        <div><h3>Episodios</h3><p id="episodeSeasonLabel">Temporada ${initialSeasonNumber} · Elegí un capítulo para reproducir.</p></div>
      </div><div class="episode-list" id="episodeList" aria-live="polite"></div></section>` : "";

  const plainDetailMeta = Boolean(tvDetail);
  const genreChips = (d.genres || []).map(g => plainDetailMeta ? `<span class="detail-plain-meta">${esc(g.name)}</span>` : `<span class="chip genre-chip">${esc(g.name)}</span>`).join("");
  const networkChips = type === "tv" ? (d.networks || []).map(n => {
    if (plainDetailMeta) return `<span class="detail-plain-meta">${esc(n.name)}</span>`;
    const slug = CATALOG_NETWORKS.slugFor(n.id);
    return slug ? `<a class="chip" href="${catalogHref("tv", {network:slug})}">${esc(n.name)}</a>` : `<span class="chip">${esc(n.name)}</span>`;
  }).join("") : "";
  app.innerHTML = `
  ${UI.breadcrumbs ? UI.breadcrumbs([{label:"Inicio", href:"#/"},{label:type === "tv" ? "Series" : "Películas", href:type === "tv" ? "#/series" : "#/peliculas"},{label:title}], {static:isTvMode}) : ""}
  <section class="dhero" style="background-image:url('${img(d.backdrop_path, "w1280")}')">
    <div class="dinner">
      <div class="dposter">${d.poster_path ? `<img src="${img(d.poster_path, "w500")}" alt="">` : `<div class="noimg" style="aspect-ratio:2/3">${esc(title)}</div>`}</div>
      <div class="dinfo">
        <div class="detail-badges"><span class="tag">${typeName(type)} ${year(d)}</span></div>
        <h1>${esc(title)}</h1>
        ${otitle && otitle !== title ? `<div class="otitle">${esc(otitle)}</div>` : ""}
        <div class="facts">${facts}</div>
        <div class="chips${plainDetailMeta ? " detail-meta-plain" : ""}">${genreChips}${networkChips}</div>
        ${d.tagline ? `<p class="tagline">“${esc(d.tagline)}”</p>` : ""}
        <p class="overview"${d.overview ? "" : ' style="display:none"'}>${esc(d.overview || "")}</p>
        <div class="actions">
          ${futureRelease ? '<span class="btn primary future-cta" role="status">Próximamente</span>' : `<button type="button" class="btn primary" tabindex="0" data-act="play-detail" data-tab="ver" data-target="player-${d.id}" data-type="${type}" data-id="${d.id}">▶ Reproducir</button>`}
          ${canUseOfflineDownloads() ? offlineDownloadButton({tmdbId:d.id, mediaType:type, title, posterPath:d.poster_path || ""}) : ""}
          ${isTvMode ? "" : `<button class="btn ghost ${fav ? "fav-on" : ""}" data-act="fav" data-type="${type}" data-id="${d.id}">${fav ? "✓ En Mi lista" : "+ Mi lista"}</button>`}
          ${tvApp ? "" : '<button class="btn ghost" data-act="share">↗ Compartir</button>'}
        </div>
        ${crewBits.length && !tvDetail ? `<div class="crew">${crewBits.join("")}</div>` : ""}
      </div>
    </div>
  </section>
  ${overlayPlayback && type === "tv" ? episodeBrowserHTML : ""}
  ${isTvMode ? "" : `<nav class="detail-tabs" role="tablist" aria-label="Secciones del título">
    ${(overlayPlayback ? [["reparto","Reparto"],["similares","Similares"],["trailer","Tráiler"]] : [["ver","Ver"],["reparto","Reparto"],["similares","Similares"],["trailer","Tráiler"]]).map(([key,label], i) => { const active = overlayPlayback ? key === defaultOverlayTab : i === 0; return `<button class="detail-tab ${active ? "active" : ""}" role="tab" aria-selected="${active}" data-detail-tab="${key}">${label}</button>`; }).join("")}
  </nav>`}
  ${overlayPlayback ? "" : `<section class="detail-panel" id="panel-ver" role="tabpanel">
    <h2 class="player-title">Ver ahora: ${esc(title)}</h2>
    ${type === "tv" ? episodeBrowserHTML : ""}
    ${futureRelease ? '<p class="future-detail-note">Este título todavía no está disponible para reproducir.</p>' : `<div class="player-frame player-poster-frame" id="player-${d.id}" style="--player-poster:url('${img(d.backdrop_path || d.poster_path, "original")}')"><iframe src="about:blank" title="Reproductor de video" tabindex="0" width="100%" height="100%" frameBorder="0" allowFullScreen allow="autoplay; fullscreen; picture-in-picture; encrypted-media; remote-playback" referrerPolicy="origin"></iframe><button type="button" class="player-poster-play" data-act="play-detail" data-tab="ver" data-target="player-${d.id}" data-type="${type}" data-id="${d.id}" aria-label="Reproducir ${esc(title)}">▶</button></div>`}
  </section>`}
  ${tvDetail ? "" : `<section class="detail-panel" id="panel-reparto" role="tabpanel" ${overlayPlayback && defaultOverlayTab === "reparto" ? "" : "hidden"}>${staticRow("Reparto", cast)}${tvApp && crewBits.length ? `<section class="block"><h2>${type === "movie" ? "Dirección y guion" : "Creación"}</h2><div class="crew">${crewBits.join("")}</div></section>` : ""}</section>`}
  <section class="detail-panel" id="panel-similares" role="tabpanel" ${isTvMode || (overlayPlayback && defaultOverlayTab === "similares") ? "" : "hidden"}>${staticRow("Recomendadas", recs)}${staticRow("Títulos similares", sim)}${(isTvMode || (overlayPlayback && defaultOverlayTab === "similares")) && !recs && !sim ? '<section class="block"><p class="muted">No hay títulos similares disponibles.</p></section>' : ""}</section>
  ${isTvMode ? "" : `<section class="detail-panel" id="panel-trailer" role="tabpanel" hidden>${staticRow("Tráileres y videos", vids)}</section>`}`;
  if (overviewFallback) overviewFallback.then(en => {
    if (t !== routeToken || !en?.overview) return;
    const el = $(".dhero .overview");
    if (el){ el.textContent = en.overview; el.style.display = ""; }
  }).catch(() => {});
  $$("[data-detail-tab]").forEach(tab => tab.onclick = () => activateDetailTab(tab.dataset.detailTab));
  const playerFrame = $(`#player-${d.id} iframe`);
  // TV (body.tv-mode): ▶ Reproducir es el foco inicial de la ficha. Reintentos
  // breves por si el layout tarda un frame; el botón ya lleva tabindex="0" y
  // Enter/OK se despacha de forma explícita en el listener global de teclas.
  if (isTvMode){
    let focusTries = 0;
    const focusPlay = () => {
      if (t !== routeToken) return;
      const play = $("[data-act='play-detail']");
      if (!play){ if (++focusTries < 12) setTimeout(focusPlay, 90); return; }
      if (!play.getClientRects().length && ++focusTries < 12){ setTimeout(focusPlay, 90); return; }
      play.setAttribute("tabindex", "0");
      try { play.focus({preventScroll:true}); } catch(e){}
      play.scrollIntoView?.({block:"nearest", inline:"nearest"});
    };
    requestAnimationFrame(focusPlay);
  }
  if (type === "tv"){
    const seasonSel = $("#playSeason");
    const updateEpisodes = () => {
      const label = $("#episodeSeasonLabel"); if (label) label.textContent = `Temporada ${seasonSel.value} · Elegí un capítulo para reproducir.`;
      const seasonSlug = `${d.id}-${encodeURIComponent(slugifyTitle(title))}`;
      history.replaceState(null, "", `#/serie/${seasonSlug}/temporada-${seasonSel.value}`);
      loadSeason(d.id, seasonSel.value);
    };
    seasonSel.onchange = updateEpisodes;
    loadSeason(d.id, initialSeasonNumber, initialEpisodeNumber);
    if (options.play) requestAnimationFrame(() => startDetailPlayback(d.id, "tv", initialSeasonNumber, initialEpisodeNumber || 1));
  }
}
function activateDetailTab(key){
  if (!document.getElementById(`panel-${key}`)) return;
  $$("[data-detail-tab]").forEach(tab => { const active = tab.dataset.detailTab === key; tab.classList.toggle("active", active); tab.setAttribute("aria-selected", String(active)); });
  $$(".detail-panel").forEach(panel => { panel.hidden = panel.id !== `panel-${key}`; });
}
async function loadSeason(id, n, currentEpisode = 0){
  const numericId = String(id).match(/^\d+/)?.[0] || "";
  const t = routeToken, request = ++episodeRequestToken, box = $("#episodeList");
  if (!box || !numericId) return;
  id = numericId;
  box.innerHTML = '<p class="episode-empty">Cargando capítulos…</p>';
  try{
    const s = await api(`/tv/${id}/season/${n}`);
    if (t !== routeToken || request !== episodeRequestToken) return;
    currentEpisodeCount=(s.episodes||[]).length||currentEpisodeCount;
    const seriesTitle = currentDetailContext?.title || "";
    const seriesPoster = currentDetailContext?.posterPath || "";
    const offlineEpisodes = canUseOfflineDownloads();
    const downloadHTML = offlineEpisodes ? episode => offlineDownloadButton({tmdbId:id, mediaType:"tv", season:n, episode:episode.episode_number, title:`${seriesTitle} · T${n} E${episode.episode_number} ${episode.name || ""}`.trim(), posterPath:seriesPoster}) : null;
    const config = { seriesId:id, seriesTitle, season:Number(n) || 1, currentEpisode:Number(currentEpisode) || 0, isWatched:(season, ep) => isWatched(id, season, ep), downloadHTML };
    box.innerHTML = (s.episodes || []).map(e => UI.episodeCard
      ? UI.episodeCard(e, config)
      : `<a class="episode-card ${isWatched(id, n, e.episode_number) ? "watched" : ""}" href="${episodeHref(id, seriesTitle, n, e.episode_number)}" data-season="${n}" data-episode="${e.episode_number}"><span class="episode-thumb">${e.still_path ? `<img loading="lazy" src="${img(e.still_path, "w300")}" alt="">` : '<span class="episode-thumb-fallback"></span>'}</span><span class="episode-meta"><span class="episode-number">E${String(e.episode_number).padStart(2, "0")}</span><strong>${esc(e.name || "Episodio " + e.episode_number)}</strong></span></a>`
    ).join("") || '<p class="episode-empty">No hay capítulos disponibles para esta temporada.</p>';
  }catch(e){ if (t === routeToken && request === episodeRequestToken) box.innerHTML = '<p class="episode-empty">No se pudieron cargar los capítulos. Vuelve a elegir la temporada para reintentar.</p>'; }
}
async function episodeView(id, season, episode, slug){
  const t = routeToken;
  app.innerHTML = '<div class="dsk"></div>';
  let d;
  try{ d = await api(`/tv/${id}`, {append_to_response:"credits,videos,recommendations,external_ids", include_video_language:"es,en,null"}); }
  catch(e){ if (t === routeToken) notFound(); return; }
  if (t !== routeToken) return;
  const epOverviewFallback = !d.overview ? api(`/tv/${id}`, {language:"en-US"}).catch(() => null) : null;
  if (t !== routeToken) return;
  if (kidsModeEnabled && !isChildApprovedDetail(d, "tv")){ app.innerHTML = '<div class="page"><h1>No disponible en modo infantil</h1><a class="btn primary" href="#/">Volver al inicio</a></div>'; return; }
  let seasonData;
  try{ seasonData = await api(`/tv/${id}/season/${season}`); }
  catch(e){ if (t === routeToken) notFound(); return; }
  if (t !== routeToken) return;
  const episodes = (seasonData.episodes || []).slice().sort((a, b) => a.episode_number - b.episode_number);
  const index = episodes.findIndex(e => Number(e.episode_number) === Number(episode));
  if (index < 0) return notFound();
  const ep = episodes[index];
  const title = titleOf(d), seriesSlug = title;
  const numberLabel = `T${season} · E${episode}`;
  const runtime = Number(ep.runtime) || Number(d.episode_run_time?.[0]) || 0;
  const still = ep.still_path || d.backdrop_path || d.poster_path;
  const fav = isFav("tv", d.id);
  const prevEpisode = index > 0 ? episodes[index - 1] : null;
  const nextEpisode = index < episodes.length - 1 ? episodes[index + 1] : null;
  const seasonNumbers = (d.seasons || []).filter(s => s.season_number > 0).map(s => s.season_number);
  let prevSeason = null, nextSeason = null;
  if (!prevEpisode){
    const previous = seasonNumbers.filter(n => n < season).sort((a, b) => b - a)[0];
    if (previous){
      try{ const ps = await api(`/tv/${id}/season/${previous}`); const list = (ps.episodes || []).slice().sort((a, b) => b.episode_number - a.episode_number); if (list[0]) prevSeason = { season:previous, episode:list[0].episode_number }; }catch(e){}
    }
  }
  if (!nextEpisode){
    const next = seasonNumbers.filter(n => n > season).sort((a, b) => a - b)[0];
    if (next){
      try{ const ns = await api(`/tv/${id}/season/${next}`); const list = (ns.episodes || []).slice().sort((a, b) => a.episode_number - b.episode_number); if (list[0]) nextSeason = { season:next, episode:list[0].episode_number }; }catch(e){}
    }
  }
  if (t !== routeToken) return;
  currentDetailContext = {id:d.id, type:"tv", title, runTime:runtime || 45, posterPath:d.poster_path || "", backdropPath:d.backdrop_path || ep.still_path || d.poster_path || ""};
  remember(d, "tv");
  const seoTitle = `${title} — ${numberLabel}${ep.name ? ` · ${ep.name}` : ""} — NOVAPELIS`;
  document.title = seoTitle;
  setSeo(seoTitle, ep.overview || d.overview || `Episodio ${episode} de ${title}.`, `/serie/${id}`);
  const prev = prevEpisode ? { season, episode:prevEpisode.episode_number } : prevSeason;
  const next = nextEpisode ? { season, episode:nextEpisode.episode_number } : nextSeason;
  const navLink = (target, label, cls) => target ? `<a class="btn ghost episode-nav ${cls}" href="${episodeHref(id, seriesSlug, target.season, target.episode)}">${label}</a>` : "";
  const download = canUseOfflineDownloads() ? offlineDownloadButton({tmdbId:id, mediaType:"tv", season, episode, title:`${title} · T${season} E${episode} ${ep.name || ""}`.trim(), posterPath:d.poster_path || ""}) : "";
  app.innerHTML = `<article class="page episode-view">
    ${UI.breadcrumbs ? UI.breadcrumbs([{label:"Inicio", href:"#/"},{label:"Series", href:"#/series"},{label:title, href:detailHref("tv", d)},{label:numberLabel}], {static:isTvMode}) : ""}
    <div class="episode-view-grid">
      <div class="episode-view-media">${still ? `<img src="${img(still, "w1280")}" alt="${esc(ep.name || numberLabel)}">` : '<div class="episode-thumb-fallback"></div>'}</div>
      <div class="episode-view-info">
        <span class="tag">Serie · Temporada ${season} · Episodio ${episode}</span>
        <h1>${esc(title)}</h1>
        <h2>${esc(ep.name || `Episodio ${episode}`)}</h2>
        <div class="facts"><span class="rating">★ ${score(d.vote_average)}</span>${ep.air_date ? `<span>${fmtDate(ep.air_date)}</span>` : ""}${runtime ? `<span>${runtime} min</span>` : ""}${isWatched(id, season, episode) ? '<span class="episode-seen">✓ Visto</span>' : ""}</div>
        <p class="overview"${(ep.overview || d.overview) ? "" : ' style="display:none"'}>${esc(ep.overview || d.overview || "")}</p>
        <div class="actions">
          <button class="btn primary" type="button" data-act="episode-view-play" data-id="${id}" data-season="${season}" data-episode="${episode}" data-name="${esc(ep.name || "")}" data-runtime="${runtime}">▶ Reproducir episodio</button>
          ${download}
          ${isTvMode ? "" : `<button class="btn ghost ${fav ? "fav-on" : ""}" type="button" data-act="fav" data-type="tv" data-id="${id}">${fav ? "✓ En Mi lista" : "+ Mi lista"}</button>`}
        </div>
        <div class="episode-nav-row">${navLink(prev, "‹ Anterior", "prev")}${navLink(next, "Siguiente ›", "next")}</div>
        <a class="season-back" href="${detailHref("tv", d)}?temporada=${season}">Ver todos los episodios de la temporada ${season}</a>
      </div>
    </div>
    ${UI.breadcrumbs ? `<section class="block episode-other"><h2>Más episodios de la temporada</h2><div class="episode-grid">${episodes.map(e => UI.episodeCard ? UI.episodeCard(e, {seriesId:id, seriesTitle:title, season, currentEpisode:episode, isWatched:(s, n) => isWatched(id, s, n), downloadHTML:canUseOfflineDownloads() ? ep => offlineDownloadButton({tmdbId:id, mediaType:"tv", season, episode:ep.episode_number, title:`${title} · T${season} E${ep.episode_number} ${ep.name || ""}`.trim(), posterPath:d.poster_path || ""}) : null}) : "").join("")}</div></section>` : ""}
  </article>`;
  if (epOverviewFallback) epOverviewFallback.then(en => {
    if (t !== routeToken || !en?.overview) return;
    const el = $(".episode-view-info .overview");
    if (el){ el.textContent = en.overview; el.style.display = ""; }
  }).catch(() => {});
}
function filterEpisodeCards(query){
  const q = String(query || "").trim().toLocaleLowerCase("es");
  const cards = $$(".episode-card", $("#episodeList") || document);
  let visible = 0;
  cards.forEach(card => { const match = !q || card.dataset.search.includes(q); card.hidden = !match; if (match) visible++; });
  let empty = $("#episodeList .episode-empty");
  if (cards.length && !visible){
    if (!empty){ empty = document.createElement("p"); empty.className = "episode-empty"; $("#episodeList").append(empty); }
    empty.textContent = "No hay capítulos que coincidan con la búsqueda.";
    empty.hidden = false;
  } else if (empty && cards.length) empty.hidden = true;
}
function makePlayerContext(type,season,episode,metadata={}){
  const base=currentDetailContext || {id:"",type,title:"NOVAPELIS",runTime:45};
  if(type!=="tv") return {id:base.id,type,title:base.title,subtitle:"",runTime:0,next:null};
  const options=$$("#playSeason option"), found=options.findIndex(option=>Number(option.value)===Number(season)), current=found>=0?found:0;
  const seasonCount=Number(options[current]?.dataset.episodes)||currentEpisodeCount;
  let next=null;
  if(Number(episode)<seasonCount) next={season:Number(season),episode:Number(episode)+1};
  else if(options[current+1]) next={season:Number(options[current+1].value)||Number(season)+1,episode:1};
  const trigger=lastPlaybackTrigger?.closest?.(".episode-card") || $$(".episode-card").find(card=>Number(card.dataset.season)===Number(season)&&Number(card.dataset.episode)===Number(episode)), name=metadata.name || trigger?.querySelector(".episode-meta strong")?.textContent?.trim() || `Episodio ${episode}`;
  const runtime=Number(metadata.runtime)||Number(trigger?.dataset.runtime)||base.runTime||45;
  return {id:base.id,type,title:base.title,subtitle:`${season}x${episode} · ${name}`,runTime:runtime,season:Number(season)||1,episode:Number(episode)||1,next};
}
function sendPlayerContext(frame){ if(currentPlayerContext) frame?.contentWindow?.postMessage({type:"cinenova-player-context",context:currentPlayerContext},"*"); }
function playerDisplayTitle(context, season, episode){
  const title = String(context?.title || "NOVAPELIS").trim() || "NOVAPELIS";
  if (context?.type !== "tv") return title;
  const seasonNumber = Number(season) || 1, episodeNumber = Number(episode) || 1;
  const base = `${title} · ${seasonNumber}x${episodeNumber}`;
  const subtitle = String(context?.subtitle || "").trim();
  const prefix = `${seasonNumber}x${episodeNumber} · `;
  const episodeTitle = subtitle.startsWith(prefix) ? subtitle.slice(prefix.length).trim() : "";
  return episodeTitle ? `${base} — ${episodeTitle}` : base;
}
function destroyPlayerHls(player){
  if (!player) return;
  const hls = player._hls;
  player._hls = null;
  if (hls){ try { hls.destroy(); } catch(e){} }
}
function removeAppPlayerOverlays(){
  $$(".app-player-overlay").forEach(player => { destroyPlayerHls(player); player.remove(); });
  document.body.classList.remove("player-open");
}
/* ===== RESOLUCIÓN NATIVA DE STREAMS (APP: TV Y MÓVIL) ===== */
// Misma clave de respaldo que usa MainActivity cuando app-config.json no trae una.
let GATEWAY_API_KEY = "cinenova-dev-key";
function gatewaySourcesUrl(type, id, season, episode){
  // Base del gateway con el mismo respaldo que la Web (activeGatewayBaseUrl).
  const base = activeGatewayBaseUrl();
  const numericId = String(id ?? "").match(/\d+/)?.[0] || "";
  if (!base || !numericId) return "";
  const platform = isTvMode ? "cn_tv=1" : (isNativeApp() ? "cn_app=1" : "");
  const lpVersion = nativeLocalProxyVersion();
  const localProxy = lpVersion >= 2 ? `&lp=${Math.min(99, Math.floor(lpVersion))}` : "";
  const query = `lang=es-MX${platform ? `&${platform}` : ""}${localProxy}`;
  return type === "tv"
    ? `${base}/v1/sources/tv/${numericId}/${Number(season) || 1}/${Number(episode) || 1}?${query}`
    : `${base}/v1/sources/movie/${numericId}?${query}`;
}
/** Últimos candidatos crudos de /v1/sources por título: los reutiliza la descarga. */
const GATEWAY_SOURCES_CACHE = new Map();
const GATEWAY_SOURCES_CACHE_AT = new Map();
const GATEWAY_SOURCES_INFLIGHT = new Map();
const GATEWAY_SOURCES_FRESH_MS = 10 * 60 * 1000;
function gatewaySourcesCacheKey(type, id, season, episode){
  const numericId = String(id ?? "").match(/\d+/)?.[0] || "";
  if (!numericId) return "";
  return `${type}:${numericId}:${Number(season) || 1}:${Number(episode) || 1}`;
}
function cachedGatewaySources(type, id, season, episode, maxAgeMs){
  const key = gatewaySourcesCacheKey(type, id, season, episode);
  const cached = key ? GATEWAY_SOURCES_CACHE.get(key) : null;
  if (!Array.isArray(cached) || !cached.length) return null;
  if (maxAgeMs != null){
    const at = Number(GATEWAY_SOURCES_CACHE_AT.get(key)) || 0;
    if (!at || Date.now() - at > maxAgeMs) return null;
  }
  return cached;
}
function playableGatewayCandidates(list){
  return (Array.isArray(list) ? list : []).filter(item => item && (item.directUrl || item.url));
}
function prefetchGatewaySources(type, id, season, episode){
  if (!isTvMode && !isNativeApp()) return;
  if (cachedGatewaySources(type, id, season, episode, GATEWAY_SOURCES_FRESH_MS)) return;
  fetchGatewaySources(type, id, season, episode).catch(() => {});
}
function fetchGatewaySources(type, id, season, episode){
  const url = gatewaySourcesUrl(type, id, season, episode);
  if (!url) return Promise.resolve([]);
  const cacheKey = gatewaySourcesCacheKey(type, id, season, episode);
  // Prefetch de la ficha TV o repetición reciente: respuesta inmediata.
  const fresh = cachedGatewaySources(type, id, season, episode, GATEWAY_SOURCES_FRESH_MS);
  if (fresh) return Promise.resolve(playableGatewayCandidates(fresh));
  if (cacheKey && GATEWAY_SOURCES_INFLIGHT.has(cacheKey)) return GATEWAY_SOURCES_INFLIGHT.get(cacheKey);
  const task = (async () => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    // Un título nuevo puede tardar ~25-30 s en el primer scrape del VPS; el
    // puente Worker espera hasta 35 s, así que el cliente espera 40 s.
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch(e){} }, 40000) : 0;
    const requestOnce = async attempt => {
      const target = attempt > 0 ? url + (url.includes("?") ? "&" : "?") + `_r=${Date.now()}` : url;
      const started = Date.now();
      const res = await fetch(target, {
        headers: getVideoGatewayHeaders(),
        signal: controller ? controller.signal : undefined
      });
      const data = res.ok ? await res.json().catch(() => null) : null;
      const list = Array.isArray(data?.candidates) ? data.candidates : Array.isArray(data?.sources) ? data.sources : [];
      return { list, playable: playableGatewayCandidates(list), elapsed: Date.now() - started };
    };
    try{
      let result = await requestOnce(0);
      // Respuesta vacía rápida (caída transitoria del puente): un reintento.
      if (!result.playable.length && result.elapsed < 8000){
        await new Promise(resolve => setTimeout(resolve, 700));
        result = await requestOnce(1);
      }
      if (cacheKey && result.list.length){
        GATEWAY_SOURCES_CACHE.set(cacheKey, result.list);
        GATEWAY_SOURCES_CACHE_AT.set(cacheKey, Date.now());
      }
      if (result.playable.length) return result.playable;
      return playableGatewayCandidates(cachedGatewaySources(type, id, season, episode) || []);
    }catch(e){
      return playableGatewayCandidates(cachedGatewaySources(type, id, season, episode) || []);
    }finally{ clearTimeout(timer); }
  })();
  if (cacheKey){
    const tracked = task.finally(() => { GATEWAY_SOURCES_INFLIGHT.delete(cacheKey); });
    GATEWAY_SOURCES_INFLIGHT.set(cacheKey, tracked);
    return tracked;
  }
  return task;
}
/** Prioriza candidatos LAT manteniendo el orden original del gateway. */
function sortCandidatesByLanguage(list){
  return [...list].sort((a, b) => Number(String(b.language || "").toUpperCase() === "LAT")
    - Number(String(a.language || "").toUpperCase() === "LAT"));
}
function absoluteGatewayStreamUrl(raw){
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return "https:" + value;
  const base = VIDEO_GATEWAY_URL.replace(/\/+$/, "");
  if (!base) return "";
  return base + (value.startsWith("/") ? value : "/" + value);
}
function decodeBase64UrlText(raw){
  try{
    let s = String(raw || "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    const bin = atob(s);
    if (typeof TextDecoder === "function"){
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder("utf-8").decode(bytes);
    }
    return decodeURIComponent(bin.split("").map(c => "%" + ("0" + c.charCodeAt(0).toString(16)).slice(-2)).join(""));
  }catch(e){ return ""; }
}
/**
 * HLS ya extraído por el gateway (/p/hls?u=...&r=...&k=...): en app/TV se
 * decodifica la URL real del CDN y el proxy local la pide con Referer y
 * x-xvs-playback. El manifiesto y los segmentos salen directo del CDN: 0 bytes
 * de video por el VPS. Requiere createLocalStreamUrlWithHeaders (APK v1.8+).
 */
function localGatewayHlsUrl(candidate){
  if (!isNativeApp()) return "";
  try{
    const parsed = new URL(String(candidate?.url || "").trim(), location.href);
    if (!/\/p\/hls\/?$/.test(parsed.pathname)) return "";
    const target = decodeBase64UrlText(parsed.searchParams.get("u") || "");
    const referer = decodeBase64UrlText(parsed.searchParams.get("r") || "");
    const credential = decodeBase64UrlText(parsed.searchParams.get("k") || "");
    if (!/^https?:\/\//i.test(target)) return "";
    if (typeof window.CinenovaVault?.createLocalStreamUrlWithHeaders !== "function") return "";
    const headers = credential ? { "x-xvs-playback": credential } : {};
    const local = window.CinenovaVault.createLocalStreamUrlWithHeaders(
      target, referer, "", "", "", "hls", JSON.stringify(headers));
    return /^http:\/\/127\.0\.0\.1:\d+\//i.test(String(local || "")) ? String(local) : "";
  }catch(e){ return ""; }
}
/** Embed directo para el WebView oculto: directUrl, o el u= original si viene por /p/. */
function directEmbedUrlOf(candidate){
  const direct = String(candidate?.directUrl ?? "").trim();
  if (/^https?:\/\//i.test(direct)) return direct;
  const url = String(candidate?.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return "";
  try{
    const parsed = new URL(url, location.href);
    const inner = parsed.searchParams.get("u");
    if (inner && /^https?:\/\//i.test(inner)) return inner;
    let gatewayHost = "";
    try { gatewayHost = new URL(VIDEO_GATEWAY_URL).hostname; } catch(e){}
    if (parsed.pathname.includes("/p/") && (!gatewayHost || parsed.hostname === gatewayHost)) return "";
  }catch(e){}
  return url;
}
function candidateRefererOf(candidate){
  const headers = candidate?.headers || {};
  return String(candidate?.referer || headers.Referer || headers.referer || "").trim();
}
function candidateOriginOf(candidate){
  const headers = candidate?.headers || {};
  return String(candidate?.origin || headers.Origin || headers.origin || "").trim();
}
// Reproducción en vivo (Ruta A): ya no existe la vía del WebView oculto 1×1.
// Estos callbacks solo quedan como red de seguridad ante una respuesta tardía
// del extractor de Java: el stream se reproduce en el reproductor propio.
window.__onCinenovaEmbedResolved = (requestId, streamUrl, streamType) => {
  const state = tvPlayer;
  if (!state || !state.pendingId || requestId !== state.pendingId) return;
  state.pendingId = "";
  const url = String(streamUrl || "").trim();
  const pendingResume = Number(state.pendingResumeAt) || 0;
  state.pendingResumeAt = 0;
  if (!/^https?:\/\//i.test(url)){ tvNextCandidate(pendingResume); return; }
  // Conserva extractFallbackUrl/Key: si el stream local falla al reproducir,
  // tvRecoverCurrentServer reintenta el mismo servidor por el HLS del gateway.
  tvStartVideo(url, String(streamType || "").toLowerCase() === "mp4" ? "mp4" : "m3u8", {
    resumeAt: pendingResume,
    statusText: pendingResume > 0.5 ? "Reanudando…" : "Cargando película…",
    keepRecovery: false
  });
};
// Proveedores IP-locked: si la extracción en el dispositivo falla, se vuelve
// al mismo servidor por el HLS del gateway (proxy de segmentos) sin cambiar de
// candidato. Si falla una vez, se recuerda durante la sesión para no repetir.
const tvDeviceExtractFailures = new Set();
function tvShouldExtractOnDevice(candidate, gatewayUrl){
  if (!isNativeApp() || !gatewayUrl) return false;
  if (String(candidate?.kind || "").toLowerCase() !== "hls") return false;
  const server = String(candidate?.server || candidate?.label || "").toLowerCase();
  if (hasNativeLocalProxyV2()){
    const key2 = `lp2:${server || "generic"}`;
    if (tvDeviceExtractFailures.has(key2)) return false;
    return Boolean(directEmbedUrlOf(candidate));
  }
  const key = server.includes("vimeos") ? "vimeos" : server.includes("vidhide") ? "vidhide" : "";
  if (!key || tvDeviceExtractFailures.has(key)) return false;
  return Boolean(directEmbedUrlOf(candidate));
}
function tvTryExtractGatewayFallback(state, resumeAt){
  if (!state || state.extractFallbackTried) return false;
  const fallbackUrl = String(state.extractFallbackUrl || "");
  if (!fallbackUrl) return false;
  state.extractFallbackTried = true;
  state.extractFallbackUrl = "";
  if (state.extractFallbackKey) tvDeviceExtractFailures.add(state.extractFallbackKey);
  state.extractFallbackKey = "";
  const candidate = state.candidates[state.index];
  const target = Number.isFinite(Number(resumeAt)) ? Math.max(0, Number(resumeAt)) : tvResumeTime(state);
  tvStartVideo(fallbackUrl, "m3u8", {
    direct: { url: fallbackUrl, kind: "hls", referer: candidateRefererOf(candidate), origin: candidateOriginOf(candidate) },
    resumeAt: target,
    keepRecovery: false,
    statusText: "Reintentando por gateway…"
  });
  return true;
}
window.__onCinenovaEmbedFailed = requestId => {
  const state = tvPlayer;
  if (!state || !state.pendingId || requestId !== state.pendingId) return;
  state.pendingId = "";
  const pendingResume = Number(state.pendingResumeAt) || 0;
  state.pendingResumeAt = 0;
  if (tvTryExtractGatewayFallback(state, pendingResume)) return;
  state.extractFallbackUrl = "";
  state.extractFallbackKey = "";
  tvNextCandidate(pendingResume);
};

/* ===== REPRODUCTOR TV NATIVO (Android TV: overlay propio, sin iframes) ===== */
let tvPlayer = null;
let tvPlayerMountSeq = 0;
const tvPlayerSeekGesture = { key: "", at: 0 };
window.cinenovaTvPlayerActive = false;

function buildTvPlayerOverlay(title){
  const overlay = document.createElement("div");
  overlay.id = "tvPlayerOverlay";
  const video = document.createElement("video");
  video.id = "tvPlayerVideo";
  video.playsInline = true;
  video.autoplay = true;
  video.defaultPlaybackRate = 1;
  video.playbackRate = 1;
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
  const poster = document.createElement("div");
  poster.id = "tvPlayerPoster";
  poster.className = "tv-player-poster";
  poster.hidden = true;
  poster.setAttribute("aria-hidden", "true");
  const spinner = document.createElement("div");
  spinner.className = "tv-player-spinner";
  spinner.innerHTML = '<div class="spinner"></div><span>Cargando película…</span>';
  const topBar = document.createElement("div");
  topBar.id = "tvPlayerTopBar";
  topBar.setAttribute("role", "toolbar");
  topBar.setAttribute("aria-label", "Controles del reproductor");
  topBar.innerHTML = `
    <button type="button" id="tvPlExit">← Salir</button>
    <div id="tvPlTitle"></div>
    <button type="button" id="tvPlLang">Idioma: LAT</button>
    <button type="button" id="tvPlProfile" hidden>TV: Auto ▾</button>
    <button type="button" id="tvPlAudio" hidden>Audio: Auto ▾</button>
    <button type="button" id="tvPlServer" aria-haspopup="menu" aria-expanded="false">Servidor: Cargando... (0/0) ▾</button>`;
  const menu = document.createElement("div");
  menu.id = "tvPlServerMenu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Servidores disponibles");
  menu.hidden = true;
  // Franja superior residual del viejo modo embed (sin iframes ya): queda
  // oculta por CSS; si se mostrase, un toque alterna la barra propia.
  const edgeTop = document.createElement("div");
  edgeTop.id = "tvPlayerEdgeTop";
  edgeTop.setAttribute("aria-hidden", "true");
  const bottomBar = document.createElement("div");
  bottomBar.id = "tvPlayerBottomBar";
  bottomBar.innerHTML = `
    <input type="range" id="tvPlSeek" min="0" max="1000" step="1" value="0" aria-label="Progreso">
    <div class="tv-pl-bottom-row">
      <button type="button" id="tvPlBack" class="tv-pl-touch-btn" aria-label="Retroceder 10 segundos">-10s</button>
      <button type="button" id="tvPlPlay" class="tv-pl-touch-btn" aria-label="Pausar">❚❚</button>
      <button type="button" id="tvPlFwd" class="tv-pl-touch-btn" aria-label="Avanzar 10 segundos">+10s</button>
      <span id="tvPlState">▶</span>
      <span id="tvPlTime">00:00 / 00:00</span>
      <button type="button" id="tvPlResync" aria-label="Resincronizar audio y video en el segundo actual" hidden>Resincronizar</button>
      <button type="button" id="tvPlCc" aria-label="Subtítulos" hidden>CC</button>
    </div>`;
  const nextEpisode = document.createElement("button");
  nextEpisode.id = "tvPlNextEpisode"; nextEpisode.type = "button"; nextEpisode.className = "tv-pl-next-episode";
  nextEpisode.textContent = "Siguiente capítulo"; nextEpisode.hidden = true;
  $("#tvPlTitle", topBar).textContent = String(title || "");
  overlay.append(video, poster, spinner, edgeTop, topBar, menu, bottomBar, nextEpisode);
  return { overlay, video, poster, spinner, edgeTop, topBar, menu, bottomBar, nextEpisode };
}

/** Fuerza al compositor de Android WebView a recalcular el encuadre exacto del
 *  video, evitando que quede desplazado/recortado al iniciar o al cambiar de
 *  resolución del stream (bug del cuarto de pantalla). */
function syncTvVideoViewport(video, force){
  const state = tvPlayer;
  if (!state || state.video !== video) return;
  // Nunca forzar reflow/layout sobre el video en plena reproducción: en
  // algunos WebView de Android TV congela la app. Solo carga inicial/forzado.
  if (!force && (Number(video.currentTime) || 0) > 0.5) return;
  const vw = Number(video.videoWidth) || 0;
  const vh = Number(video.videoHeight) || 0;
  const sig = `${vw}x${vh}@${Number(window.innerWidth) || 0}x${Number(window.innerHeight) || 0}`;
  if (!force && state.viewportSig === sig) return;
  state.viewportSig = sig;
  clearTimeout(state.viewportTimer);
  try {
    // El encuadre lo define el CSS (absolute inset + object-fit:contain). Se
    // limpian estilos inline heredados y se fuerza un reflow real de 1 px para
    // que Android WebView recalcule la superficie del video al cambiar de
    // resolución (bug del video agrandado/mostrando solo un cuarto).
    ["width", "height", "maxWidth", "maxHeight", "objectFit", "transform", "zoom"].forEach(prop => video.style.removeProperty(prop));
    video.classList.add("tv-video-reflow");
    void video.offsetWidth;
    state.viewportTimer = setTimeout(() => {
      if (tvPlayer !== state || state.video !== video) return;
      video.classList.remove("tv-video-reflow");
      void video.offsetWidth;
    }, 40);
  } catch(e){}
}

/** Perfiles de TV: "full" (PC/emulador), "lite" (TV de pocos recursos),
 *  "minimal" (solo override manual para TV muy justa, porque baja bastante la
 *  resolución) y preferencia guardada en localStorage desde el botón TV. */
const TV_PROFILE_MODES = ["auto", "minimal", "lite", "full"];
let tvPlaybackProfileCache = null;
function tvPlaybackProfileOverride(){
  if (!isTvMode) return "auto";
  try {
    const value = String(store.get(TV_PROFILE_KEY, "auto") || "auto").toLowerCase();
    return TV_PROFILE_MODES.includes(value) ? value : "auto";
  } catch(e){ return "auto"; }
}
function tvPlaybackProfile(){
  if (tvPlaybackProfileCache !== null) return tvPlaybackProfileCache;
  let profile = "full";
  try {
    const override = tvPlaybackProfileOverride();
    if (override !== "auto"){
      profile = override;
    } else if (isTvMode){
      const cores = Number(navigator.hardwareConcurrency) || 0;
      const mem = Number(navigator.deviceMemory) || 0;
      // Auto nunca baja a Mínima (640×266 se ve pixelado en 1080p): queda en
      // Liviana para TV de pocos recursos y Mínima solo si se elige a mano.
      if ((cores > 0 && cores <= 4) || (mem > 0 && mem <= 4)) profile = "lite";
    }
  } catch(e){ profile = "full"; }
  tvPlaybackProfileCache = profile;
  return profile;
}
function tvProfileLabel(mode){
  if (mode === "minimal") return "TV: Mínima ▾";
  if (mode === "lite") return "TV: Liviana ▾";
  if (mode === "full") return "TV: Completa ▾";
  return "TV: Auto ▾";
}
function tvUpdateProfileButton(){
  const btn = $("#tvPlProfile");
  if (!btn) return;
  if (!isTvMode){ btn.hidden = true; return; }
  const mode = tvPlaybackProfileOverride();
  btn.hidden = false;
  btn.textContent = tvProfileLabel(mode);
  btn.setAttribute("aria-label", `Perfil de reproducción TV: ${tvProfileLabel(mode).replace(" ▾", "")}. Toca para cambiar`);
}
function tvCyclePlaybackProfile(){
  const state = tvPlayer;
  if (!state) return;
  const current = TV_PROFILE_MODES.indexOf(tvPlaybackProfileOverride());
  const nextMode = TV_PROFILE_MODES[(current + 1 + TV_PROFILE_MODES.length) % TV_PROFILE_MODES.length] || "auto";
  store.set(TV_PROFILE_KEY, nextMode);
  tvPlaybackProfileCache = null;
  tvUpdateSwitchLabels();
  if (state.candidates.length && state.index >= 0){
    const resume = tvResumeTime(state);
    tvPlayCandidate(state.index, "Aplicando perfil TV…", { resumeAt: resume });
  }
  try { $("#tvPlProfile")?.focus({preventScroll:true}); } catch(e){}
  tvArmTopBar();
}

/** Elige una variante fija y razonable para TV (perfil completo máx. 1280×720;
 *  perfil liviano máx. 960×540; perfil mínimo máx. 720×420): evita que el ABR
 *  cambie de resolución en plena reproducción o al hacer seek, que dispara el
 *  reencuadre defectuoso en WebView. */
function tvPickInitialLevel(hls, video){
  const levels = Array.isArray(hls?.levels) ? hls.levels : [];
  if (!levels.length) return -1;
  const profile = tvPlaybackProfile();
  const capW = profile === "minimal" ? 720 : profile === "lite" ? 960 : 1280;
  const capH = profile === "minimal" ? 420 : profile === "lite" ? 540 : 720;
  const maxW = Math.min(capW, Math.max(480, Math.round(video?.clientWidth || window.innerWidth || capW)));
  const maxH = Math.min(capH, Math.max(270, Math.round(video?.clientHeight || window.innerHeight || capH)));
  const info = lv => {
    let w = Number(lv?.width) || 0, h = Number(lv?.height) || 0;
    if ((!w || !h) && lv?.attrs?.RESOLUTION){
      const m = String(lv.attrs.RESOLUTION).match(/^(\d+)x(\d+)$/i);
      if (m){ w = Number(m[1]) || 0; h = Number(m[2]) || 0; }
    }
    return { w, h, br: Number(lv?.bitrate) || 0 };
  };
  let best = -1, bestInfo = null;
  levels.forEach((lv, i) => {
    const d = info(lv);
    if (!d.w || !d.h) return;
    const fits = d.w <= maxW && d.h <= maxH;
    if (!bestInfo){
      best = i; bestInfo = { ...d, fits }; return;
    }
    if (fits && !bestInfo.fits){
      best = i; bestInfo = { ...d, fits }; return;
    }
    if (fits === bestInfo.fits){
      const better = fits
        ? (d.h > bestInfo.h || (d.h === bestInfo.h && (d.w > bestInfo.w || (d.w === bestInfo.w && d.br > bestInfo.br))))
        : (d.h < bestInfo.h || (d.h === bestInfo.h && d.br < bestInfo.br));
      if (better){ best = i; bestInfo = { ...d, fits }; }
    }
  });
  if (best < 0){
    levels.forEach((lv, i) => {
      const br = Number(lv?.bitrate) || 0;
      if (best < 0 || br < (bestInfo?.br ?? Infinity)){ best = i; bestInfo = { w: 0, h: 0, br, fits: true }; }
    });
  }
  return best;
}
function tvLockInitialLevel(hls, video){
  const levels = Array.isArray(hls?.levels) ? hls.levels : [];
  if (!hls || levels.length <= 1) return;
  const idx = tvPickInitialLevel(hls, video);
  if (idx < 0) return;
  try {
    hls.startLevel = idx;
    hls.currentLevel = idx;
  } catch(e){}
}

function tvDestroyHlsOf(state){
  if (!state) return;
  const hls = state.hls;
  state.hls = null;
  if (hls){ try { hls.destroy(); } catch(e){} }
}

function tvResetWatchdog(state){
  if (!state) return;
  state.watchdogTime = 0;
  state.watchdogAt = Date.now();
  state.watchdogStrikes = 0;
  state.watchdogSeekingSince = 0;
  state.watchdogSeekingStrikes = 0;
}
/** Vigilante de congelamientos: si el reloj del video deja de avanzar sin
 *  error de Hls.js durante 8 s, primero reanuda la carga conservando el búfer;
 *  solo si sigue trabado otros 8 s reconecta el mismo servidor en el segundo actual. */
function tvStartWatchdog(state){
  if (!state) return;
  if (state.watchdogTimer) clearInterval(state.watchdogTimer);
  tvResetWatchdog(state);
  try { window.CinenovaTvRemote?.playerHeartbeat?.(); } catch(e){}
  state.watchdogTimer = setInterval(() => {
    // Latido para el vigilante nativo de Android: si el WebView se cuelga y
    // deja de latir, MainActivity recrea la app limpia en vez de quedar negra.
    try { window.CinenovaTvRemote?.playerHeartbeat?.(); } catch(e){}
    const live = tvPlayer;
    if (!live || live !== state || state.error) return;
    if (document.hidden){ tvResetWatchdog(state); return; }
    const video = state.video;
    const now = Date.now();
    if (video.paused || state.recovering || state.recoveryTimer){
      tvResetWatchdog(state);
      return;
    }
    const t = Number(video.currentTime) || 0;
    // Un seek que queda colgado en WebView (seeking eterno) también se destraba.
    if (video.seeking){
      if (!state.watchdogSeekingSince) state.watchdogSeekingSince = now;
      if (now - state.watchdogSeekingSince >= 12000){
        state.watchdogSeekingSince = now;
        if ((state.watchdogSeekingStrikes || 0) === 0){
          state.watchdogSeekingStrikes = 1;
          if (state.hls){ try { state.hls.startLoad(t); } catch(e){} }
          try { video.play().catch(() => {}); } catch(e){}
        } else {
          state.watchdogSeekingStrikes = 0;
          tvRecoverCurrentServer(state, state.hls, { type: "networkError", details: "watchdog-seek", fatal: true });
        }
      }
      return;
    }
    state.watchdogSeekingSince = 0;
    state.watchdogSeekingStrikes = 0;
    if (t <= 0.5){
      state.watchdogAt = now;
      state.watchdogTime = t;
      return;
    }
    const moved = Math.abs(t - (Number(state.watchdogTime) || 0)) > 0.05;
    if (moved){
      state.watchdogTime = t;
      state.watchdogAt = now;
      state.watchdogStrikes = 0;
      return;
    }
    // En red inestable no conviene destruir el búfer a los pocos segundos:
    // esperar 8 s y primero solo reanudar la carga en el mismo Hls.js.
    if (now - (state.watchdogAt || now) < 12000) return;
    const strike = (state.watchdogStrikes || 0) + 1;
    state.watchdogStrikes = strike;
    state.watchdogAt = now;
    if (strike <= 2){
      if (state.hls){ try { state.hls.startLoad(t); } catch(e){} }
      try { video.play().catch(() => {}); } catch(e){}
    } else {
      state.watchdogStrikes = 0;
      tvRecoverCurrentServer(state, state.hls, { type: "networkError", details: "watchdog", fatal: true });
    }
  }, 2000);
}

function tvSetSpinner(text){
  const state = tvPlayer;
  if (!state) return;
  const label = state.spinner.querySelector("span");
  if (label) label.textContent = text || "Cargando…";
  state.spinner.classList.remove("hidden");
  state.spinnerShownAt = Date.now();
}

function tvHideSpinner(){
  const state = tvPlayer;
  if (!state) return;
  state.spinnerShownAt = 0;
  state.spinner.classList.add("hidden");
}
/** Imagen de fondo mientras carga o cambia de servidor. */
function tvShowBackdrop(){
  const state = tvPlayer;
  if (!state || !state.backdropUrl) return;
  state.overlay.classList.add("tv-player-backdrop");
  state.overlay.style.setProperty("--tv-player-backdrop", `url('${state.backdropUrl}')`);
  // Capa propia por encima del <video>: en Android WebView la superficie de
  // video puede tapar el fondo del overlay y dejar la carga en negro.
  if (state.poster){
    state.poster.style.backgroundImage = `linear-gradient(180deg, rgba(0,0,0,.28), rgba(0,0,0,.58)), url('${state.backdropUrl}')`;
    state.poster.hidden = false;
  }
}
/** Reproducción real confirmada: retira la imagen de carga. */
function tvDismissBackdrop(){
  const state = tvPlayer;
  if (!state) return;
  state.overlay.classList.remove("tv-player-backdrop");
  if (state.poster) state.poster.hidden = true;
}

function tvFmtTime(value){
  const sec = Math.max(0, Math.floor(Number(value) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

function tvUpdatePlaybackButtons(state, video){
  if (!state || !video) return;
  const isSeries = state.opts?.type === "tv";
  const time = Number(video.currentTime) || 0;
  const duration = Number(video.duration);
  const next = state.nextEpisode;
  if (next){
    const nearEnd = (isFinite(duration) && duration > 180 && duration - time <= 75) || video.ended;
    const target = state.nextTarget;
    const showNext = isSeries && !state.nextDismissed && !!target && (time > 0 || video.ended) && nearEnd;
    if (showNext && target) next.textContent = `▶ Siguiente capítulo · T${target.season} E${target.episode}`;
    if (next.hidden === showNext) next.hidden = !showNext;
  }
}
function tvPlayNextEpisode(){
  const state = tvPlayer;
  if (!state || !state.nextTarget) return;
  const target = state.nextTarget;
  const id = String(state.opts?.id || "").match(/\d+/)?.[0] || "";
  const series = currentDetailContext;
  if (!id || !series || series.type !== "tv") return;
  state.nextDismissed = true;
  if (state.nextEpisode) state.nextEpisode.hidden = true;
  const metadata = { name: `Episodio ${target.episode}`, runtime: series.runTime || 45 };
  closeTvPlayer();
  startDetailPlayback(id, "tv", target.season, target.episode, metadata);
}
function tvUpdateTime(){
  const state = tvPlayer;
  if (!state) return;
  const video = state.video;
  const duration = Number(video.duration);
  const finite = isFinite(duration) && duration > 0;
  // Salto pendiente: refleja el tiempo objetivo, no el currentTime real.
  const pending = state.pendingSeekActive ? (Number(state.pendingSeekTime) || 0) : null;
  const shown = pending != null ? pending : Number(video.currentTime);
  const time = $("#tvPlTime");
  if (time) time.textContent = `${tvFmtTime(shown)} / ${finite ? tvFmtTime(duration) : "--:--"}`;
  const seek = $("#tvPlSeek");
  if (seek && finite && !state.seeking) seek.value = String(Math.round((shown / duration) * 1000));
  const playState = $("#tvPlState");
  if (playState) playState.textContent = video.paused ? "❚❚" : "▶";
  // Botón táctil ▶/❚❚ (solo visible en celular): muestra la acción al tocarlo.
  const playBtn = $("#tvPlPlay");
  if (playBtn){
    playBtn.textContent = video.paused ? "▶" : "❚❚";
    playBtn.setAttribute("aria-label", video.paused ? "Reproducir" : "Pausar");
  }
  tvUpdateAudioButton(state);
  tvUpdatePlaybackButtons(state, video);
}

function tvShowTopBar(focus){
  const state = tvPlayer;
  if (!state) return;
  state.topBar.classList.add("visible");
  if (focus){
    const target = focus === "exit" ? $("#tvPlExit") : $("#tvPlServer");
    try { target?.focus({preventScroll:true}); } catch(e){}
  }
  tvArmTopBar();
}

function tvHideTopBar(){
  const state = tvPlayer;
  if (!state) return;
  if (state.menuOpen) return;
  state.topBar.classList.remove("visible");
  clearTimeout(state.topTimer);
  if (document.activeElement?.closest?.("#tvPlayerTopBar,#tvPlServerMenu")){
    try { document.activeElement.blur(); } catch(e){}
  }
}

/** Auto-ocultamiento de la barra: 4 s, salvo pausa o menú de servidores abierto. */
function tvArmTopBar(delay){
  const state = tvPlayer;
  if (!state) return;
  clearTimeout(state.topTimer);
  if (delay === 0) return;
  state.topTimer = setTimeout(() => {
    const live = tvPlayer;
    if (!live || live.menuOpen) return;
    // Con un embed montado no hay <video> que pause: la barra se auto-oculta igual.
    if (!live.embed && live.video.paused && !live.video.ended) return;
    tvHideTopBar();
  }, delay || 4000);
}

function tvShowBottomBar(ms){
  const state = tvPlayer;
  if (!state) return;
  state.bottomBar.classList.add("visible");
  clearTimeout(state.bottomTimer);
  state.bottomTimer = setTimeout(() => {
    const live = tvPlayer;
    if (!live) return;
    if (live.video.paused && !live.video.ended) return;
    live.bottomBar.classList.remove("visible");
  }, ms || 3000);
}

/** Celular: alterna ambas barras con un toque en el video o el fondo del overlay.
 *  Auto-ocultamiento a los 4000 ms mientras reproduce y sin menús abiertos. */
function tvToggleTouchBars(){
  const state = tvPlayer;
  if (!state || !state.touch || state.menuOpen) return;
  const visible = state.topBar.classList.contains("visible")
    || state.bottomBar.classList.contains("visible");
  if (visible){
    tvHideTopBar();
    state.bottomBar.classList.remove("visible");
    clearTimeout(state.bottomTimer);
    return;
  }
  tvShowTopBar();
  // Embed a pantalla completa: los controles del <video> no aplican; solo barra superior.
  if (state.embed) return;
  tvShowBottomBar(4000);
}

/** Celular: botón táctil ▶/❚❚ de la barra inferior. */
function tvTouchTogglePlay(){
  const state = tvPlayer;
  if (!state) return;
  const video = state.video;
  try { video.paused ? video.play().catch(() => {}) : video.pause(); } catch(e){}
  tvUpdateTime();
  tvShowBottomBar(4000);
}

function tvUpdateSwitchLabels(){
  const state = tvPlayer;
  if (!state) return;
  const langBtn = $("#tvPlLang");
  if (langBtn) langBtn.textContent = "Idioma: " + (state.lang === "ALL" ? "Todos" : (state.lang || "LAT"));
  tvUpdateProfileButton();
  tvUpdateAudioButton(state);
  const serverBtn = $("#tvPlServer");
  if (!serverBtn) return;
  if (!state.candidates.length){ serverBtn.textContent = "Servidor: Cargando... (0/0) ▾"; return; }
  const current = state.candidates[state.index];
  const base = current ? String(current.server || current.label || current.provider || "Servidor") : "Servidor";
  const lang = current?.language ? ` · ${current.language}` : "";
  serverBtn.textContent = `Servidor: ${base}${lang} (${state.index + 1}/${state.candidates.length}) ▾`;
}

function tvUpdateAudioButton(state = tvPlayer){
  const btn = $("#tvPlAudio");
  if (!btn) return;
  const hls = state?.hls;
  const tracks = Array.isArray(hls?.audioTracks) ? hls.audioTracks : [];
  if (!hls || tracks.length <= 1){ btn.hidden = true; return; }
  const current = Number(hls.audioTrack);
  const idx = current >= 0 && current < tracks.length ? current : 0;
  const track = tracks[idx];
  const label = String(track?.name || track?.lang || `Audio ${idx + 1}`).trim() || `Audio ${idx + 1}`;
  btn.hidden = false;
  btn.textContent = `Audio: ${label} ▾`;
  btn.setAttribute("aria-label", `Pista de audio: ${label}. Toca para cambiar`);
}

function tvCycleAudioTrack(){
  const state = tvPlayer;
  const hls = state?.hls;
  const tracks = Array.isArray(hls?.audioTracks) ? hls.audioTracks : [];
  if (!hls || tracks.length <= 1) return;
  const current = Number(hls.audioTrack);
  const next = ((current >= 0 && current < tracks.length ? current : 0) + 1) % tracks.length;
  try { hls.audioTrack = next; } catch(e){ return; }
  tvUpdateAudioButton(state);
  tvShowTopBar("server");
}

function tvCycleLanguage(){
  const state = tvPlayer;
  if (!state) return;
  const available = ["LAT", "ESP", "SUB", "ALL"].filter(lang =>
    lang === "ALL" || state.candidates.some(c => String(c.language || "").toUpperCase() === lang));
  if (!available.length) return;
  const at = available.indexOf(state.lang);
  state.lang = available[(at + 1 + available.length) % available.length] || "ALL";
  tvUpdateSwitchLabels();
  if (state.menuOpen) tvToggleServerMenu(true);
}

function tvMenuCandidates(){
  const state = tvPlayer;
  if (!state) return [];
  if (state.lang === "ALL") return state.candidates;
  const ofLang = state.candidates.filter(c => String(c.language || "").toUpperCase() === state.lang);
  return ofLang.length ? ofLang : state.candidates;
}

function tvToggleServerMenu(force){
  const state = tvPlayer;
  if (!state) return;
  if (state.menuOpen && force !== true){ tvCloseServerMenu(true); return; }
  if (state.menuOpen) return;
  const list = tvMenuCandidates();
  if (!list.length) return;
  const menu = state.menu;
  menu.innerHTML = "";
  list.forEach((candidate, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tv-pl-server-item";
    const label = String(candidate.server || candidate.label || candidate.provider || "Servidor");
    const extra = [candidate.language, candidate.quality].filter(Boolean).join(" · ");
    button.textContent = `${label}${extra ? ` · ${extra}` : ""} (${index + 1}/${list.length})`;
    if (state.candidates.indexOf(candidate) === state.index) button.classList.add("active");
    button.addEventListener("click", () => tvSelectServer(candidate));
    menu.append(button);
  });
  menu.hidden = false;
  state.menuOpen = true;
  $("#tvPlServer")?.setAttribute("aria-expanded", "true");
  // Menú abierto: sin auto-ocultamiento de la barra superior.
  tvArmTopBar(0);
  const items = $$(".tv-pl-server-item", menu);
  const activeAt = list.findIndex(c => state.candidates.indexOf(c) === state.index);
  const target = items[activeAt >= 0 ? activeAt : 0];
  if (target){
    try { target.focus({preventScroll:true}); target.scrollIntoView?.({block:"nearest"}); } catch(e){}
  }
}

function tvCloseServerMenu(refocus){
  const state = tvPlayer;
  if (!state) return;
  state.menu.hidden = true;
  state.menu.innerHTML = "";
  state.menuOpen = false;
  $("#tvPlServer")?.setAttribute("aria-expanded", "false");
  if (refocus){ try { $("#tvPlServer")?.focus({preventScroll:true}); } catch(e){} }
  tvArmTopBar();
}

function tvSelectServer(candidate){
  const state = tvPlayer;
  if (!state) return;
  tvCloseServerMenu(false);
  const index = state.candidates.indexOf(candidate);
  if (index < 0 || index === state.index){
    try { $("#tvPlServer")?.focus({preventScroll:true}); } catch(e){}
    return;
  }
  state.lang = String(candidate.language || "").toUpperCase() || state.lang;
  const resume = tvResumeTime(state);
  tvPlayCandidate(index, resume > 0.5 ? "Cambiando de servidor y reanudando…" : "Cambiando servidor…", { resumeAt: resume });
  tvShowTopBar("server");
}

function tvMoveTopBarFocus(direction){
  const state = tvPlayer;
  if (!state) return;
  const list = [$("#tvPlExit"), $("#tvPlLang"), $("#tvPlProfile"), $("#tvPlAudio"), $("#tvPlServer")].filter(el => el && !el.hidden);
  if (!list.length) return;
  const at = list.indexOf(document.activeElement);
  const next = list[at < 0 ? (direction < 0 ? list.length - 1 : 0) : (at + direction + list.length) % list.length];
  try { next?.focus({preventScroll:true}); } catch(e){}
  tvArmTopBar();
}

function tvMoveServerMenuFocus(direction){
  const items = $$("#tvPlServerMenu .tv-pl-server-item");
  if (!items.length) return;
  const at = items.indexOf(document.activeElement);
  const next = items[at < 0 ? (direction < 0 ? items.length - 1 : 0) : (at + direction + items.length) % items.length];
  try { next?.focus({preventScroll:true}); next?.scrollIntoView?.({block:"nearest"}); } catch(e){}
}

/** Cancela un salto pendiente sin aplicarlo (cambio de fuente, slider o cierre). */
function tvCancelPendingSeek(state){
  if (!state) return;
  clearTimeout(state.seekCommitTimer);
  state.seekCommitTimer = 0;
  state.pendingSeekActive = false;
  state.pendingSeekTime = 0;
}

/**
 * Salto agrupado (debounce): acumula el tiempo objetivo mientras el usuario
 * mantiene la flecha y aplica video.currentTime una sola vez, 260 ms después
 * de soltar, para que Hls.js no aborte y reinicie peticiones sin parar.
 */
function tvSeek(delta){
  const state = tvPlayer;
  if (!state) return;
  const video = state.video;
  const duration = Number(video.duration);
  const base = state.pendingSeekActive
    ? (Number(state.pendingSeekTime) || 0)
    : (Number(video.currentTime) || 0);
  let next = base + delta;
  if (isFinite(duration) && duration > 0) next = Math.min(duration - 0.5, next);
  state.pendingSeekTime = Math.max(0, next);
  state.pendingSeekActive = true;
  clearTimeout(state.seekCommitTimer);
  state.seekCommitTimer = setTimeout(() => {
    const live = tvPlayer;
    if (!live) return;
    const target = Number(live.pendingSeekTime) || 0;
    tvCancelPendingSeek(live);
    live.lastKnownTime = target;
    try { live.video.currentTime = target; } catch(e){}
    tvUpdateTime();
  }, 260);
  tvUpdateTime();
  tvShowBottomBar(2500);
}

function tvRefreshCcButton(){
  const state = tvPlayer;
  if (!state) return;
  const tracks = state.video.textTracks ? Array.from(state.video.textTracks) : [];
  const cc = $("#tvPlCc");
  if (!cc) return;
  cc.hidden = !tracks.length;
  const showing = tracks.some(t => t.mode === "showing");
  cc.classList.toggle("on", showing);
  cc.setAttribute("aria-label", showing ? "Subtítulos activados" : "Subtítulos desactivados");
}

function tvToggleSubtitles(){
  const state = tvPlayer;
  if (!state) return;
  const tracks = state.video.textTracks ? Array.from(state.video.textTracks) : [];
  if (!tracks.length) return;
  const showing = tracks.some(t => t.mode === "showing");
  if (showing){
    tracks.forEach(t => { t.mode = "disabled"; });
  } else {
    const first = tracks.find(t => t.kind === "subtitles" || t.kind === "captions") || tracks[0];
    tracks.forEach(t => { t.mode = t === first ? "showing" : "disabled"; });
  }
  tvRefreshCcButton();
  tvShowBottomBar(2500);
}

function tvNextCandidate(resumeAt){
  const state = tvPlayer;
  if (!state) return;
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = 0;
  const target = Number.isFinite(Number(resumeAt)) ? Math.max(0, Number(resumeAt)) : tvResumeTime(state);
  if (state.index + 1 >= state.candidates.length){
    tvPlayerError("No se pudo reproducir este título. Pulsa ← Salir para volver.");
    return;
  }
  const label = target > 0.5 ? "Cambiando de servidor y reanudando…" : "Cambiando servidor…";
  tvPlayCandidate(state.index + 1, label, { resumeAt: target });
}

function tvPlayerError(message){
  const state = tvPlayer;
  if (!state) return;
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = 0;
  tvDestroyHlsOf(state);
  tvRemoveEmbedFrame(state);
  state.error = true;
  tvShowBackdrop();
  tvSetSpinner(message || "No se pudo reproducir este título.");
  tvShowTopBar("exit");
}

/**
 * Re-alínea el stream HLS en el timestamp actual: stopLoad + startLoad(pos)
 * recasan audio y video en el mismo instante sin tocar el reloj del elemento.
 * El botón "Resincronizar" (manual) no tiene límite; la re-alineación
 * automática (saltos/deriva) se espacia 5 s para no martillar peticiones.
 */
function tvResyncStream(manual){
  const state = tvPlayer;
  if (!state || state.error || !state.hls) return false;
  const now = Date.now();
  if (!manual && now - (state.resyncAt || 0) < 5000) return false;
  state.resyncAt = now;
  try { state.hls.stopLoad(); } catch(e){}
  try { state.hls.startLoad(state.video.currentTime || 0); } catch(e){}
  return true;
}

/** Respaldo automático del stream directo: LocalStreamProxy solo cuando la
 *  carga directa en Hls.js/<video> falla por red/CORS (misma velocidad que la Web). */
function tvProxyFallbackUrl(direct){
  const url = String(direct?.url || "").trim();
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    return String(window.CinenovaVault?.createLocalStreamUrl?.(
      url,
      String(direct.referer || ""),
      String(direct.origin || ""),
      "", "",
      direct.kind === "mp4" ? "mp4" : "hls"
    ) || "");
  } catch(e){ return ""; }
}
/** Tiempo de reproducción que debe conservarse al reconectar o cambiar de servidor. */
function tvResumeTime(state = tvPlayer){
  if (!state) return 0;
  const video = state.video;
  if (state.pendingSeekActive) return Math.max(0, Number(state.pendingSeekTime) || 0);
  const current = Number(video?.currentTime) || 0;
  if (current > 0.5) return current;
  const last = Number(state.lastKnownTime) || 0;
  return last > 0.5 ? last : 0;
}
/** true cuando el video ya está en el segundo de reanudación solicitado. */
function tvAtResumeTarget(state, video){
  const target = Number(state?.resumeAt) || 0;
  if (target <= 0.5) return true;
  if (!state.resumeApplied) return false;
  return Math.abs((Number(video?.currentTime) || 0) - target) < 3.5;
}
/** Aplica el tiempo de reanudación cuando el stream ya tiene metadatos. */
function tvApplyPendingResume(state, video){
  if (!state || state.video !== video) return;
  const target = Number(state.resumeAt) || 0;
  if (target <= 0.5 || state.resumeApplied) return;
  if (Math.abs((Number(video.currentTime) || 0) - target) > 2){
    try { video.currentTime = target; } catch(e){}
  }
  state.resumeApplied = true;
}
/** Reintenta el candidato actual envuelto en el proxy local (mismo servidor). */
function tvRetryViaProxy(state, mountKind, opts = {}){
  if (!state || !state.direct || state.proxied) return false;
  const local = tvProxyFallbackUrl(state.direct);
  if (!local) return false;
  const resumeAt = Number.isFinite(Number(opts.resumeAt)) ? Number(opts.resumeAt) : tvResumeTime(state);
  state.proxied = true;
  tvStartVideo(local, mountKind, {
    proxied: true,
    direct: state.direct,
    resumeAt,
    keepRecovery: opts.keepRecovery !== false,
    statusText: opts.statusText || "Reintentando…"
  });
  return true;
}
/** URL `/p/hls` con `d=1` (segmentos directos) a la que se le agrega `seg=1`
 *  para reintentar el mismo servidor por el proxy de segmentos del gateway. */
function tvProxySegmentsFallbackUrl(raw){
  try {
    const u = new URL(String(raw || ""), location.href);
    if (!/\/p\/hls\/?$/.test(u.pathname)) return "";
    if (u.searchParams.get("seg") === "1") return "";
    if (u.searchParams.get("d") !== "1") return "";
    u.searchParams.set("seg", "1");
    return u.toString();
  } catch(e){ return ""; }
}
function tvTryProxySegmentsFallback(state, hls, data){
  if (!state || state.error || state.segmentProxyFallbackTried) return false;
  if (!state.currentStream || state.currentStream.kind === "mp4") return false;
  if (hls && state.hls && state.hls !== hls) return false;
  const detail = String(data?.details || "");
  const type = String(data?.type || "");
  const networkType = type === String(window.Hls?.ErrorTypes?.NETWORK_ERROR || "networkError");
  const fragIssue = /fragLoad(?:Error|TimeOut)/i.test(detail);
  if (!fragIssue && !(data?.fatal === true && networkType)) return false;
  const proxied = tvProxySegmentsFallbackUrl(state.currentStream.url);
  if (!proxied) return false;
  state.segmentProxyFallbackTried = true;
  const target = tvResumeTime(state);
  tvStartVideo(proxied, state.currentStream.kind, {
    direct: state.direct,
    proxied: state.proxied,
    resumeAt: target,
    keepRecovery: true,
    statusText: "Reintentando por gateway…"
  });
  return true;
}
/** Reinicia el mismo stream/servidor desde el segundo indicado (sin cambiar de candidato). */
function tvRestartCurrentStream(state, resumeAt, options = {}){
  if (!state || state.error) return false;
  const stream = state.currentStream;
  if (!stream?.url) return false;
  const target = Number.isFinite(Number(resumeAt)) ? Number(resumeAt) : tvResumeTime(state);
  tvStartVideo(stream.url, stream.kind, {
    direct: state.direct,
    proxied: state.proxied,
    resumeAt: target,
    keepRecovery: options.keepRecovery !== false,
    statusText: options.statusText || "Reconectando…"
  });
  return true;
}
// Intentos en el mismo servidor antes de cambiar de candidato (≈11 s de gracia).
const TV_RECOVERY_DELAYS = [300, 1000, 2000, 3200, 4500];
/**
 * Ante un error fatal de Hls.js/video: primero fuerza la recuperación en el
 * mismo servidor (proxy local si aplica, recoverMediaError o reinicio del
 * stream en el mismo timestamp). Solo tras agotar los intentos cambia de
 * servidor, pasando el tiempo actual para reanudar allí.
 */
function tvRecoverCurrentServer(state, hls, data){
  if (!state || state.error) return false;
  if (state.recoveryTimer) return true;
  if (hls && state.hls && state.hls !== hls) return true;
  const resume = tvResumeTime(state);
  const max = TV_RECOVERY_DELAYS.length;
  if (state.recoveryAttempts >= max){
    if (tvTryExtractGatewayFallback(state, resume)) return true;
    tvNextCandidate(resume);
    return true;
  }
  state.recoveryAttempts += 1;
  state.recovering = true;
  state.lastRecoveryAt = Date.now();
  const attempt = state.recoveryAttempts;
  const delay = TV_RECOVERY_DELAYS[attempt - 1] ?? 1500;
  const type = String(data?.type || "");
  const mediaError = type === String(window.Hls?.ErrorTypes?.MEDIA_ERROR || "mediaError");
  const status = attempt === 1 ? "Reconectando con el mismo servidor…" : `Reconectando (${attempt}/${max})…`;
  // Detener la reproducción actual mientras se reconecta: evita que siga
  // sonando audio viejo y que timeupdate oculte el póster/spinner.
  try { state.video.pause(); } catch(e){}
  tvShowBackdrop();
  tvSetSpinner(status);
  state.recoveryTimer = setTimeout(() => {
    const live = tvPlayer;
    state.recoveryTimer = 0;
    if (live !== state || state.error) return;
    if (!state.hls || (hls && state.hls !== hls)) return;
    const target = Math.max(resume, tvResumeTime(state));
    if (target > 0.5) state.resumeAt = target;
    const mountKind = state.currentStream?.kind === "mp4" ? "mp4" : "m3u8";
    // Red: alternar entre proxy local y stream directo, siempre en el mismo
    // servidor, para no quedarse atascado en una sola vía de red.
    if (!mediaError && state.direct){
      if (!state.proxied
        && tvRetryViaProxy(state, mountKind, { resumeAt: target, keepRecovery: true, statusText: status })) return;
      if (state.proxied){
        state.proxied = false;
        tvStartVideo(state.direct.url, mountKind, {
          direct: state.direct,
          proxied: false,
          resumeAt: target,
          keepRecovery: true,
          statusText: status
        });
        return;
      }
    }
    // Error de decodificación/medios: recuperar el pipeline MSE en caliente.
    if (mediaError && state.hls?.recoverMediaError){
      try {
        if (attempt >= 2) state.hls.swapAudioCodec?.();
        state.hls.recoverMediaError();
        if (tvPlayer === state && state.hls && target > 0.5){
          try { state.hls.startLoad(target); } catch(e){}
        }
        const kickPlay = () => {
          if (tvPlayer !== state || !state.recovering || state.error) return;
          try { state.video.play().catch(() => {}); } catch(e){}
        };
        kickPlay();
        setTimeout(kickPlay, 350);
      } catch(e){
        tvRestartCurrentStream(state, target, { keepRecovery: true, statusText: status });
      }
      return;
    }
    // Red/manifiesto/otro: reinstanciar Hls.js sobre el mismo stream y timestamp.
    tvRestartCurrentStream(state, target, { keepRecovery: true, statusText: status });
  }, delay);
  return true;
}

function tvStartVideo(url, kind, opts = {}){
  const state = tvPlayer;
  if (!state) return;
  const video = state.video;
  const mount = ++tvPlayerMountSeq;
  state.mount = mount;
  state.error = false;
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = 0;
  clearTimeout(state.viewportTimer);
  state.viewportTimer = 0;
  // Embed fuera: el <video> vuelve a ocupar la pantalla.
  tvRemoveEmbedFrame(state);
  state.direct = opts.direct || null;
  state.proxied = Boolean(opts.proxied);
  state.currentStream = { url, kind };
  const resumeAt = Math.max(0, Number(opts.resumeAt) || 0);
  state.resumeAt = resumeAt > 0.5 ? resumeAt : 0;
  state.resumeApplied = state.resumeAt <= 0.5;
  if (!opts.keepRecovery){
    state.recoveryAttempts = 0;
    state.recovering = false;
    state.segmentProxyFallbackTried = false;
  }
  tvShowBackdrop();
  tvDestroyHlsOf(state);
  tvCancelPendingSeek(state);
  clearTimeout(state.seekSpinnerTimer);
  state.seekSpinnerTimer = 0;
  state.presentingFrame = false;
  state.surfaceResetNeeded = false;
  state.frameWaitToken = (state.frameWaitToken || 0) + 1;
  state.lastTimeupdateTime = 0;
  state.viewportSig = "";
  tvResetWatchdog(state);
  try { video.pause(); } catch(e){}
  const fallbackStatus = state.firstPlay
    ? "Cargando película…"
    : (state.resumeAt > 0.5 ? "Reanudando…" : "Cambiando servidor…");
  tvSetSpinner(opts.statusText || fallbackStatus);
  state.firstPlay = false;
  if (kind === "mp4" || !(window.Hls && window.Hls.isSupported())){
    try { video.classList.remove("tv-video-reflow"); } catch(e){}
    video.src = url;
    // MP4 directo: la sincronía es interna del contenedor, sin botón de resync.
    $("#tvPlResync")?.setAttribute("hidden", "");
    try { video.play().catch(() => {}); } catch(e){}
    return;
  }
  // HLS siempre con Hls.js y búfer amplio: la red nativa de Chromium va primero
  // (igual que la Web); el proxy local queda como respaldo por CORS/Referer.
  // Tolerancia alta de reintentos/timeouts para saltos largos fuera del búfer.
  // Búfer equilibrado y sincronización estricta: huecos/nudges finos evitan
  // que el reloj de video derive del de audio, y stretch/forceKeyFrame
  // alinean las pistas tras discontinuidades del stream.
  const tvProfile = tvPlaybackProfile();
  const minimalProfile = tvProfile === "minimal";
  const liteProfile = tvProfile !== "full";
  const hls = new window.Hls({
    capLevelToPlayerSize: true,
    enableWorker: true,
    // stretchShortVideoTrack podía acelerar el video en streams con pistas de
    // distinta duración (Vimeos): se deja en false para reproducción estable.
    stretchShortVideoTrack: false,
    forceKeyFrameOnDiscontinuity: true,
    maxBufferHole: minimalProfile ? 0.6 : liteProfile ? 0.5 : 0.35,
    nudgeMaxRetry: 3,
    nudgeOffset: 0.1,
    // A más búfer por delante, más aguante ante WiFi inestable. En perfiles
    // livianos el bitrate es bajo, así que 120 s ocupan pocos MB y no cargan
    // la RAM de la TV: Mínima 90 s / 240 s / 40 MB; Liviana 120 s / 300 s / 64 MB;
    // Completa 100 s / 240 s / 96 MB.
    maxBufferLength: minimalProfile ? 30 : liteProfile ? 45 : 60,
    maxMaxBufferLength: minimalProfile ? 60 : liteProfile ? 90 : 120,
    maxBufferSize: (minimalProfile ? 24 : liteProfile ? 36 : 48) * 1000 * 1000,
    backBufferLength: minimalProfile ? 10 : liteProfile ? 15 : 20,
    manifestLoadingTimeOut: 15000,
    manifestLoadingMaxRetry: 4,
    manifestLoadingRetryDelay: 800,
    levelLoadingTimeOut: 15000,
    levelLoadingMaxRetry: 6,
    levelLoadingRetryDelay: 800,
    fragLoadingMaxRetry: 12,
    fragLoadingRetryDelay: 800,
    fragLoadingTimeOut: 25000,
    fragLoadingMaxRetryTimeout: 30000,
    startFragPrefetch: true,
    startPosition: state.resumeAt > 0.5 ? state.resumeAt : -1
  });
  state.hls = hls;
  const audioBtn = $("#tvPlAudio"); if (audioBtn) audioBtn.hidden = true;
  $("#tvPlResync")?.removeAttribute("hidden");
  hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
    if (!tvPlayer || tvPlayer.hls !== hls) return;
    tvLockInitialLevel(hls, video);
    tvUpdateAudioButton(tvPlayer);
    syncTvVideoViewport(video);
    try { video.play().catch(() => {}); } catch(e){}
  });
  const audioTracksEvt = window.Hls?.Events?.AUDIO_TRACKS_UPDATED;
  if (audioTracksEvt) hls.on(audioTracksEvt, () => { if (tvPlayer && tvPlayer.hls === hls) tvUpdateAudioButton(tvPlayer); });
  const audioSwitchedEvt = window.Hls?.Events?.AUDIO_TRACK_SWITCHED;
  if (audioSwitchedEvt) hls.on(audioSwitchedEvt, () => { if (tvPlayer && tvPlayer.hls === hls) tvUpdateAudioButton(tvPlayer); });
  // LEVEL_SWITCHED no fuerza reflow del <video>: en Android TV un cambio de
  // resolución en caliente podía congelar la superficie/UI.
  hls.on(window.Hls.Events.LEVEL_SWITCHED, () => {});
  // Sin re-alineación automática en BUFFER_APPENDED: con pistas de audio
  // separadas (Vimeos) stopLoad/startLoad abortaba el fragmento de video tras
  // un seek y la imagen tardaba en aparecer. Queda solo el botón manual.
  hls.on(window.Hls.Events.ERROR, (event, data) => {
    const state = tvPlayer;
    if (!state || state.hls !== hls || !data) return;
    const details = String(data.details || "");
    const known = window.Hls.ErrorDetails || {};
    if (details === (known.BUFFER_STALLED_ERROR || "bufferStalledError")
      || details === (known.BUFFER_SEEK_OVER_HOLE || "bufferSeekOverHole")){
      // Salto largo fuera del búfer cargado: destrabar sin cambiar de servidor,
      // con 1 s mínimo entre recuperaciones para no martillar peticiones.
      // startLoad(pos) reanuda la carga en el timestamp actual: nunca se toca
      // video.currentTime (un nudge manual desplazaría el video respecto al audio).
      const now = Date.now();
      if (now - (state.stallRecoveryAt || 0) >= 1000){
        state.stallRecoveryAt = now;
        try { hls.startLoad(video.currentTime); } catch(e){}
      }
      return;
    }
    // Segmentos directos (d=1) que fallan por CORS/hotlink: mismo servidor por
    // el proxy de segmentos del gateway antes de reintentar o cambiar.
    if (tvTryProxySegmentsFallback(state, hls, data)) return;
    if (data.fatal !== true) return;
    // Primero recuperar en el mismo servidor; solo si es imposible, cambiar
    // de candidato conservando el segundo actual (ver tvRecoverCurrentServer).
    tvRecoverCurrentServer(state, hls, data);
  });
  hls.loadSource(url);
  hls.attachMedia(video);
}

/* ===== Limpieza defensiva de embeds: el reproductor nativo nunca monta iframes ===== */
/** Retira cualquier iframe de embed residual y devuelve la pantalla al <video>. */
function tvRemoveEmbedFrame(state){
  if (!state) return;
  clearTimeout(state.embedTimer);
  state.embedTimer = 0;
  state.embed = null;
  if (state.embedFrame){
    try { state.embedFrame.removeAttribute("src"); } catch(e){}
    try { state.embedFrame.remove(); } catch(e){}
    state.embedFrame = null;
  }
  state.overlay.classList.remove("tv-player-embed");
}
function tvPlayCandidate(index, statusText, options = {}){
  const state = tvPlayer;
  if (!state) return;
  const candidate = state.candidates[index];
  if (!candidate){ tvPlayerError("No hay servidores disponibles."); return; }
  const target = Number.isFinite(Number(options.resumeAt)) ? Math.max(0, Number(options.resumeAt)) : tvResumeTime(state);
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = 0;
  if (!options.keepRecovery){
    state.recoveryAttempts = 0;
    state.recovering = false;
    state.segmentProxyFallbackTried = false;
  }
  state.resumeAt = target > 0.5 ? target : 0;
  state.resumeApplied = state.resumeAt <= 0.5;
  state.index = index;
  if (state.pendingId){ try { window.CinenovaVault?.cancelEmbedExtract?.(state.pendingId); } catch(e){} }
  state.pendingId = "";
  state.pendingResumeAt = 0;
  tvUpdateSwitchLabels();
  const label = statusText || (state.resumeAt > 0.5 ? "Reanudando…" : "Cambiando servidor…");
  tvShowBackdrop();
  tvSetSpinner(label);
  const kind = String(candidate.kind || "").toLowerCase();
  state.extractFallbackUrl = "";
  state.extractFallbackTried = false;
  state.extractFallbackKey = "";
  if (kind === "hls" || kind === "mp4"){
    // Igual que la Web: el stream directo (/p/hls, /m/comx, etc.) va primero a
    // Hls.js con la red nativa de Chromium; el proxy local queda únicamente
    // como respaldo automático ante un error de red/CORS.
    const url = absoluteGatewayStreamUrl(candidate.url || candidate.directUrl);
    if (!url){ tvNextCandidate(state.resumeAt); return; }
    // HLS extraído por el gateway con credencial (Vimeos/VideoApp): reproducir
    // directo del CDN desde el proxy local, sin WebView extractor y sin VPS.
    const localFromGateway = localGatewayHlsUrl(candidate);
    if (localFromGateway){
      state.extractFallbackUrl = url;
      state.extractFallbackKey = `gateway:${String(candidate.server || candidate.label || "hls").toLowerCase()}`;
      tvStartVideo(localFromGateway, "m3u8", {
        resumeAt: state.resumeAt,
        keepRecovery: options.keepRecovery,
        statusText: label
      });
      return;
    }
    // Vimeos/VidHide HLS: en app/TV se intenta extraer el embed en el propio
    // dispositivo (token atado a la IP del teléfono/TV y LocalStreamProxy),
    // evitando que el VPS mueva el video. Si falla, vuelve al gateway.
    if (tvShouldExtractOnDevice(candidate, url)){
      const embedUrl = directEmbedUrlOf(candidate);
      if (embedUrl){
        const server = String(candidate.server || candidate.label || "").toLowerCase();
        state.extractFallbackUrl = url;
        state.extractFallbackKey = hasNativeLocalProxyV2()
          ? `lp2:${server || "generic"}`
          : (server.includes("vimeos") ? "vimeos" : "vidhide");
        tvStartEmbedExtraction(candidate, embedUrl, state.resumeAt, label);
        return;
      }
    }
    tvStartVideo(url, kind === "mp4" ? "mp4" : "m3u8", {
      direct: { url, kind, referer: candidateRefererOf(candidate), origin: candidateOriginOf(candidate) },
      resumeAt: state.resumeAt,
      keepRecovery: options.keepRecovery,
      statusText: label
    });
    return;
  }
  // Embed (Vimeos/VideoApp/VidHide/StreamWish/Filemoon/2embed).
  const embedUrl = directEmbedUrlOf(candidate);
  if (!embedUrl){ tvNextCandidate(state.resumeAt); return; }
  // App nativa (isNativeApp(), TV y celular): NUNCA un <iframe> — el embed
  // roba el foco del D-Pad en TV y en celular abre reproductores externos.
  // Se extrae el stream real en segundo plano (CinenovaVault.extractEmbedStream)
  // y llega ya envuelto en LocalStreamProxy (http://127.0.0.1:...) para
  // reproducirlo en #tvPlayerVideo con Hls.js; si la extracción falla, salta al
  // siguiente servidor automáticamente (__onCinenovaEmbedFailed → tvNextCandidate).
  if (isNativeApp()){ tvStartEmbedExtraction(candidate, embedUrl, state.resumeAt, label); return; }
  // Vía no nativa (inalcanzable: este reproductor solo se abre en la app):
  // sin iframes jamás — se salta al siguiente servidor.
  tvNextCandidate(state.resumeAt);
}

/** TV: extracción silenciosa del embed con el extractor nativo de Java. El
 *  stream resuelto (ya en LocalStreamProxy) se reproduce en #tvPlayerVideo;
 *  un fallo o timeout avanza al siguiente servidor sin iframes. */
function tvStartEmbedExtraction(candidate, embedUrl, resumeAt, statusText){
  const state = tvPlayer;
  if (!state) return;
  clearTimeout(state.seekSpinnerTimer);
  state.seekSpinnerTimer = 0;
  tvDestroyHlsOf(state);
  try { state.video.pause(); } catch(e){}
  const target = Number.isFinite(Number(resumeAt)) ? Math.max(0, Number(resumeAt)) : tvResumeTime(state);
  state.pendingResumeAt = target > 0.5 ? target : 0;
  const requestId = "tv" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  state.pendingId = requestId;
  tvShowBackdrop();
  tvSetSpinner(statusText || (state.pendingResumeAt > 0.5 ? "Reanudando…" : "Cargando película…"));
  try {
    if (typeof window.CinenovaVault?.extractEmbedStream !== "function") throw new Error("extractor nativo no disponible");
    window.CinenovaVault.extractEmbedStream(requestId, embedUrl,
      candidateRefererOf(candidate) || "https://novapelis.com/");
  } catch(e){
    state.pendingId = "";
    tvNextCandidate(state.pendingResumeAt);
  }
}

function wireTvPlayerUi(parts){
  const { overlay, video } = parts;
  const viewportState = tvPlayer;
  if (viewportState){
    viewportState.viewportResizeHandler = () => {
      const live = tvPlayer;
      if (!live || live.video !== video) return;
      syncTvVideoViewport(video);
    };
    viewportState.viewportVisibilityHandler = () => {
      const live = tvPlayer;
      if (!live || live.video !== video || document.hidden) return;
      syncTvVideoViewport(video, true);
    };
    window.addEventListener("resize", viewportState.viewportResizeHandler);
    document.addEventListener("visibilitychange", viewportState.viewportVisibilityHandler);
  }
  $("#tvPlExit", overlay).addEventListener("click", () => closeTvPlayer());
  $("#tvPlLang", overlay).addEventListener("click", () => tvCycleLanguage());
  $("#tvPlProfile", overlay).addEventListener("click", () => tvCyclePlaybackProfile());
  $("#tvPlServer", overlay).addEventListener("click", () => tvToggleServerMenu());
  $("#tvPlCc", overlay).addEventListener("click", () => tvToggleSubtitles());
  const seek = $("#tvPlSeek", overlay);
  seek.addEventListener("input", () => {
    const state = tvPlayer;
    if (!state) return;
    state.seeking = true;
    tvCancelPendingSeek(state);
    const duration = Number(video.duration);
    if (isFinite(duration) && duration > 0){
      const target = (Number(seek.value) / 1000) * duration;
      state.lastKnownTime = target;
      try { video.currentTime = target; } catch(e){}
    }
  });
  seek.addEventListener("change", () => {
    const state = tvPlayer;
    if (state) state.seeking = false;
    try { seek.blur(); } catch(e){}
    tvShowBottomBar(2500);
  });
  video.addEventListener("loadedmetadata", () => {
    if (!tvPlayer || tvPlayer.video !== video) return;
    tvApplyPendingResume(tvPlayer, video);
    syncTvVideoViewport(video, true);
    tvRefreshCcButton();
    tvUpdateTime();
  });
  video.addEventListener("loadeddata", () => {
    if (!tvPlayer || tvPlayer.video !== video) return;
    syncTvVideoViewport(video);
  });
  // El evento "resize" del video salta cuando cambia la resolución del stream.
  video.addEventListener("resize", () => {
    if (!tvPlayer || tvPlayer.video !== video) return;
    syncTvVideoViewport(video);
  });
  // Presentación tras un seek: mantiene el póster hasta que el video tenga un
  // frame real, sin ocultar ni alterar el <video> (display:none en Android
  // WebView puede dejar la superficie sin imagen).
  const presentFrameAfterSeek = state => {
    if (!state || state.video !== video || state.error || state.presentingFrame) return;
    state.presentingFrame = true;
    clearTimeout(state.seekSpinnerTimer);
    state.seekSpinnerTimer = 0;
    const finish = () => {
      if (tvPlayer !== state || state.video !== video || state.error){
        state.presentingFrame = false;
        return;
      }
      state.presentingFrame = false;
      state.surfaceResetNeeded = false;
      tvHideSpinner();
      if (video.currentTime > 0.05 || video.readyState >= 2) tvDismissBackdrop();
      tvUpdateTime();
    };
    const token = ++state.frameWaitToken;
    let completed = false;
    let fallbackTimer = 0;
    let pollTimer = 0;
    const complete = () => {
      if (completed) return;
      completed = true;
      clearTimeout(fallbackTimer);
      clearTimeout(pollTimer);
      if (state.frameWaitToken !== token) return;
      finish();
    };
    fallbackTimer = setTimeout(complete, 1400);
    if (typeof video.requestVideoFrameCallback === "function"){
      try { video.requestVideoFrameCallback(() => complete()); return; } catch(e){}
    }
    // Respaldo sin requestVideoFrameCallback: esperar frame disponible.
    let tries = 0;
    const poll = () => {
      if (completed) return;
      if (tvPlayer !== state || state.video !== video) return;
      tries += 1;
      if ((!video.seeking && video.readyState >= 2 && video.videoWidth > 0) || tries >= 30){
        requestAnimationFrame(() => requestAnimationFrame(complete));
        return;
      }
      pollTimer = setTimeout(poll, 50);
    };
    poll();
  };
  const presentIfReady = () => {
    const state = tvPlayer;
    if (!state || state.video !== video || state.error || state.presentingFrame) return;
    if (video.seeking) return;
    if (state.recovering){
      if (video.paused || video.readyState < 2) return;
      state.recovering = false;
    }
    if (!tvAtResumeTarget(state, video)) return;
    if (state.surfaceResetNeeded){
      presentFrameAfterSeek(state);
      return;
    }
    clearTimeout(state.seekSpinnerTimer);
    state.seekSpinnerTimer = 0;
    tvHideSpinner();
    if (video.currentTime > 0.05) tvDismissBackdrop();
  };
  video.addEventListener("ratechange", () => {
    const state = tvPlayer;
    if (!state || state.video !== video) return;
    try { if (video.playbackRate !== 1) video.playbackRate = 1; } catch(e){}
  });
  video.addEventListener("timeupdate", () => {
    const state = tvPlayer;
    if (!state || state.video !== video) return;
    try { if (video.playbackRate !== 1) video.playbackRate = 1; } catch(e){}
    const now = Date.now();
    const t = Number(video.currentTime) || 0;
    const prevT = Number(state.lastTimeupdateTime);
    const moved = !Number.isFinite(prevT) || Math.abs(t - prevT) > 0.01;
    state.lastTimeupdateTime = t;
    const advancing = moved && !video.paused && !video.seeking
      && video.readyState >= 2 && t > 0.05;
    if (t > 0.25) state.lastKnownTime = t;
    // Tras 8 s de reproducción estable, renovar el presupuesto de reintentos
    // en el mismo servidor.
    if (state.recoveryAttempts && advancing && now - (state.lastRecoveryAt || 0) > 8000) state.recoveryAttempts = 0;
    if (state.recovering && advancing && now - (state.lastRecoveryAt || 0) > 1000) state.recovering = false;
    // Red de seguridad: si el video ya está avanzando de verdad, nunca puede
    // quedar el spinner/modal de carga tapando la reproducción.
    if (advancing && !state.error && now - (state.spinnerShownAt || 0) > 220){
      if (state.surfaceResetNeeded || state.presentingFrame){
        state.frameWaitToken = (state.frameWaitToken || 0) + 1;
        state.presentingFrame = false;
        state.surfaceResetNeeded = false;
      }
      clearTimeout(state.seekSpinnerTimer);
      state.seekSpinnerTimer = 0;
      tvHideSpinner();
      tvDismissBackdrop();
    }
    tvUpdateTime();
    if (!state.recovering && advancing && tvAtResumeTarget(state, video)){
      if (state.surfaceResetNeeded && !state.presentingFrame){
        presentFrameAfterSeek(state);
      } else if (!state.surfaceResetNeeded && !state.presentingFrame){
        clearTimeout(state.seekSpinnerTimer);
        state.seekSpinnerTimer = 0;
        if (!state.error) tvHideSpinner();
        tvDismissBackdrop();
      }
    }
  });
  video.addEventListener("durationchange", () => { if (tvPlayer && tvPlayer.video === video) tvUpdateTime(); });
  // Spinner de salto largo: solo si el video queda seeking/waiting > 350 ms.
  // No se vuelve a mostrar el póster durante un seek en reproducción: en
  // Android WebView taparlo con una capa opaca mientras carga el nuevo frame
  // podía dejar audio sin imagen. El póster queda solo para carga inicial,
  // cambio de servidor o reconexión.
  const armSeekSpinner = () => {
    const state = tvPlayer;
    if (!state || state.video !== video) return;
    clearTimeout(state.seekSpinnerTimer);
    state.seekSpinnerTimer = setTimeout(() => {
      const live = tvPlayer;
      if (!live || live.video !== video || live.error) return;
      if (live.video.seeking || live.video.readyState < 3){ tvSetSpinner("Cargando…"); }
    }, 350);
  };
  // La imagen de fondo se mantiene hasta que el video realmente avanza
  // (timeupdate con currentTime > 0): así nunca queda pantalla negra al cargar.
  video.addEventListener("seeking", () => {
    const state = tvPlayer;
    if (!state || state.video !== video) return;
    if (state.presentingFrame){
      state.frameWaitToken = (state.frameWaitToken || 0) + 1;
      state.presentingFrame = false;
    }
    state.surfaceResetNeeded = true;
    armSeekSpinner();
  });
  video.addEventListener("waiting", armSeekSpinner);
  video.addEventListener("seeked", () => {
    const state = tvPlayer;
    if (!state || state.video !== video) return;
    if (tvAtResumeTarget(state, video)) presentIfReady();
  });
  video.addEventListener("canplay", () => { presentIfReady(); });
  video.addEventListener("playing", () => {
    const state = tvPlayer;
    if (!state || state.video !== video) return;
    syncTvVideoViewport(video);
    presentIfReady();
    tvUpdateTime();
    if (!state.surfaceResetNeeded && video.currentTime > 0.05 && tvAtResumeTarget(state, video)) tvDismissBackdrop();
    tvShowBottomBar(3000);
  });
  video.addEventListener("pause", () => {
    if (!tvPlayer || tvPlayer.video !== video) return;
    tvUpdateTime();
    tvShowBottomBar(3000);
  });
  video.addEventListener("ended", () => {
    if (!tvPlayer || tvPlayer.video !== video) return;
    tvPlayer.lastKnownTime = 0;
    tvUpdateTime();
    tvShowTopBar("exit");
  });
  video.addEventListener("error", () => {
    const state = tvPlayer;
    if (!state || state.video !== video || state.mount !== tvPlayerMountSeq) return;
    if (state.error) return;
    // Hls.js: intentar recuperar en el mismo servidor antes de cambiar.
    if (state.hls && tvRecoverCurrentServer(state, state.hls, { type: "mediaError", details: "videoElementError", fatal: true })) return;
    // MP4/<video> directo: respaldo con el proxy local (mismo servidor).
    if (tvRetryViaProxy(state, state.direct?.kind === "mp4" ? "mp4" : "m3u8", { keepRecovery: true })) return;
    tvNextCandidate();
  });
  // Toque en pantalla: en celular alterna las barras; en TV Enter = play/pausa.
  video.addEventListener("click", () => {
    if (!tvPlayer || tvPlayer.video !== video || tvPlayer.menuOpen) return;
    if (tvPlayer.touch){ tvToggleTouchBars(); return; }
    handleTvPlayerKey("Enter");
  });
  // Toque en el fondo del overlay (no en botones/barras): mismas barras táctiles.
  overlay.addEventListener("click", event => {
    const state = tvPlayer;
    if (!state || !state.touch || state.menuOpen) return;
    if (event.target !== overlay) return;
    tvToggleTouchBars();
  });
  // Toque en el borde superior (celular): con el iframe del embed cubriendo la
  // pantalla, esta franja es la única zona que abre la barra propia.
  $("#tvPlayerEdgeTop", overlay).addEventListener("click", () => tvToggleTouchBars());
  // Botones táctiles -10s / ▶❚❚ / +10s (solo visibles en celular).
  $("#tvPlBack", overlay).addEventListener("click", () => tvSeek(-10));
  $("#tvPlPlay", overlay).addEventListener("click", () => tvTouchTogglePlay());
  $("#tvPlFwd", overlay).addEventListener("click", () => tvSeek(10));
  // Re-alineación manual: recasa audio y video en el segundo actual (solo HLS).
  $("#tvPlResync", overlay).addEventListener("click", () => {
    tvResyncStream(true);
    tvShowBottomBar(2500);
  });
  $("#tvPlNextEpisode", overlay)?.addEventListener("click", () => tvPlayNextEpisode());
  $("#tvPlAudio", overlay)?.addEventListener("click", () => tvCycleAudioTrack());
}

async function openTvPlayerOverlay(opts){
  removeAppPlayerOverlays();
  $$(".player-frame.player-fullscreen").forEach(player => player.classList.remove("player-fullscreen"));
  document.body.classList.remove("gateway-player-active");
  const parts = buildTvPlayerOverlay(opts.title);
  const touchMode = !isTvMode;
  if (touchMode) parts.overlay.classList.add("tv-player-touch");
  // Imagen de la película de fondo mientras el reproductor nativo carga el
  // stream (o si queda en negro); se retira cuando el video realmente avanza.
  const backdropPath = String(
    opts.backdropPath
    || currentDetailContext?.backdropPath
    || currentDetailContext?.posterPath
    || currentPlayerContext?.posterPath
    || ""
  );
  const overlayBackdropUrl = backdropPath ? img(backdropPath, "w780").replace(/["'\\\s]/g, "") : "";
  // Montado directo en <html>: ningún transform/zoom/filter/overflow del body o #app
  // en modo TV puede desplazar el origen de position:fixed del overlay.
  (document.documentElement || document.body).append(parts.overlay);
  window.cinenovaTvPlayerActive = true;
  window.CinenovaTvRemote?.setPlayerFullscreen(true);
  // Celular: landscape automático mientras el reproductor unificado esté abierto.
  if (touchMode){
    try { window.CinenovaVault?.setPlayerOrientation?.(true); } catch(e){}
    try {
      const lock = screen.orientation?.lock?.("landscape");
      if (lock && typeof lock.catch === "function") lock.catch(() => {});
    } catch(e){}
  }
  tvPlayer = {
    opts,
    overlay: parts.overlay,
    video: parts.video,
    poster: parts.poster,
    spinner: parts.spinner,
    topBar: parts.topBar,
    menu: parts.menu,
    bottomBar: parts.bottomBar,
    hls: null,
    candidates: [],
    index: -1,
    lang: "LAT",
    pendingId: "",
    topTimer: 0,
    bottomTimer: 0,
    seekCommitTimer: 0,
    seekSpinnerTimer: 0,
    presentingFrame: false,
    surfaceResetNeeded: false,
    frameWaitToken: 0,
    spinnerShownAt: 0,
    lastTimeupdateTime: 0,
    viewportTimer: 0,
    viewportSig: "",
    viewportResizeHandler: null,
    viewportVisibilityHandler: null,
    recoveryTimer: 0,
    pendingSeekActive: false,
    pendingSeekTime: 0,
    pendingResumeAt: 0,
    lastKnownTime: 0,
    resumeAt: 0,
    resumeApplied: true,
    recoveryAttempts: 0,
    recovering: false,
    segmentProxyFallbackTried: false,
    extractFallbackUrl: "",
    extractFallbackTried: false,
    extractFallbackKey: "",
    lastRecoveryAt: 0,
    watchdogTimer: 0,
    watchdogTime: 0,
    watchdogAt: 0,
    watchdogStrikes: 0,
    watchdogSeekingSince: 0,
    watchdogSeekingStrikes: 0,
    currentStream: null,
    stallRecoveryAt: 0,
    resyncAt: 0,
    avDrift: 0,
    menuOpen: false,
    seeking: false,
    error: false,
    firstPlay: true,
    mount: 0,
    touch: touchMode,
    // Limpieza defensiva de embeds (ya sin iframes) y respaldo del proxy local.
    embed: null,
    embedFrame: null,
    embedTimer: 0,
    direct: null,
    proxied: false,
    backdropUrl: overlayBackdropUrl,
    nextEpisode: parts.nextEpisode,
    nextDismissed: false,
    nextTarget: null
  };
  tvShowBackdrop();
  wireTvPlayerUi(parts);
  tvStartWatchdog(tvPlayer);
  if (opts.type === "tv"){
    resolveNextEpisodeTarget(opts.id, Number(opts.season) || 1, Number(opts.episode) || 1).then(target => {
      if (!tvPlayer || tvPlayer.overlay !== parts.overlay) return;
      tvPlayer.nextTarget = target;
      tvUpdatePlaybackButtons(tvPlayer, tvPlayer.video);
    }).catch(() => {});
  }
  tvUpdateSwitchLabels();
  tvSetSpinner("Cargando película…");
  if (touchMode){ tvShowTopBar(); tvShowBottomBar(4000); }
  const list = sortCandidatesByLanguage(
    await fetchGatewaySources(opts.type, opts.id, opts.season, opts.episode));
  if (!tvPlayer || !parts.overlay.isConnected) return; // se cerró mientras cargaban las fuentes
  tvPlayer.candidates = list;
  tvUpdateSwitchLabels();
  if (!list.length){
    tvPlayerError("No hay servidores disponibles para este título. Pulsa ← Salir para volver.");
    return;
  }
  tvPlayCandidate(0, "Cargando película…");
}

function closeTvPlayer(){
  const state = tvPlayer;
  if (!state) return;
  tvPlayer = null;
  window.cinenovaTvPlayerActive = false;
  if (state.pendingId){ try { window.CinenovaVault?.cancelEmbedExtract?.(state.pendingId); } catch(e){} }
  tvDestroyHlsOf(state);
  tvRemoveEmbedFrame(state);
  try {
    state.video.pause();
    state.video.removeAttribute("src");
    state.video.load();
  } catch(e){}
  clearTimeout(state.topTimer);
  clearTimeout(state.bottomTimer);
  clearTimeout(state.seekCommitTimer);
  clearTimeout(state.seekSpinnerTimer);
  clearTimeout(state.recoveryTimer);
  clearTimeout(state.viewportTimer);
  if (state.watchdogTimer){ clearInterval(state.watchdogTimer); state.watchdogTimer = 0; }
  state.frameWaitToken = (state.frameWaitToken || 0) + 1;
  if (state.viewportResizeHandler) window.removeEventListener("resize", state.viewportResizeHandler);
  if (state.viewportVisibilityHandler) document.removeEventListener("visibilitychange", state.viewportVisibilityHandler);
  state.overlay.remove();
  document.body.classList.remove("player-open");
  window.CinenovaTvRemote?.setPlayerFullscreen(false);
  // Celular: liberar la orientación forzada al cerrar el reproductor.
  if (state.touch){
    try { window.CinenovaVault?.setPlayerOrientation?.(false); } catch(e){}
    try { screen.orientation?.unlock?.(); } catch(e){}
  }
  if (isTvMode) requestAnimationFrame(() => {
    const saved = tvPlaybackReturn;
    tvPlaybackReturn = null;
    if (saved && (location.hash || "#/") === saved.hash){
      if (saved.categoryIndex != null) tvCategoryIndex = saved.categoryIndex;
      const card = saved.itemId ? $(`#app .card[data-tv-id="${saved.itemId}"]`) : null;
      if (card){
        card.focus({preventScroll:true});
        card.scrollIntoView?.({block:"nearest",inline:"nearest"});
        tvUpdateFocusInfo(card);
        lastPlaybackTrigger = null;
        return;
      }
    }
    const context = currentPlayerContext;
    const playedEpisode = context?.type === "tv"
      ? $$(".episode-list .episode-card, .episode-grid .episode-card").find(card =>
        Number(card.dataset.season) === Number(context.season) && Number(card.dataset.episode) === Number(context.episode))
      : null;
    const target = (lastPlaybackTrigger?.isConnected ? lastPlaybackTrigger : null)
      || playedEpisode?.querySelector(".episode-link")
      || playedEpisode
      || $("[data-act='play-detail']")
      || $(".episode-card");
    try { target?.focus({preventScroll:true}); target?.scrollIntoView?.({block:"nearest"}); } catch(e){}
    lastPlaybackTrigger = null;
  });
}

/** Mapa único del control remoto D-Pad del reproductor TV propio. */
function handleTvPlayerKey(rawKey){
  const state = tvPlayer;
  if (!state) return false;
  const key = String(rawKey === "Spacebar" ? " " : rawKey);
  const enter = key === "Enter" || key === "OK" || key === " " || key === "MediaPlayPause";
  const back = key === "Escape" || key === "Backspace" || key === "BrowserBack" || key === "GoBack";
  const arrows = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key);
  if (!enter && !back && !arrows) return false;
  // 1) Lista de servidores abierta: solo navega el menú.
  if (state.menuOpen){
    if (key === "ArrowUp" || key === "ArrowDown"){
      tvMoveServerMenuFocus(key === "ArrowUp" ? -1 : 1);
      return true;
    }
    if (enter){
      document.activeElement?.closest?.("#tvPlServerMenu .tv-pl-server-item")?.click();
      return true;
    }
    if (back || key === "ArrowLeft"){
      tvCloseServerMenu(true);
      return true;
    }
    return true;
  }
  // 2) Barra superior visible: navegación entre Salir/Idioma/Servidor.
  if (state.topBar.classList.contains("visible")){
    if (key === "ArrowLeft" || key === "ArrowRight"){
      tvMoveTopBarFocus(key === "ArrowLeft" ? -1 : 1);
      return true;
    }
    if (enter){
      document.activeElement?.closest?.("#tvPlayerTopBar button")?.click();
      tvArmTopBar();
      return true;
    }
    if (key === "ArrowDown"){ tvHideTopBar(); return true; }
    if (back){ closeTvPlayer(); return true; }
    return true;
  }
  // 3) Embed a pantalla completa: la tecla viaja al reproductor interno (clic
  //    centrado / postMessage), igual que la Web hace con su iframe del gateway.
  if (state.embed){
    if (key === "ArrowUp"){ tvShowTopBar("server"); return true; }
    if (enter){
      try { state.embedFrame?.contentWindow?.postMessage({type:"cinenova-player-key", key:"Enter"}, "*"); } catch(e){}
      return true;
    }
    if (arrows){
      try { state.embedFrame?.contentWindow?.postMessage({type:"cinenova-player-key", key}, "*"); } catch(e){}
      return true;
    }
    if (back){
      // Atrás abre primero la barra propia (Servidor/Idioma/← Salir); el segundo Atrás sale.
      if (!state.topBar.classList.contains("visible")){ tvShowTopBar("server"); return true; }
      closeTvPlayer();
      return true;
    }
    return true;
  }
  // 4) Viendo la película: controles directos del video.
  if (key === "ArrowUp"){ tvShowTopBar("server"); return true; }
  if (enter){
    if (document.activeElement?.id === "tvPlCc"){ tvToggleSubtitles(); return true; }
    if (document.activeElement?.id === "tvPlNextEpisode"){ tvPlayNextEpisode(); return true; }
    if (document.activeElement?.id === "tvPlResync"){
      tvResyncStream(true);
      tvShowBottomBar(3000);
      return true;
    }
    const video = state.video;
    try { video.paused ? video.play().catch(() => {}) : video.pause(); } catch(e){}
    tvUpdateTime();
    tvShowBottomBar(3000);
    return true;
  }
  if (key === "ArrowLeft" || key === "ArrowRight"){
    // 10 s por pulsación; flecha mantenida (repetición): 30 s.
    const now = Date.now();
    const held = tvPlayerSeekGesture.key === key && now - tvPlayerSeekGesture.at < 700;
    tvPlayerSeekGesture.key = key;
    tvPlayerSeekGesture.at = now;
    tvSeek((key === "ArrowRight" ? 1 : -1) * (held ? 30 : 10));
    return true;
  }
  if (key === "ArrowDown"){
    tvShowBottomBar(3000);
    // Ciclo D-Pad: Resincronizar → CC → Siguiente capítulo.
    const order = [$("#tvPlResync"), $("#tvPlCc"), $("#tvPlNextEpisode")].filter(el => el && !el.hidden);
    const idx = order.indexOf(document.activeElement);
    const target = order[idx >= 0 ? (idx + 1) % order.length : 0];
    if (target){ try { target.focus({preventScroll:true}); } catch(e){} }
    return true;
  }
  if (back){ closeTvPlayer(); return true; }
  return false;
}

window.cinenovaTvPlayerKey = key => handleTvPlayerKey(key);
window.addEventListener("keydown", e => {
  if (!window.cinenovaTvPlayerActive || !tvPlayer) return;
  if (handleTvPlayerKey(e.key)){
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);

function startDetailPlayback(id, type, season = 1, episode = 1, metadata = {}, options = {}){
  const numericId = String(id).match(/^\d+/)?.[0] || "";
  if (!numericId) return toast("No se pudo identificar este título.");
  id = numericId;
  const trigger = options.trigger || document.activeElement;
  lastPlaybackTrigger = trigger;
  const nextContext = makePlayerContext(type, season, episode, metadata);
  // Reproducción en vivo (Ruta A): la app resuelve /v1/sources y reproduce igual
  // que la Web (Hls.js directo + embeds en iframe), sin usar el extractor de descargas.
  if(currentDetailContext) currentDetailContext.id=id;
  currentPlayerContext=nextContext;
  const continueTitle = currentDetailContext?.title || currentPlayerContext?.title || "";
  recordContinue({id, type, title:continueTitle, poster_path:currentDetailContext?.posterPath || "", vote_average:0, season:type === "tv" ? Number(season) || 1 : 0, episode:type === "tv" ? Number(episode) || 1 : 0});
  if (type === "tv") markWatched(id, season, episode);
  const displayTitle=playerDisplayTitle(currentPlayerContext, season, episode);
  $(".player-next-ep-btn")?.setAttribute("hidden","");
  playerSources = [];
  playerSourceId = String(store.get(PLAYER_SOURCE_KEY, "") || "");
  pendingPlayerServerFocus = !isTvMode;
  playerOpenedAt = Date.now();
  isServerMenuOpen = false;
  gatewayPlayerHudOpen = false;
  gatewayPlayerMenuOpen = false;
  playerGatewayState = { mode: "native", hudOpen: false };
  clearTimeout(playerHudTimer); playerHudTimer = 0;
  $$(".player-server-ui").forEach(ui => {
    ui.hidden = true;
    ui.classList.remove("hud-hidden");
    const menu = $(".player-server-menu", ui); if (menu) menu.hidden = true;
    $(".player-server-toggle", ui)?.setAttribute("aria-expanded", "false");
  });
  // Imagen de la película (backdrop con respaldo poster) visible mientras
  // carga el reproductor en Web, Celular y TV: viaja al gateway (&backdrop=)
  // y queda de fondo del contenedor .player-frame con un spinner encima.
  const triggerBackdrop = trigger?.dataset?.backdropPath || trigger?.closest?.("[data-backdrop-path]")?.dataset.backdropPath || "";
  const playbackBackdropPath = String(currentDetailContext?.backdropPath || currentDetailContext?.posterPath || triggerBackdrop || "");
  const playerBackdropUrl = img(playbackBackdropPath, "w780");
  // App nativa (Android TV y celular): reproductor propio unificado sin iframes
  // (video + Hls.js + proxy local), con D-Pad en TV y táctil en celular.
  if (isNativeApp()){
    openTvPlayerOverlay({ type, id, season, episode, title: displayTitle, trigger, backdropPath: playbackBackdropPath });
    return;
  }
  const overlayPlayback = isNativeApp() || isTvMode;
  const gatewaySrc = gatewayEmbedSrc(type, id, season, episode, playbackBackdropPath);
  if (!gatewaySrc) return toast("No se pudo preparar el reproductor del gateway.");
  const playerURL = new URL(gatewaySrc, location.href);
  const gatewayOverlay = isNativeApp() || isTvMode;
  // Paridad Web/celular/TV: title siempre viaja al gateway (barra superior y
  // telemetría del reproductor); cn_tv/cn_app marcan el modo en overlay.
  playerURL.searchParams.set("title", displayTitle);
  if (gatewayOverlay){
    playerURL.searchParams.set(isTvMode ? "cn_tv" : "cn_app", "1");
  }
  document.body.classList.toggle("gateway-player-active", gatewayOverlay);
  const src = playerURL.href;
  if (overlayPlayback){
    removeAppPlayerOverlays();
    const player = document.createElement("div"); player.className = "player-frame player-fullscreen app-player-overlay"; player.id = `player-${id}`;
    player.dataset.gatewayPlayer = gatewaySrc ? "1" : "0";
    const frame = document.createElement("iframe");
    frame.title = "Reproductor de video"; frame.tabIndex = 0; frame.width = "100%"; frame.height = "100%"; frame.setAttribute("frameborder", "0"); frame.allowFullscreen = true;
    frame.setAttribute("tabindex", "0");
    frame.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture"; frame.referrerPolicy = "origin";
    frame.dataset.gatewayPlayer = gatewaySrc ? "1" : "0";
    try { frame.focus({preventScroll:true}); } catch(e) {}
    // TV navegador: el gateway (cn_tv=1) reporta cinenova-player-time; la capa
    // con la imagen se retira recién con reproducción real (tiempo > 0).
    const loader = createPlayerLoader(playerBackdropUrl, true);
    frame.addEventListener("load", () => {
      try { frame.focus({preventScroll:true}); } catch(e) {}
      schedulePlayerLoaderRemoval(loader);
      sendPlayerContext(frame);
      if (document.activeElement?.closest?.(".player-server-ui")) {
        try { frame.contentWindow?.postMessage({type:"cinenova-player-autoplay"}, "*"); } catch(e){}
      } else {
        focusPlayerFrame(frame, true);
      }
      showPlayerHud();
    }, {once:true});
    frame.addEventListener("error", () => { schedulePlayerLoaderRemoval(loader); }, {once:true});
    player.append(loader, frame); createPlayerHud(player, frame); document.body.append(player);
    document.body.classList.add("player-open");
    window.CinenovaTvRemote?.setPlayerFullscreen(true); requestAnimationFrame(() => frame.focus({preventScroll:true}));
    frame.src = src;
    return;
  }
  const player = document.getElementById(`player-${id}`), frame = player?.querySelector("iframe");
  if (!player || !frame) return;
  player.classList.add("player-started");
  player.dataset.gatewayPlayer = gatewaySrc ? "1" : "0";
  frame.dataset.gatewayPlayer = gatewaySrc ? "1" : "0";
  if (frame.dataset.loadedSrc !== src){
    frame.dataset.loadedSrc = src;
    // Web: la imagen de la película queda de fondo del .player-frame con un
    // spinner encima mientras carga el iframe; al terminar, el gateway dibuja
    // esa misma imagen (&backdrop=) hasta confirmar reproducción real.
    const loader = createPlayerLoader(playerBackdropUrl);
    player.append(loader);
    frame.addEventListener("load", () => { sendPlayerContext(frame); schedulePlayerLoaderRemoval(loader); try { frame.focus({preventScroll:true}); } catch(e) {} }, {once:true});
    frame.src = src;
    try { frame.focus({preventScroll:true}); } catch(e) {}
  } else {
    sendPlayerContext(frame);
  }
  createPlayerHud(player, frame);
  player.scrollIntoView({behavior:"smooth", block:"start"});
  if (isTvMode){
    player.classList.add("player-fullscreen");
    document.body.classList.add("player-open");
    createPlayerHud(player, frame);
    showPlayerHud();
    window.CinenovaTvRemote?.setPlayerFullscreen(true);
    requestAnimationFrame(() => frame.focus({preventScroll:true}));
  }
}
function createPlayerHud(player, frame){
  const label=currentPlayerContext?.title ? `${currentPlayerContext.title}${currentPlayerContext.subtitle ? ` · ${currentPlayerContext.subtitle}` : ""}` : player.dataset.title || "";
  let title=$(".player-now-playing",player);
  if(!title){ title=document.createElement("div"); title.className="player-now-playing"; title.setAttribute("aria-live","polite"); player.append(title); }
  title.textContent=label; player.dataset.title=label;
  let next=$(".player-next-ep-btn",player);
  if(!next){ next=document.createElement("button"); next.type="button"; next.className="player-next-ep-btn"; next.tabIndex=0; next.hidden=true; next.addEventListener("click",()=>playFollowingEpisode()); player.append(next); }
  const info=currentPlayerContext?.next;
  next.textContent=info ? `▶ Siguiente capítulo (T${info.season} E${info.episode})` : "";
  if(!info) next.hidden=true;
  ensurePlayerServerUi(player);
  if (!isTvMode || $(".player-hud", player)) return;
  subtitlesEnabled = false;
  const hud = document.createElement("div"); hud.className = "player-hud";
  hud.append(title);
  const cc = document.createElement("button"); cc.type="button"; cc.className="player-cc-btn"; cc.textContent="CC"; cc.dataset.enabled="false"; cc.tabIndex=0;
  cc.setAttribute("aria-label","Subtítulos desactivados. Pulsa Enter para activarlos.");
  cc.addEventListener("click", () => {
    subtitlesEnabled = !subtitlesEnabled;
    cc.dataset.enabled = String(subtitlesEnabled);
    cc.textContent = subtitlesEnabled ? "CC ON" : "CC";
    cc.setAttribute("aria-label", subtitlesEnabled ? "Subtítulos activados. Pulsa Enter para desactivarlos." : "Subtítulos desactivados. Pulsa Enter para activarlos.");
    frame.contentWindow?.postMessage({type:"cinenova-toggle-subtitles",enabled:subtitlesEnabled,language:"es"}, "*");
    showPlayerHud();
  });
  const exit = document.createElement("button"); exit.type="button"; exit.className="player-exit-btn"; exit.textContent="← Salir"; exit.tabIndex=0;
  exit.setAttribute("aria-label","Salir del reproductor");
  exit.addEventListener("click", () => {
    try { frame?.contentWindow?.postMessage({type:"cinenova-player-exit-focus"}, "*"); } catch(e){}
    exitPlayerFullscreen();
  });
  if (isTvMode && player.dataset.gatewayPlayer === "1") { exit.hidden = true; exit.tabIndex = -1; exit.setAttribute("aria-hidden", "true"); }
  // El reproductor nativo del gateway ya dibuja su propio botón CC: ocultamos el flotante de nova.
  if (player.dataset.gatewayPlayer === "1") { cc.hidden = true; cc.tabIndex = -1; cc.setAttribute("aria-hidden", "true"); }
  hud.append(cc, exit); player.append(hud);
}
function ensurePlayerServerUi(player){
  let ui = $(".player-server-ui", player);
  if (ui) return ui;
  ui = document.createElement("div");
  ui.className = "player-server-ui";
  ui.hidden = true;
  isServerMenuOpen = false;
  ui.innerHTML = `<button type="button" class="player-server-toggle" aria-haspopup="listbox" aria-expanded="false">Servidor</button><div class="player-server-menu" role="listbox" hidden></div>`;
  const toggle = $(".player-server-toggle", ui);
  const menu = $(".player-server-menu", ui);
  toggle.addEventListener("click", e => {
    e.preventDefault(); e.stopPropagation();
    togglePlayerServerMenu(ui);
  });
  menu.addEventListener("click", e => {
    const item = e.target.closest(".player-server-item");
    if (!item) return;
    e.preventDefault(); e.stopPropagation();
    selectPlayerSource(item.dataset.candidateId);
  });
  player.append(ui);
  renderPlayerServerUi(ui);
  return ui;
}
function renderPlayerServerUi(ui){
  if (!ui) return;
  const toggle = $(".player-server-toggle", ui), menu = $(".player-server-menu", ui);
  if (!toggle || !menu) return;
  const hasChoice = playerSources.length > 1;
  ui.hidden = !hasChoice;
  if (!hasChoice){
    menu.hidden = true;
    isServerMenuOpen = false;
    toggle.setAttribute("aria-expanded", "false");
    toggle.textContent = "Servidor";
    return;
  }
  const currentIndex = Math.max(0, playerSources.findIndex(c => String(c.id) === String(playerSourceId)));
  const current = playerSources[currentIndex];
  const label = current?.label || current?.provider || "Servidor";
  const language = current?.language && !String(label).includes(current.language) ? ` · ${current.language}` : "";
  toggle.textContent = `Servidor: ${label}${language} (${currentIndex + 1}/${playerSources.length})`;
  toggle.setAttribute("aria-label", `Servidor actual: ${label}${language}. Pulsa Enter para elegir otro.`);
  menu.innerHTML = playerSources.map(candidate => {
    const active = String(candidate.id) === String(playerSourceId);
    return `<button type="button" class="player-server-item${active ? " active" : ""}" role="option" aria-selected="${active}" data-candidate-id="${esc(String(candidate.id))}">${esc(candidate.label || candidate.provider || "Servidor")}</button>`;
  }).join("");
  // La lista solo permanece abierta si el usuario la abrió explícitamente.
  menu.hidden = !isServerMenuOpen;
  if (isServerMenuOpen){
    const focusInside = menu.contains(document.activeElement);
    const target = $(".player-server-item.active", menu) || $(".player-server-item", menu);
    if (target && (focusInside || !menu.contains(document.activeElement))) target.focus({preventScroll:true});
  }
}
function updatePlayerSources(candidates, currentId){
  playerSources = (Array.isArray(candidates) ? candidates : []).filter(candidate => candidate && candidate.id !== undefined && candidate.id !== null);
  if (currentId) playerSourceId = String(currentId);
  else if (playerSourceId && !playerSources.some(candidate => String(candidate.id) === String(playerSourceId))) playerSourceId = "";
  if (!playerSourceId && playerSources.length){
    const saved = String(store.get(PLAYER_SOURCE_KEY, "") || "");
    playerSourceId = playerSources.some(candidate => String(candidate.id) === saved) ? saved : String(playerSources[0].id);
  }
  $$(".player-server-ui").forEach(renderPlayerServerUi);
  if (!isTvMode || !pendingPlayerServerFocus || playerSources.length <= 1) return;
  if (Date.now() - playerOpenedAt > 10000) return;
  const active = document.activeElement;
  const player = $(".player-frame.player-fullscreen") || $(".app-player-overlay");
  const frame = player?.querySelector("iframe");
  if (active && active !== document.body && active !== frame) return;
  pendingPlayerServerFocus = false;
  requestAnimationFrame(() => {
    const ui = $(".player-frame.player-fullscreen .player-server-ui") || $(".player-server-ui");
    const toggle = ui ? $(".player-server-toggle", ui) : null;
    if (toggle && toggle.getClientRects().length) toggle.focus({preventScroll:true});
  });
}
function markPlayerSource(candidateId){
  if (candidateId === undefined || candidateId === null) return;
  playerSourceId = String(candidateId);
  $$(".player-server-ui").forEach(renderPlayerServerUi);
}
function closePlayerServerMenu(ui, options = {}){
  const scope = ui || $(".player-server-ui");
  if (!scope) return;
  const toggle = $(".player-server-toggle", scope), menu = $(".player-server-menu", scope);
  if (menu) menu.hidden = true;
  if (toggle) toggle.setAttribute("aria-expanded", "false");
  isServerMenuOpen = false;
  if (options.focusFrame){
    const player = scope.closest?.(".player-frame") || $(".player-frame.player-fullscreen");
    focusPlayerFrame(player?.querySelector("iframe"), false);
  } else if (options.focusToggle !== false && toggle && toggle.getClientRects().length){
    toggle.focus({preventScroll:true});
  }
  showPlayerHud();
}
function togglePlayerServerMenu(ui, forceOpen){
  if (!ui) return;
  const toggle = $(".player-server-toggle", ui), menu = $(".player-server-menu", ui);
  if (!toggle || !menu || ui.hidden) return;
  const open = forceOpen === true ? true : menu.hidden;
  if (!open){ closePlayerServerMenu(ui); return; }
  menu.hidden = false;
  toggle.setAttribute("aria-expanded", "true");
  isServerMenuOpen = true;
  // La lista abierta bloquea por completo el auto-ocultamiento del HUD.
  clearTimeout(playerHudTimer); playerHudTimer = 0;
  const items = $$(".player-server-item", menu).filter(el => el.getClientRects().length);
  const saved = String(store.get(PLAYER_SOURCE_KEY, "") || "");
  const item = items.find(el => el.classList.contains("active"))
    || items.find(el => String(el.dataset.candidateId || "") === saved)
    || items[0];
  item?.focus({preventScroll:true});
  item?.scrollIntoView?.({block:"nearest"});
  showPlayerHud();
}
function openPlayerServerMenu(){
  const ui = $(".player-frame.player-fullscreen .player-server-ui") || $(".player-server-ui");
  if (ui && !ui.hidden) togglePlayerServerMenu(ui, true);
}
function selectPlayerSource(candidateId){
  if (candidateId === undefined || candidateId === null) return;
  const id = String(candidateId);
  const ui = $(".player-server-ui");
  const player = ui?.closest(".player-frame") || $(".player-frame.player-fullscreen");
  const frame = player?.querySelector("iframe");
  playerSourceId = id;
  store.set(PLAYER_SOURCE_KEY, id);
  isServerMenuOpen = false;
  gatewayPlayerHudOpen = false;
  gatewayPlayerMenuOpen = false;
  clearTimeout(playerHudTimer); playerHudTimer = 0;
  $$(".player-server-ui").forEach(uiEl => {
    const menu = $(".player-server-menu", uiEl);
    if (menu) menu.hidden = true;
    $(".player-server-toggle", uiEl)?.setAttribute("aria-expanded", "false");
    renderPlayerServerUi(uiEl);
  });
  try { frame?.contentWindow?.postMessage({ type: "cinenova-select-candidate", candidateId: id }, "*"); } catch(e){}
  pendingPlayerServerFocus = false;
  requestAnimationFrame(() => {
    const toggle = ui ? $(".player-server-toggle", ui) : null;
    if (toggle && toggle.getClientRects().length) toggle.focus({preventScroll:true});
    else if (frame) focusPlayerFrame(frame, false);
    showPlayerHud();
  });
}
function moveServerMenuFocus(menu, direction){
  const items = $$(".player-server-item", menu).filter(el => el.getClientRects().length);
  if (!items.length) return;
  const at = items.indexOf(document.activeElement);
  const index = at < 0 ? 0 : (at + direction + items.length) % items.length;
  const next = items[index];
  next.focus({preventScroll:true});
  next.scrollIntoView({block:"nearest"});
}
function playerTopBarTargets(player){
  const exit = $(".player-exit-btn:not([hidden])", player);
  const serverUi = $(".player-server-ui", player);
  const toggle = serverUi && !serverUi.hidden ? $(".player-server-toggle", serverUi) : null;
  return [exit, toggle].filter(el => el && !el.hidden && el.getClientRects().length);
}
/**
 * Punto único de control D-Pad del HUD del reproductor. Lo usan tanto el
 * listener keydown en fase de captura como window.cinenovaForwardPlayerKey.
 * Devuelve true cuando la tecla ya fue consumida (no debe reenviarse al iframe).
 */
function handlePlayerHudKeyCore(key, event){
  if (!(isTvMode || isNativeApp())) return false;
  const player = $(".player-frame.player-fullscreen");
  if (!player) return false;
  const hud = $(".player-hud", player);
  const serverUi = $(".player-server-ui", player);
  const menu = serverUi ? $(".player-server-menu", serverUi) : null;
  const toggle = serverUi && !serverUi.hidden ? $(".player-server-toggle", serverUi) : null;
  const exit = $(".player-exit-btn:not([hidden])", player);
  const cc = $(".player-cc-btn:not([hidden])", player);
  const nextBtn = $(".player-next-ep-btn:not([hidden])", player);
  const active = document.activeElement;
  const enter = key === "Enter" || key === "OK" || key === " " || key === "Space" || key === "Spacebar" || key === "MediaPlayPause";
  const back = key === "Escape" || key === "Backspace" || key === "BrowserBack" || key === "GoBack";
  const menuOpen = isServerMenuOpen && Boolean(menu) && !menu.hidden;
  const consume = () => { event?.preventDefault?.(); event?.stopImmediatePropagation?.(); return true; };

  // Back/Escape: cierra la lista si está abierta; si no, sale en una sola pulsación.
  if (back){
    if (menuOpen){ closePlayerServerMenu(serverUi); return consume(); }
    exitPlayerFullscreen();
    return consume();
  }

  if (menuOpen){
    // La lista atrapa el foco: nunca se reenvían teclas al reproductor.
    if (key === "ArrowUp"){ moveServerMenuFocus(menu, -1); return consume(); }
    if (key === "ArrowDown"){ moveServerMenuFocus(menu, 1); return consume(); }
    if (enter){
      const item = active?.closest?.(".player-server-item")
        || $(".player-server-item.active", menu)
        || $(".player-server-item", menu);
      item?.click?.();
      return consume();
    }
    if (key === "ArrowLeft"){ closePlayerServerMenu(serverUi); return consume(); }
    if (key === "ArrowRight"){ closePlayerServerMenu(serverUi, { focusFrame:true }); return consume(); }
    return consume();
  }

  // Píldora "Siguiente capítulo": mantiene su navegación simple.
  if (nextBtn && nextBtn.contains(active)){
    if (enter){ nextBtn.click(); return consume(); }
    if (key === "ArrowUp"){ (toggle || exit)?.focus({preventScroll:true}); showPlayerHud(); return consume(); }
    if (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowDown"){
      focusPlayerFrame($("iframe", player), false); showPlayerHud(); return consume();
    }
    return false;
  }

  const inTopBar = Boolean(active && ((exit && active === exit) || (toggle && active === toggle)));
  const inHud = Boolean(hud && active && hud.contains(active));

  // ArrowLeft/ArrowRight rotan entre ← Salir y Servidor: ...
  if ((key === "ArrowLeft" || key === "ArrowRight") && (inTopBar || inHud)){
    const targets = playerTopBarTargets(player);
    if (targets.length){
      const index = Math.max(0, targets.indexOf(active));
      const dir = key === "ArrowLeft" ? -1 : 1;
      const next = targets[(index + dir + targets.length) % targets.length];
      next?.focus({preventScroll:true});
      showPlayerHud();
      return consume();
    }
  }

  // ArrowDown desde la barra superior vuelve a los controles del reproductor.
  if (key === "ArrowDown" && (inTopBar || inHud)){
    if (nextBtn && nextBtn.getClientRects().length) nextBtn.focus({preventScroll:true});
    else focusPlayerFrame($("iframe", player), false);
    showPlayerHud();
    return consume();
  }

  if (enter && inTopBar){
    if (active === exit){ exitPlayerFullscreen(); return consume(); }
    if (active === toggle){ togglePlayerServerMenu(serverUi, true); return consume(); }
  }
  if (enter && inHud && active === cc){ cc.click(); return consume(); }

  // ArrowUp en la barra/foco del HUD: abre la lista o vuelve a Servidor/← Salir.
  if (key === "ArrowUp" && (inTopBar || inHud)){
    const target = toggle || exit;
    if (target){
      if (active === toggle) togglePlayerServerMenu(serverUi, true);
      else target.focus({preventScroll:true});
      showPlayerHud();
      return consume();
    }
  }

  // ArrowUp despierta el HUD y lleva el foco a la barra superior (Servidor/← Salir).
  if (key === "ArrowUp" && !inTopBar && !inHud){
    const modalOpen = $("#modal") && !$("#modal").classList.contains("hidden");
    const frame = $("iframe", player);
    const focusInPlayer = !active || active === document.body || active === document.documentElement || active === frame || player.contains(active);
    if (!modalOpen && focusInPlayer){
      const target = toggle || exit;
      if (target){
        showPlayerHud(key);
        target.focus({preventScroll:true});
        return consume();
      }
    }
  }

  return false;
}
function createPlayerLoader(backdropUrl, keepUntilPlayback){
  const loader = document.createElement("div");
  loader.className = "player-loader"; loader.setAttribute("aria-live", "polite");
  if (backdropUrl){
    loader.classList.add("player-loader-backdrop");
    loader.style.setProperty("--player-loader-backdrop", `url('${String(backdropUrl).replace(/["'\\\s]/g, "")}')`);
  }
  loader.innerHTML = '<div class="spinner"></div><span>Cargando reproductor…</span>';
  if (keepUntilPlayback) loader.dataset.keepUntilPlayback = "1";
  armPlayerLoaderFallback(loader, keepUntilPlayback ? 20000 : 4000);
  return loader;
}
function armPlayerLoaderFallback(loader, ms){
  clearTimeout(loader._fallbackTimer);
  // Red de seguridad: si el reproductor nunca confirma reproducción, la capa
  // se retira para no tapar avisos propios del gateway (nunca antes de eso
  // cuando sí hay confirmación vía cinenova-player-time con tiempo > 0).
  loader._fallbackTimer = setTimeout(() => removePlayerLoader(loader), ms);
}
function schedulePlayerLoaderRemoval(loader){
  if (!loader || !loader.isConnected) return;
  clearTimeout(loader._fallbackTimer); clearTimeout(loader._hideTimer);
  if (loader.dataset.keepUntilPlayback === "1"){
    // El gateway (cn_tv/cn_app) reporta el inicio real: la imagen se oculta
    // únicamente con cinenova-player-time de tiempo > 0.
    armPlayerLoaderFallback(loader, 20000);
    return;
  }
  // Sin reporte de tiempo (modo embed web), el iframe ya carga con la misma
  // imagen (&backdrop=): la capa de nova se retira y la imagen sigue visible
  // dentro del gateway hasta que arranca la reproducción de verdad.
  loader._hideTimer = setTimeout(() => removePlayerLoader(loader), 600);
}
function removePlayerLoader(loader){
  clearTimeout(loader._fallbackTimer); clearTimeout(loader._hideTimer); loader.remove();
}
/** Retira la capa de carga cuando el reproductor confirma reproducción real. */
function dismissPlayerLoadingBackdrop(sourceWindow){
  if (!sourceWindow) return;
  const player = $$(".player-frame").find(p => $("iframe", p)?.contentWindow === sourceWindow);
  if (!player) return;
  $$(".player-loader", player).forEach(removePlayerLoader);
}
function showPlayerHud(key){
  const player = $(".player-frame.player-fullscreen");
  player?.querySelector(".player-hud")?.classList.add("visible");
  player?.querySelector(".player-server-ui")?.classList.remove("hud-hidden");
  if (player){
    clearTimeout(playerHudTimer);
    // Con la lista de servidores abierta el auto-ocultamiento queda bloqueado.
    playerHudTimer = isServerMenuOpen ? 0 : setTimeout(hidePlayerHud, 4000);
  }
  player?.querySelector("iframe")?.contentWindow?.postMessage({type:"cinenova-show-controls",key}, "*");
}
function hidePlayerHud(){
  const player = $(".player-frame.player-fullscreen");
  if (!player) return;
  // La lista abierta detiene por completo el temporizador: el menú nunca desaparece.
  if (isServerMenuOpen){ clearTimeout(playerHudTimer); playerHudTimer = 0; return; }
  const ui = $(".player-server-ui", player);
  const hud = $(".player-hud", player);
  if (hud){
    if (hud.contains(document.activeElement)) $("iframe", player)?.focus({preventScroll:true});
    hud.classList.remove("visible");
  }
  if (ui){
    if (ui.contains(document.activeElement)) $("iframe", player)?.focus({preventScroll:true});
    ui.classList.add("hud-hidden");
  }
}
["pointermove","mousemove"].forEach(type => document.addEventListener(type, () => {
  if ($(".player-frame.player-fullscreen")) showPlayerHud();
}, {passive:true}));
window.cinenovaExitPlayerFullscreen = () => {
  const frame = $(".player-frame.player-fullscreen iframe");
  $$(".player-frame.player-fullscreen").forEach(player => player.classList.remove("player-fullscreen"));
  $$(".app-player-overlay").forEach(player => { destroyPlayerHls(player); $$("video", player).forEach(video => { try{ video.pause(); video.removeAttribute("src"); video.load(); }catch(e){} }); const loader=$(".player-loader",player); if(loader){ removePlayerLoader(loader); } player.remove(); });
  frame?.blur();
  gatewayPlayerHudOpen = false;
  gatewayPlayerMenuOpen = false;
  playerGatewayState = { mode: "native", hudOpen: false };
  document.body.classList.remove("gateway-player-active");
  document.body.classList.remove("player-open");
  window.CinenovaTvRemote?.setPlayerFullscreen(false);
  if (isTvMode) requestAnimationFrame(() => {
    const saved = tvPlaybackReturn;
    tvPlaybackReturn = null;
    if (saved && (location.hash || "#/") === saved.hash){
      if (saved.categoryIndex != null) tvCategoryIndex = saved.categoryIndex;
      const card = saved.itemId ? $(`#app .card[data-tv-id="${saved.itemId}"]`) : null;
      if (card){
        card.focus({preventScroll:true});
        card.scrollIntoView?.({block:"nearest",inline:"nearest"});
        tvUpdateFocusInfo(card);
        lastPlaybackTrigger = null;
        return;
      }
    }
    const context = currentPlayerContext;
    const playedEpisode = context?.type === "tv"
      ? $$(".episode-list .episode-card, .episode-grid .episode-card").find(card => Number(card.dataset.season) === Number(context.season) && Number(card.dataset.episode) === Number(context.episode))
      : null;
    const target = (lastPlaybackTrigger?.isConnected ? lastPlaybackTrigger : null)
      || playedEpisode?.querySelector(".episode-link")
      || playedEpisode
      || $("[data-act='play-detail']")
      || $(".episode-card");
    target?.focus({preventScroll:true}); target?.scrollIntoView?.({block:"nearest",inline:"nearest"});
    lastPlaybackTrigger = null;
  });
};
window.addEventListener("message", event => {
  const type = event.data?.type;
  if (type === "cinenova-exit-player") exitPlayerFullscreen();
  else if (type === "cinenova-player-hud-state"){
    gatewayPlayerHudOpen = Boolean(event.data?.open);
    gatewayPlayerMenuOpen = Boolean(event.data?.menu);
  }
  else if (type === "cinenova-player-state"){
    playerGatewayState = {
      mode: event.data?.mode === "embed" ? "embed" : "native",
      hudOpen: Boolean(event.data?.hudOpen)
    };
    gatewayPlayerHudOpen = playerGatewayState.hudOpen;
    if (!playerGatewayState.hudOpen) gatewayPlayerMenuOpen = false;
  }
  else if (type === "cinenova-player-exit-focus") {
    const frame = $(".player-frame.player-fullscreen iframe, .app-player-overlay iframe");
    try { frame?.focus?.({preventScroll:true}); frame?.contentWindow?.postMessage({type:"cinenova-player-focus"}, "*"); } catch(e){}
    showPlayerHud();
  }
  else if (type === "cinenova-player-time"){
    updateNextEpisodeButton(event.data?.currentTime, event.data?.duration);
    // Inicio real de reproducción: la imagen de carga del contenedor se oculta.
    if (Number(event.data?.currentTime) > 0) dismissPlayerLoadingBackdrop(event.source);
  }
  else if (type === "cinenova-player-ended") showNextEpisodeOnEnded();
  else if (type === "cinenova-next-episode"){
    // El gateway envía {tmdbId, season, episode} (T actual · E+1): se resuelve
    // E+1 o T+1 · E1 y se carga dentro del mismo reproductor, sin salir a la ficha.
    const frame = $(".player-frame.player-fullscreen iframe") || $(".player-frame iframe");
    if (frame && event.source === frame.contentWindow) playFollowingEpisode(event.data);
  }
  else if (type === "cinenova-sources") updatePlayerSources(event.data?.candidates, event.data?.currentId);
  else if (type === "cinenova-source-selected") markPlayerSource(event.data?.candidateId);
  else if (type === "cinenova-open-servers") openPlayerServerMenu();
  else if (type === "cinenova-player-subtitle-focus") { showPlayerHud(); $(".player-frame.player-fullscreen .player-cc-btn")?.focus({preventScroll:true}); }
  else if (type === "cinenova-player-activity") showPlayerHud();
  else if (type === "cinenova-player-back-confirmation") toast("Presiona Atrás otra vez para salir");
});
function playerOwnsNextEpisodeUI(button){
  const player = button?.closest(".player-frame") || $(".player-frame.player-fullscreen");
  return player?.dataset.gatewayPlayer === "1";
}
function updateNextEpisodeButton(currentTime, duration){
  const button = $(".player-next-ep-btn");
  if (!button) return;
  if (playerOwnsNextEpisodeUI(button)){ button.hidden = true; return; }
  const time = Number(currentTime), total = Number(duration);
  const show = Boolean(currentPlayerContext?.next) && Number.isFinite(time) && Number.isFinite(total) && total > 0 && time > 0 && total - time <= 75;
  button.hidden = !show;
}
function showNextEpisodeOnEnded(){
  const button = $(".player-next-ep-btn");
  if (!button || playerOwnsNextEpisodeUI(button) || !currentPlayerContext?.next) return;
  button.hidden = false;
  showPlayerHud();
}
async function playFollowingEpisode(hint = null){
  const series=currentDetailContext;
  const numericId = String(series?.id || hint?.tmdbId || "").match(/^\d+/)?.[0] || "";
  let next=currentPlayerContext?.next || null;
  if(!next && hint && Number(hint.season) > 0 && Number(hint.episode) > 0){
    // Sin contexto propio (p. ej. arranque directo del reproductor): el gateway
    // aporta T actual · E+1; si la temporada terminó, salta a T+1 · E1.
    next = await resolveNextEpisodeTarget(numericId, Number(hint.season), Number(hint.episode));
  }
  if(!next || !series || series.type!=="tv" || !numericId) return toast("No hay otro capítulo disponible.");
  let metadata={name:`Episodio ${next.episode}`,runtime:series.runTime};
  try{ const season=await api(`/tv/${numericId}/season/${next.season}`), match=season.episodes?.find(item=>Number(item.episode_number)===Number(next.episode)); if(match) metadata={name:match.name||metadata.name,runtime:Number(match.runtime)||metadata.runtime}; }catch(e){}
  if($("#playSeason")){ $("#playSeason").value=String(next.season); loadSeason(numericId,next.season); }
  startDetailPlayback(numericId,"tv",next.season,next.episode,metadata);
}

/** E+1 dentro de la temporada indicada o, si ya no existe, T+1 · E1 (TMDB). */
async function resolveNextEpisodeTarget(seriesId, season, episode){
  if(!seriesId) return null;
  const seasonNumber = Number(season) || 1, episodeNumber = Number(episode) || 0;
  try{
    const current=await api(`/tv/${seriesId}/season/${seasonNumber}`);
    const numbers=(current.episodes || []).map(item=>Number(item.episode_number)||0).filter(Boolean).sort((a,b)=>a-b);
    const nextInSeason=numbers.find(n=>n>episodeNumber);
    if(nextInSeason) return {season:seasonNumber, episode:nextInSeason};
    const detail=await api(`/tv/${seriesId}`);
    const laterSeasons=(detail.seasons || []).map(item=>Number(item.season_number)||0)
      .filter(n=>n>seasonNumber).sort((a,b)=>a-b);
    for(const nextSeason of laterSeasons){
      const seasonData=await api(`/tv/${seriesId}/season/${nextSeason}`);
      const first=(seasonData.episodes || []).map(item=>Number(item.episode_number)||0).filter(Boolean).sort((a,b)=>a-b)[0];
      if(first) return {season:nextSeason, episode:first};
    }
    return null;
  }catch(e){ return null; }
}

function playEpisodeCardDirect(card, event){
  if (!card || !(isTvMode || isNativeApp())) return false;
  const seriesId = currentDetailContext?.id;
  if (!seriesId) return false;
  const link = card.querySelector(".episode-link");
  if (link?.getAttribute("aria-disabled") === "true") return false;
  const season = Number(card.dataset.season) || 1;
  const episode = Number(card.dataset.episode) || 0;
  if (!episode) return false;
  event?.preventDefault?.(); event?.stopPropagation?.();
  const seasonSelect = $("#playSeason");
  if (seasonSelect) seasonSelect.value = String(season);
  const name = card.querySelector(".episode-meta strong")?.textContent?.trim() || `Episodio ${episode}`;
  const runtime = Number(card.dataset.runtime) || Number(currentDetailContext?.runTime) || 0;
  startDetailPlayback(seriesId, "tv", season, episode, { name, runtime }, { trigger: link || card });
  return true;
}
function focusPlayerFrame(frame, autoplay = false){
  try{
    frame.setAttribute("tabindex", "0");
    frame.focus({preventScroll:true}); const win = frame.contentWindow;
    if (frame.dataset.gatewayPlayer === "1"){
      try { win?.postMessage({type:"cinenova-show-controls"}, "*"); } catch(e){}
      return;
    }
    let doc; try { doc = frame.contentDocument; } catch(e) { doc = null; }
    win?.postMessage({type:autoplay ? "cinenova-player-autoplay" : "cinenova-player-focus"}, "*");
    if (!doc) return;
    installSameOriginPlayerBridge(doc, win);
    win?.focus();
    if (doc){ const active = doc.activeElement; if (!active || active === doc.body || active === doc.documentElement){
      const play = doc.querySelector("#pbtn, .pbtn, video, button, [tabindex='0']");
      if (play && play !== doc.querySelector("video")) play.focus?.({preventScroll:true});
      else { doc.body.tabIndex = -1; doc.body.focus({preventScroll:true}); }
    }}
  }catch(e){}
}
function installSameOriginPlayerBridge(doc, win){
  if (!doc?.documentElement || doc.documentElement.dataset.cinenovaPlayerBridge) return;
  doc.documentElement.dataset.cinenovaPlayerBridge = "1";
  const send = type => { try { win.parent.postMessage({type}, "*"); } catch(e){} };
  const view = doc.defaultView || win;
  const arrows = ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"];
  let lastBackPressAt = 0;
  view.addEventListener("keyup", e => { if (arrows.includes(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  view.addEventListener("keypress", e => { if (arrows.includes(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  view.addEventListener("keydown", e => {
    if (["Escape","Backspace","BrowserBack"].includes(e.key)){
      e.preventDefault(); e.stopImmediatePropagation();
      const now = Date.now();
      if (now - lastBackPressAt <= 1400) { lastBackPressAt = 0; send("cinenova-exit-player"); }
      else { lastBackPressAt = now; send("cinenova-player-back-confirmation"); }
      return;
    }
    lastBackPressAt = 0;
    send("cinenova-player-activity");
    const video = doc.querySelector("video");
    if (["Enter"," ","Space","MediaPlayPause"].includes(e.key)){
      e.preventDefault(); e.stopImmediatePropagation();
      if (video){ if (video.paused) video.play?.().catch?.(() => {}); else video.pause(); }
      else { const target=doc.activeElement; if (target && target!==doc.body) target.click?.(); }
    } else if (arrows.includes(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation();
      const active=doc.activeElement||doc.body;
      {
        const controls=[...doc.querySelectorAll('button:not(:disabled),a[href],select:not(:disabled),input:not(:disabled):not([type="hidden"]),[role="button"],[role="menuitem"],[role="option"],[tabindex],[onclick],li,.item')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=="hidden"&&getComputedStyle(el).display!=="none");
        const focused=active.closest?.('button,a[href],select,input,[role="button"],[role="menuitem"],[role="option"],[tabindex],[onclick],li,.item');
        const rect=focused?.getBoundingClientRect();
        if (!controls.includes(focused)) controls[0]?.focus({preventScroll:true});
        else {
          const top = Math.min(...controls.map(el=>el.getBoundingClientRect().top));
          const topRow = rect.top <= top + Math.max(40, rect.height*.8);
          const row = controls.filter(el=>Math.abs(el.getBoundingClientRect().top-rect.top)<Math.max(30,rect.height*.7));
          { const dx=e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:0,dy=e.key==="ArrowUp"?-1:e.key==="ArrowDown"?1:0,cx=rect.left+rect.width/2,cy=rect.top+rect.height/2; const next=controls.filter(el=>el!==focused).map(el=>{const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,p=dx?(x-cx)*dx:(y-cy)*dy,c=dx?Math.abs(y-cy):Math.abs(x-cx);return{el,score:p+c*1.5,p};}).filter(x=>x.p>4).sort((a,b)=>a.score-b.score)[0]; next?.el.focus({preventScroll:true}); next?.el.scrollIntoView?.({block:"nearest",inline:"nearest"}); }
        }
      }
    }
  }, true);
  win.addEventListener("message", e => {
    if (e.source !== win.parent || !["cinenova-player-focus","cinenova-player-autoplay"].includes(e.data?.type)) return;
    const play=doc.querySelector('#pbtn,.pbtn,.play-overlay,[class*="play-overlay" i],[aria-label*="play" i],[title*="play" i],video');
    if (play && play.tagName !== "VIDEO"){ play.focus?.({preventScroll:true}); if(e.data.type === "cinenova-player-autoplay") play.click?.(); }
    else if (play?.tagName === "VIDEO"){ if(e.data.type === "cinenova-player-autoplay") play.play?.().catch?.(() => {}); doc.body.tabIndex=-1; doc.body.focus({preventScroll:true}); }
  });
  const installFrame = child => {
    const attach=()=>{ try{ installSameOriginPlayerBridge(child.contentDocument,child.contentWindow); }catch(e){} };
    child.addEventListener("load",attach); attach();
  };
  doc.querySelectorAll("iframe").forEach(installFrame);
  new MutationObserver(()=>doc.querySelectorAll("iframe").forEach(child=>{
    if(child.dataset.cinenovaObserved)return; child.dataset.cinenovaObserved="1"; installFrame(child);
  })).observe(doc.documentElement,{childList:true,subtree:true});
}
function normalizeTvPlayerKey(rawKey){
  const key = String(rawKey ?? "");
  const map = {
    "DPAD_CENTER":"Enter","DPAD_ENTER":"Enter","OK":"Enter","KEYCODE_ENTER":"Enter","Enter":"Enter","23":"Enter","66":"Enter",
    "DPAD_UP":"ArrowUp","KEYCODE_DPAD_UP":"ArrowUp","ArrowUp":"ArrowUp","19":"ArrowUp",
    "DPAD_DOWN":"ArrowDown","KEYCODE_DPAD_DOWN":"ArrowDown","ArrowDown":"ArrowDown","20":"ArrowDown",
    "DPAD_LEFT":"ArrowLeft","KEYCODE_DPAD_LEFT":"ArrowLeft","ArrowLeft":"ArrowLeft","21":"ArrowLeft",
    "DPAD_RIGHT":"ArrowRight","KEYCODE_DPAD_RIGHT":"ArrowRight","ArrowRight":"ArrowRight","22":"ArrowRight",
    "KEYCODE_MEDIA_PLAY_PAUSE":"MediaPlayPause","MEDIA_PLAY_PAUSE":"MediaPlayPause","MediaPlayPause":"MediaPlayPause","85":"MediaPlayPause",
    "KEYCODE_BACK":"Escape","Back":"Escape","GoBack":"Escape","BrowserBack":"Escape","Escape":"Escape","4":"Escape",
    "Backspace":"Backspace",
    "Space":" ","Spacebar":" "," ":" "
  };
  return map[key] || key;
}
let playerKeyClosing = false;
function activePlayerSurface(){
  const player = $(".player-frame.player-fullscreen") || $(".app-player-overlay");
  if (!player || !player.getClientRects().length) return null;
  const frame = $("iframe", player);
  if (!frame || !frame.getClientRects().length) return null;
  return player;
}
function focusPlayerIframe(frame){
  if (!frame) return;
  try { frame.setAttribute("tabindex", "0"); frame.focus({preventScroll:true}); } catch(e){}
}
/**
 * Captura global del control remoto mientras el reproductor está abierto.
 * Ninguna tecla debe llegar al catálogo TV: todas se envían al iframe del gateway.
 */
/** HUD o menú de servidores propios de Nova con el foco dentro. */
function playerLocalHudFocused(player){
  if (!player) return false;
  if (isServerMenuOpen) return true;
  const active = document.activeElement;
  if (!active) return false;
  const ui = $(".player-server-ui", player);
  if (ui && !ui.hidden && !ui.classList.contains("hud-hidden") && ui.contains(active)) return true;
  const hud = $(".player-hud", player);
  return Boolean(hud && hud.classList.contains("visible") && hud.contains(active));
}
function postPlayerFrameKey(player, key){
  try { $("iframe", player)?.contentWindow?.postMessage({type:"cinenova-player-key", key}, "*"); } catch(e){}
}
function forwardPlayerRemoteKey(rawKey, event){
  const player = activePlayerSurface();
  if (!player) return false;
  const key = normalizeTvPlayerKey(rawKey);
  const enter = key === "Enter" || key === " " || key === "MediaPlayPause";
  const arrows = ["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(key);
  const back = key === "Escape" || key === "Backspace";
  if (!enter && !arrows && !back) return false;
  event?.preventDefault?.(); event?.stopImmediatePropagation?.();
  const gateway = player.dataset.gatewayPlayer === "1";
  const frame = $("iframe", player);
  const postKey = value => { try { frame?.contentWindow?.postMessage({type:"cinenova-player-key", key:value}, "*"); } catch(e){} };
  if (gateway){
    const hudOpen = Boolean(playerGatewayState.hudOpen || gatewayPlayerHudOpen);
    // Barra superior ← Salir / Idioma / Servidor abierta: todo va al gateway,
    // sin toques nativos, para que el iframe no secuestre el D-Pad.
    if (hudOpen){
      postKey(key);
      showPlayerHud(key);
      return true;
    }
    // HUD/menú local de Nova con foco: se conserva su navegación propia.
    if (playerLocalHudFocused(player)){
      if (handlePlayerHudKeyCore(key, event)) return true;
      if (enter || arrows) return true;
    }
    if (back){
      if (!playerKeyClosing){
        playerKeyClosing = true;
        exitPlayerFullscreen();
        setTimeout(() => { playerKeyClosing = false; }, 800);
      }
      return true;
    }
    if (key === "ArrowUp"){
      // Despliega la barra superior del gateway (Salir/Idioma/Servidor).
      postKey(key);
      gatewayPlayerHudOpen = true;
      gatewayPlayerMenuOpen = false;
      showPlayerHud(key);
      return true;
    }
    focusPlayerIframe(frame);
    // Todos los servidores se reproducen en el reproductor nativo del gateway:
    // cada tecla viaja por postMessage, sin toques falsos al iframe.
    postKey(key);
    showPlayerHud(key);
    return true;
  }
  // HUD/menú local de Nova enfocado: navegación de la UI propia, sin toques al embed.
  if (playerLocalHudFocused(player)){
    if (handlePlayerHudKeyCore(key, event)) return true;
    if (enter || arrows) return true;
  }
  if (back){
    if (!playerKeyClosing){
      playerKeyClosing = true;
      exitPlayerFullscreen();
      setTimeout(() => { playerKeyClosing = false; }, 800);
    }
    return true;
  }
  focusPlayerIframe(frame);
  postKey(key);
  if (key === "ArrowUp"){ gatewayPlayerHudOpen = false; gatewayPlayerMenuOpen = false; }
  showPlayerHud(key);
  return true;
}
function handleFullscreenPlayerKey(key, player, event){
  if (!player || player.classList.contains("offline-player-overlay")) return false;
  if (!["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Enter"," ","Space","MediaPlayPause"].includes(key)) return false;
  const frame = $("iframe", player);
  event?.preventDefault(); event?.stopImmediatePropagation();
  if (key === " " || key === "Space"){ frame?.contentWindow?.postMessage({type:"cinenova-player-key",key:" "}, "*"); return true; }
  frame?.contentWindow?.postMessage({type:"cinenova-player-key", key}, "*");
  return true;
}
function handlePlayerHudKey(key, player, event){
  const hud = $(".player-hud", player), focused = document.activeElement;
  const nextBtn = $(".player-next-ep-btn:not([hidden])", player);
  if (nextBtn?.contains(focused)){
    event?.preventDefault(); event?.stopImmediatePropagation(); showPlayerHud();
    if (key === "Enter") { nextBtn.click(); return true; }
    if (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp") { $(".player-cc-btn", hud)?.focus({preventScroll:true}); return true; }
    return true;
  }
  if (!hud?.contains(focused)) return false;
  const frame = $("iframe", player);
  event?.preventDefault(); event?.stopImmediatePropagation(); showPlayerHud();
  if (key === "Enter") { focused.click(); return true; }
  if (key === "ArrowDown" && nextBtn) { nextBtn.focus({preventScroll:true}); return true; }
  if (["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(key)) {
    frame?.focus({preventScroll:true}); frame?.contentWindow?.postMessage({type:"cinenova-player-key",key}, "*"); return true;
  }
  return true;
}
window.cinenovaForwardPlayerKey = rawKey => {
  const key = normalizeTvPlayerKey(rawKey);
  if (forwardPlayerRemoteKey(key)) return true;
  if (handlePlayerHudKeyCore(key)) return true;
  const player = $(".player-frame.player-fullscreen");
  const gatewayFrame = player?.dataset.gatewayPlayer === "1" ? $("iframe", player) : null;
  if (["Escape","Backspace","BrowserBack"].includes(key) && player){ exitPlayerFullscreen(); return true; }
  if (!["Escape","Backspace","BrowserBack"].includes(key)) lastPlayerBackTime = 0;
  const keyForEmbed = ["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Enter"," ","Space","MediaPlayPause"].includes(key) ? key : undefined;
  if (gatewayFrame && keyForEmbed){
    showPlayerHud(keyForEmbed);
    try { gatewayFrame.contentWindow?.postMessage({type:"cinenova-player-key", key:keyForEmbed}, "*"); } catch(e){ return false; }
    return true;
  }
  showPlayerHud(keyForEmbed);
  activateNativeTvMode();
  if (player && handlePlayerHudKey(key, player)) return true;
  if (player && handleFullscreenPlayerKey(key, player)) return true;
  const frame = $(".app-player-overlay iframe, .player-frame.player-fullscreen iframe");
  const win = frame?.contentWindow;
  if (!win) return false;
  try { win.postMessage({type:"cinenova-player-key", key}, "*"); } catch(e) { return false; }
  return true;
};

async function person(id){
  const t = routeToken;
  app.innerHTML = `<div class="dsk"></div>`;
  let p;
  try{ p = await api(`/person/${id}`, {append_to_response:"combined_credits,external_ids"}); }
  catch(e){ if (t === routeToken) notFound(); return; }
  if (!p.biography){ try{ p.biography = (await api(`/person/${id}`, {language:"en-US"})).biography; }catch(e){} }
  if (t !== routeToken) return;
  document.title = p.name + " — NOVAPELIS";
  setSeo(`${p.name} — NOVAPELIS`, p.biography || `Biografía y películas de ${p.name}.`, `/persona/${encodeURIComponent(id)}`);
  const seen = new Set();
  const credits = [...(p.combined_credits?.cast || []), ...(p.combined_credits?.crew || [])]
    .filter(c => c.poster_path && (!kidsModeEnabled || isChildCatalogItem(c, c.media_type)) && !seen.has(c.media_type + c.id) && seen.add(c.media_type + c.id))
    .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0)).slice(0, 60);
  const age = p.birthday ? Math.floor(((p.deathday ? new Date(p.deathday) : new Date()) - new Date(p.birthday)) / 31557600000) : null;
  app.innerHTML = `<div class="page"><div class="phead">
    <div class="dposter">${p.profile_path ? `<img src="${img(p.profile_path, "h632")}" alt="">` : `<div class="noimg" style="aspect-ratio:2/3">👤</div>`}</div>
    <div style="flex:1;min-width:260px">
      <h1 style="font-size:38px;font-weight:900;margin-bottom:8px">${esc(p.name)}</h1>
      <div class="facts">
        <span>${esc(p.known_for_department || "")}</span>
        ${p.birthday ? `<span>Nacimiento: ${fmtDate(p.birthday)}${!p.deathday && age ? ` (${age} años)` : ""}</span>` : ""}
        ${p.deathday ? `<span>Fallecimiento: ${fmtDate(p.deathday)}${age ? ` (${age} años)` : ""}</span>` : ""}
        ${p.place_of_birth ? `<span>${esc(p.place_of_birth)}</span>` : ""}
      </div>
      <div class="bio clamp" id="bio">${esc(p.biography || "Sin biografía disponible.")}</div>
      ${(p.biography || "").length > 600 ? `<button class="linkbtn" id="bioMore">Leer más</button>` : ""}
    </div></div>
    <section class="block"><h2>Conocido/a por</h2><div class="grid">${credits.map(c => card(c)).join("") || '<p class="muted">Sin créditos.</p>'}</div></section></div>`;
  const more = $("#bioMore");
  if (more) more.onclick = () => { $("#bio").classList.remove("clamp"); more.remove(); };
}

const favs = () => store.get("mi_lista", []);
const isFav = (type, id) => favs().some(f => f.type === type && f.id == id);
const CONTINUE_KEY = "cinenova_continue";
const continueItems = () => store.get(CONTINUE_KEY, []).filter(x => x && x.id && x.type);
function recordContinue(item){
  if (!item?.id || !item?.type) return;
  const list = continueItems().filter(x => !(x.type === item.type && String(x.id) === String(item.id)));
  list.unshift({...item, updated:Date.now()});
  store.set(CONTINUE_KEY, list.slice(0, 20));
}
const watchedKey = id => `cinenova_watched_${String(id).replace(/\D+/g, "")}`;
const watchedList = id => store.get(watchedKey(id), []);
const isWatched = (id, season, episode) => watchedList(id).includes(`${Number(season)}x${Number(episode)}`);
function markWatched(id, season, episode){
  const list = watchedList(id), key = `${Number(season)}x${Number(episode)}`;
  if (!list.includes(key)){ list.push(key); store.set(watchedKey(id), list.slice(-2000)); }
}
function toggleFav(type, id){
  const l = favs(), i = l.findIndex(f => f.type === type && f.id == id);
  if (i >= 0){ l.splice(i, 1); toast("Quitado de Mi lista"); }
  else { const it = ITEMS.get(type + ":" + id); if (!it) return false; l.unshift(it); toast("Agregado a Mi lista"); }
  store.set("mi_lista", l);
  return i < 0;
}
function myList(){
  document.title = "Mi lista — NOVAPELIS";
  setSeo("Mi lista — NOVAPELIS", "Tu colección personal de películas y series guardadas.", "/mi-lista", null, "noindex, follow");
  const l = kidsModeEnabled ? favs().filter(x => isChildCatalogItem(x, x.type)) : favs();
  app.innerHTML = `<div class="page"><h1>Mi lista</h1>${l.length ? `<div class="grid">${l.map(x => card(x, x.type)).join("")}</div>` : `<p class="muted">Todavía no agregaste nada. Usá el botón “+ Mi lista” en cualquier película o serie.</p>`}</div>`;
}
function notFound(){ app.innerHTML = `<div class="page"><h1>No encontrado</h1><p class="muted">Esta página no existe. <a href="#/" style="color:var(--accent)">Volver al inicio</a></p></div>`; }

const LEGAL_PAGES = {
  terminos:["Términos de uso", "NOVAPELIS facilita la consulta de fichas y metadatos de obras audiovisuales. El uso del sitio debe respetar la legislación aplicable y los derechos de terceros. Los enlaces a servicios externos se ofrecen tal como están y cada proveedor establece sus propias condiciones."],
  privacidad:["Privacidad", "NOVAPELIS utiliza almacenamiento local del navegador para preferencias como la lista personal. Las solicitudes de metadatos se realizan a TMDB y los enlaces externos pueden aplicar sus propias políticas. No ingreses información sensible en el sitio."],
  dmca:["DMCA / Aviso legal", "NOVAPELIS funciona como indexador de metadatos y enlaces externos; no aloja archivos audiovisuales. Los derechos sobre obras y marcas pertenecen a sus titulares. Si representas a un titular y deseas informar sobre una referencia, incluye la obra, URL afectada, acreditación de titularidad y un medio de contacto verificable."],
  contacto:["Contacto", "Para consultas sobre fichas o avisos de derechos, incluye la URL afectada, una descripción clara de tu solicitud y un medio de contacto verificable. Esta versión no publica una dirección de correo ni almacena mensajes; evita incluir información sensible en el sitio."]
};
function legalPage(key){
  const [title, copy] = LEGAL_PAGES[key];
  setSeo(`${title} — NOVAPELIS`, copy, `/${key}`);
  app.innerHTML = `<article class="page legal-page"><h1>${esc(title)}</h1><p>${esc(copy)}</p><p>Este sitio no almacena ningún archivo en su servidor. Todo el contenido es proporcionado por terceros no afiliados.</p><a class="btn ghost" href="#/">Volver al inicio</a></article>`;
}

/* ===== ROUTER ===== */
function parseHash(){ const h = location.hash.slice(1) || "/"; const [p, qs] = h.split("?"); return {parts:p.split("/").filter(Boolean), q:new URLSearchParams(qs || "")}; }
function hashFromPath(){
  if (location.hash) return;
  const p = location.pathname.replace(/^\/+|\/+$/g, "");
  if (!p) return;
  const parts = p.split("/");
  if (["pelicula","serie"].includes(parts[0]) && parts[1]) history.replaceState(null, "", `/#/${parts.join("/")}`);
  else if (["peliculas","series","explorar","tendencias","buscar","anime","doramas","mi-lista","terminos","privacidad","dmca","contacto"].includes(parts[0]) || parts[0] === "lista") history.replaceState(null, "", `/#/${p}`);
}
let currentRouteHash = null;
const routeTrail = [];
let skipRouteTrailPush = false;
function router(){
  if (location.hash === "#donde") return;
  const nextRouteHash = location.hash || "#/";
  if (currentRouteHash !== nextRouteHash){
    if (currentRouteHash && !skipRouteTrailPush){ routeTrail.push(currentRouteHash); if (routeTrail.length > 40) routeTrail.shift(); }
    skipRouteTrailPush = false;
    currentRouteHash = nextRouteHash;
  }
  cleanup.splice(0).forEach(f => { try{ f(); }catch(e){} });
  routeToken++;
  const {parts, q} = parseHash();
  document.documentElement.style.scrollBehavior = "auto";
  window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
  requestAnimationFrame(() => { window.scrollTo(0, 0); document.documentElement.style.removeProperty("scroll-behavior"); });
  const activeRoute = parts[0] === "lista"
    ? ((parts[1] || "").startsWith("infantiles") ? "infantiles" : (parts[1] || "lista"))
    : parts[0] === "explorar" ? (["serie","tv"].includes(q.get("tipo")) ? "series" : "peliculas")
    : parts[0] === "pelicula" ? "peliculas"
    : parts[0] === "serie" ? "series"
    : parts[0] === "inicio" ? ""
    : (parts[0] || "");
  document.body.classList.toggle("home-route", !activeRoute);
  $$(`[data-r]`).forEach(a => a.classList.toggle("active", a.dataset.r === activeRoute));
  const [a, b] = parts;
  if (isTvMode && a === "mi-lista"){ location.hash = "#/"; return; }
  const tvCinematicRoute = isTvMode && (!a || a === "inicio");
  document.body.classList.toggle("tv-cinematic", tvCinematicRoute);
  document.body.classList.toggle("tv-home-route", tvCinematicRoute);
  if (!tvCinematicRoute) tvClearCinematic();
  if (isTvMode && tvCinematicRoute) setTimeout(() => {
    if (!document.activeElement || document.activeElement === document.body) focusFirstTvContent();
  }, 80);
  if (!a || a === "inicio") return home();
  if (a === "peliculas") return catalogPage("movie", q);
  if (a === "series") return catalogPage("tv", q);
  if (a === "explorar") return catalogPage(null, q);
  if (a === "tendencias") return trending(q);
  if (a === "anime") return listPage("anime");
  if (a === "doramas") return listPage("doramas");
  if (a === "lista") return listPage(b);
  if (a === "buscar") return search(q);
  if (a === "descargas") return canUseOfflineDownloads() ? downloadsView() : notFound();
  if (a === "mi-lista") return myList();
  if (LEGAL_PAGES[a]) return legalPage(a);
  if (["movie","tv","pelicula","serie"].includes(a) && b){
    const type = a === "movie" || a === "pelicula" ? "movie" : "tv";
    const numericId = String(parseInt(b, 10) || "").match(/^\d+/)?.[0] || "";
    if (!numericId) return notFound();
    if (a === "movie" || a === "tv"){
      const canonical = `#/${publicType(type)}/${b}`;
      if (location.hash !== canonical) history.replaceState(null, "", canonical);
    }
    const seasonMatch = (parts[2] || "").match(/^temporada-(\d+)$/);
    const episodeMatch = (parts[3] || "").match(/^episodio-(\d+)$/);
    if (type === "tv" && seasonMatch && episodeMatch) return episodeView(numericId, Number(seasonMatch[1]), Number(episodeMatch[1]), b);
    if (type === "tv" && seasonMatch) return detail("tv", numericId, { season:Number(seasonMatch[1]), focusSeason:true });
    return detail(type, numericId, { season:Number(q.get("temporada")) || 0, episode:Number(q.get("episodio")) || 0, play:q.get("play") === "1" });
  }
  if (a === "person" && b) return person(b);
  notFound();
}

/* ===== MODAL / TOAST ===== */
let modalLocked = false;
let lastModalTrigger = null;
let lastBackTime = 0;
function openModal(html, cls = "", locked = false){
  lastModalTrigger = document.activeElement;
  modalLocked = locked;
  $("#mbox").className = "mbox " + cls;
  $("#mclose").style.display = locked ? "none" : "";
  $("#mbody").innerHTML = html;
  $("#modal").classList.remove("hidden");
  if (!locked) requestAnimationFrame(() => $("#mclose")?.focus({preventScroll:true}));
}
async function codeDigest(value){
  const data = new TextEncoder().encode(`CINENOVA:${value}`);
  if (window.crypto?.subtle){ const hash = await crypto.subtle.digest("SHA-256",data); return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,"0")).join(""); }
  return btoa(String.fromCharCode(...data));
}
let pinPress = null;
function setKidsMode(enabled){
  kidsModeEnabled = enabled;
  store.set(KIDS_MODE_KEY, enabled);
  document.body.classList.toggle("kids-mode", enabled);
  const badge = $("#kidsBadge"); if (badge) badge.hidden = !enabled;
  cache.clear();
  closeModal();
  if (enabled && location.hash !== "#/") location.hash = "#/"; else router();
}
function renderSettings(status = ""){
  pinPress = null;
  const hasPin = Boolean(store.get(KIDS_PIN_KEY, ""));
  openModal(`<section class="settings-modal">
    <h2>Configuración</h2><p class="muted">Preferencias guardadas en este dispositivo.</p>
    <div class="settings-card"><h3>Modo Infantil</h3>
      <p class="muted">Muestra solo contenido familiar (sin películas de adultos ni animación para adultos). El PIN de 4 dígitos protege la salida del modo infantil y podés cambiarlo cuando quieras.</p>
      <button id="kidsToggleBtn" class="btn primary" type="button">${kidsModeEnabled ? "Desactivar modo infantil" : hasPin ? "Activar modo infantil" : "Crear PIN y activar"}</button>
      <div class="pin-manage">
        <span class="muted" role="status">${kidsModeEnabled ? "Modo infantil activado" : "Modo infantil desactivado"} · ${hasPin ? "PIN configurado" : "Sin PIN"}</span>
        <div class="pin-manage-actions">
          <button id="pinManageBtn" class="btn ghost btn-sm" type="button">${hasPin ? "Cambiar PIN" : "Crear PIN"}</button>
          ${hasPin ? `<button id="pinRemoveBtn" class="btn ghost btn-sm pin-remove" type="button">Quitar PIN</button>` : ""}
        </div>
      </div>
      ${status ? `<p class="muted" role="status">${esc(status)}</p>` : ""}
    </div>
    <div class="settings-card"><h3>Acceso Premium / VIP</h3>
      <p class="muted">Código Premium: quita la publicidad. Código VIP: quita la publicidad y habilita las descargas. El acceso queda guardado en este dispositivo.</p>
      <p class="muted" role="status">${entitlementTier() === "vip" ? "VIP activo: descargas y reproducción sin publicidad." : entitlementTier() === "premium" ? "Premium activo: reproducción sin publicidad." : "Sin acceso premium: las descargas no están disponibles."}</p>
      <div class="entitlement-row">
        <input id="entitlementCode" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Código de acceso" aria-label="Código de acceso Premium o VIP">
        <button id="entitlementActivate" class="btn primary" type="button">Activar código</button>
      </div>
      <p id="entitlementStatus" class="muted" role="status"></p>
      ${entitlementTier() !== "free" ? `<button id="entitlementRemove" class="btn ghost btn-sm" type="button">Quitar acceso</button>` : ""}
    </div>
  </section>`,"settings-modal-shell");
  $("#kidsToggleBtn")?.addEventListener("click", () => {
    if (!kidsModeEnabled){ if (!hasPin) renderPinScreen("create", { activate: true }); else setKidsMode(true); }
    else renderPinScreen("disable");
  });
  $("#pinManageBtn")?.addEventListener("click", () => renderPinScreen(hasPin ? "change" : "create", { activate: false }));
  $("#pinRemoveBtn")?.addEventListener("click", () => renderPinScreen("remove"));
  $("#entitlementActivate")?.addEventListener("click", async () => {
    const input = $("#entitlementCode"), button = $("#entitlementActivate"), statusEl = $("#entitlementStatus");
    if (!input || !button) return;
    button.disabled = true;
    if (statusEl) statusEl.textContent = "Validando código…";
    const result = await activateEntitlementCode(input.value);
    if (result.ok){
      toast(result.tier === "vip" ? "Acceso VIP activado." : "Acceso Premium activado.");
      closeModal();
      router();
      return;
    }
    button.disabled = false;
    if (statusEl) statusEl.textContent = result.error || "No se pudo activar el código.";
  });
  $("#entitlementCode")?.addEventListener("keydown", event => {
    if (event.key === "Enter"){ event.preventDefault(); $("#entitlementActivate")?.click(); }
  });
  $("#entitlementRemove")?.addEventListener("click", () => {
    entitlement = null;
    store.remove(ENTITLEMENT_KEY);
    updateDeviceMode();
    closeModal();
    if ((parseHash().parts[0] || "") === "descargas") location.hash = "#/"; else router();
    toast("Acceso premium quitado.");
  });
}
function openSettings(){ renderSettings(); }
function renderPinScreen(mode, opts = {}){
  const isCreate = mode === "create", isChange = mode === "change", isRemove = mode === "remove";
  const activate = isCreate && opts.activate !== false;
  let stage = isCreate ? "new" : "verify";
  let value = "", firstPin = "", busy = false;
  const heading = () => stage === "verify"
    ? (isRemove ? "Quitar PIN" : isChange ? "PIN actual" : "Ingresá tu PIN")
    : stage === "confirm" ? "Confirmá tu PIN" : "Creá tu PIN";
  const subtitle = () => stage === "verify"
    ? (isChange ? "Ingresá el PIN actual para cambiarlo." : isRemove ? "Ingresá el PIN actual para quitarlo." : "Ingresá el código de adulto para desactivar el modo infantil.")
    : stage === "confirm" ? "Repetí los 4 dígitos para confirmar el código."
    : activate ? "Elegí un código de 4 dígitos para activar el modo infantil." : "Elegí un código de 4 dígitos para proteger el modo infantil.";
  openModal(`<section class="settings-modal pin-modal" role="dialog" aria-modal="true" aria-labelledby="pinTitle">
    <div class="pin-head"><div class="pin-lock" aria-hidden="true">🔒</div><div><h2 id="pinTitle">${heading()}</h2><p id="pinSubtitle" class="muted">${subtitle()}</p></div></div>
    <div id="pinDisplay" class="pin-slots" aria-label="PIN ingresado" aria-live="polite"></div>
    <div id="pinPad" class="pin-pad" role="group" aria-label="Teclado numérico">${[1,2,3,4,5,6,7,8,9].map(n => `<button type="button" data-pin="${n}" aria-label="${n}">${n}</button>`).join("")}<span class="pin-spacer" aria-hidden="true"></span><button type="button" data-pin="0" aria-label="0">0</button><button type="button" data-pin="del" class="pin-key-del" aria-label="Borrar último dígito">⌫</button></div>
    <p id="pinStatus" class="pin-status" role="status" aria-live="polite"></p>
    <button id="pinCancel" class="btn ghost pin-cancel" type="button">Cancelar</button>
  </section>`,"settings-modal-shell pin-modal-shell");
  const display = $("#pinDisplay"), status = $("#pinStatus");
  const paint = () => {
    display.innerHTML = Array.from({length:4}, (_, i) => `<span class="pin-slot ${i < value.length ? "filled" : ""}"></span>`).join("");
    display.setAttribute("aria-label", `PIN ingresado: ${value.length} de 4 dígitos`);
  };
  const setStatus = (text, error = false) => { status.textContent = text; status.classList.toggle("error", error); };
  const refreshCopy = () => { const t = $("#pinTitle"), s = $("#pinSubtitle"); if (t) t.textContent = heading(); if (s) s.textContent = subtitle(); };
  const press = async digit => {
    if (busy) return;
    if (digit === "del"){ value = value.slice(0, -1); paint(); return; }
    if (!/^\d$/.test(digit) || value.length >= 4) return;
    if (status.textContent) setStatus("");
    value += digit; paint();
    if (value.length < 4) return;
    if (stage === "verify"){
      busy = true; setStatus("Verificando…");
      const ok = (await codeDigest(value)) === store.get(KIDS_PIN_KEY, "");
      if (!ok){ value = ""; paint(); setStatus("PIN incorrecto. Intentá de nuevo.", true); busy = false; return; }
      if (isRemove){
        store.remove(KIDS_PIN_KEY);
        if (kidsModeEnabled){ toast("PIN eliminado. Modo infantil desactivado."); setKidsMode(false); }
        else { toast("PIN eliminado."); renderSettings("PIN eliminado."); }
        return;
      }
      if (mode === "disable"){ setKidsMode(false); toast("Modo infantil desactivado."); return; }
      // change: pasar a elegir el PIN nuevo
      busy = false; stage = "new"; value = ""; firstPin = ""; paint(); refreshCopy(); setStatus("");
      return;
    }
    if (stage === "new"){ firstPin = value; stage = "confirm"; value = ""; paint(); refreshCopy(); setStatus(""); return; }
    // stage === "confirm"
    if (value !== firstPin){
      stage = "new"; firstPin = ""; value = ""; paint(); refreshCopy();
      setStatus("Los PIN no coinciden. Intentá de nuevo.", true); return;
    }
    busy = true; setStatus("Guardando PIN…");
    store.set(KIDS_PIN_KEY, await codeDigest(value));
    if (isChange){ toast("PIN actualizado."); renderSettings("PIN actualizado."); return; }
    if (activate){ toast("PIN guardado. Modo infantil activado."); setKidsMode(true); }
    else { toast("PIN guardado."); renderSettings("PIN guardado."); }
  };
  pinPress = press;
  $$("#pinPad button").forEach(button => button.addEventListener("click", () => press(button.dataset.pin)));
  $("#pinCancel").addEventListener("click", () => renderSettings());
  paint();
  requestAnimationFrame(() => $("#pinPad button")?.focus({preventScroll:true}));
}
document.addEventListener("keydown", e => {
  if (!pinPress || $("#modal").classList.contains("hidden")) return;
  if (/^[0-9]$/.test(e.key) || e.key === "Backspace"){
    e.preventDefault(); e.stopImmediatePropagation();
    pinPress(/^\d$/.test(e.key) ? e.key : "del");
  }
}, true);
function closeModal(){ if (modalLocked) return; pinPress = null; $("#modal").classList.add("hidden"); $("#mbody").innerHTML = ""; if (lastModalTrigger?.isConnected) lastModalTrigger.focus({preventScroll:true}); }
function exitPlayerFullscreen(){
  window.cinenovaExitPlayerFullscreen?.();
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
}
function handlePlayerBack(){
  const now = Date.now();
  if (now - lastPlayerBackTime > 1400){
    lastPlayerBackTime = now;
    showPlayerHud();
    toast("Presiona Atrás otra vez para salir");
    return true;
  }
  lastPlayerBackTime = 0;
  exitPlayerFullscreen();
  return true;
}
function handleAppBack(){
  if (typeof window.__cinenovaCancelLiveLoading === "function"){ window.__cinenovaCancelLiveLoading(); return true; }
  const now = Date.now();
  if (!$("#modal").classList.contains("hidden")){ closeModal(); return true; }
  if (document.fullscreenElement || $(".player-frame.player-fullscreen")) return handlePlayerBack();
  if (now - lastBackTime < 350) return true;
  lastBackTime = now;
  if (routeTrail.length){ skipRouteTrailPush = true; location.hash = routeTrail.pop(); return true; }
  if (location.hash && location.hash !== "#/" && location.hash !== "#"){ skipRouteTrailPush = true; routeTrail.length = 0; location.hash = "#/"; return true; }
  return false;
}
window.onAndroidBackPressed = handleAppBack;
document.addEventListener("fullscreenchange", () => {
  const frame = $(".player-frame.player-fullscreen iframe");
  if (isTvMode && document.fullscreenElement && frame?.contains(document.fullscreenElement)){
    suppressPlayerNativeFullscreenExit = true;
    if (document.exitFullscreen) document.exitFullscreen().catch(() => { suppressPlayerNativeFullscreenExit = false; });
    else suppressPlayerNativeFullscreenExit = false;
    return;
  }
  if (!document.fullscreenElement){
    if (suppressPlayerNativeFullscreenExit){ suppressPlayerNativeFullscreenExit = false; return; }
    window.cinenovaExitPlayerFullscreen?.();
  }
});
$("#mclose").onclick = closeModal;
$("#modal").onclick = e => { if (e.target.id === "modal") closeModal(); };
const tvSidebarNode = $("#tvSidebar");
if (tvSidebarNode){
  tvSidebarNode.addEventListener("focusin", () => document.body.classList.add("tv-sidebar-open"));
  tvSidebarNode.addEventListener("focusout", e => {
    if (!tvSidebarNode.contains(e.relatedTarget)) document.body.classList.remove("tv-sidebar-open");
  });
}
function focusTvSidebar(){
  const sidebar = $("#tvSidebar");
  if (!sidebar) return false;
  const isVisible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  const active = $("[data-r].active", sidebar);
  const target = active && isVisible(active) ? active : $$('a[href],button:not(:disabled),[tabindex="0"]', sidebar).find(isVisible);
  target?.focus({preventScroll:true});
  return Boolean(target);
}
let tvContentFocusToken = 0;
function focusFirstTvContent(options = {}){
  const token = ++tvContentFocusToken;
  const wantSearch = options.search === true;
  if (!wantSearch) tvSkipHeroAutoFocusUntil = Date.now() + 5000;
  const attempt = n => {
    if (token !== tvContentFocusToken || !isTvMode) return;
    if (wantSearch){
      const input = $("#searchQuery");
      if (input && input.getClientRects().length){
        try { input.readOnly = false; } catch(e){}
        input.focus({preventScroll:true});
        input.scrollIntoView({block:"center",behavior:"smooth"});
        return;
      }
    } else {
      const primary = $("#app [data-act='play-detail'], #app [data-act='episode-view-play']");
      const card = $("#app .scroller a.card, #app .grid a.card");
      const fallback = $("#app .dhero .dinfo .actions .btn, #app .hero [data-hero-action='watch'], #app .catalog-head a");
      const target = primary && primary.getClientRects().length ? primary
        : card && card.getClientRects().length ? card
        : (n >= 36 ? fallback : null);
      if (target && target.getClientRects().length){
        target.focus({preventScroll:true});
        target.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"});
        return;
      }
    }
    if (n < 40) setTimeout(() => attempt(n + 1), 90);
  };
  requestAnimationFrame(() => attempt(0));
}
// Control remoto del reproductor: captura todas las teclas antes que el catálogo TV.
window.addEventListener("keydown", e => {
  if (forwardPlayerRemoteKey(e.key, e)) return;
}, true);
const suppressFullscreenSpace = e => {
  const player = $(".player-frame.player-fullscreen");
  if (!player || !(e.key === " " || e.code === "Space")) return;
  if (document.activeElement?.closest?.(".player-server-ui,.player-hud")) return;
  if (e.type === "keydown") showPlayerHud();
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.type === "keydown") $("iframe", player)?.contentWindow?.postMessage({type:"cinenova-player-key",key:" "}, "*");
};
window.addEventListener("keydown", suppressFullscreenSpace, true);
window.addEventListener("keyup", suppressFullscreenSpace, true);
// Control D-Pad del HUD en fase de captura: mismo punto único que usa Android TV.
window.addEventListener("keydown", e => {
  if (handlePlayerHudKeyCore(e.key, e)) return;
}, true);
window.addEventListener("keydown", e => {
  if (handlePlayerHudKeyCore(e.key, e)) return;
  const fullscreenPlayer = $(".player-frame.player-fullscreen");
  if (fullscreenPlayer && ["Escape","Backspace"].includes(e.key)){
    e.preventDefault(); e.stopImmediatePropagation(); exitPlayerFullscreen(); return;
  }
  if (fullscreenPlayer?.dataset.gatewayPlayer === "1"){
    const gatewayKey = ["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Enter"," ","Space","MediaPlayPause"].includes(e.key) ? e.key : undefined;
    if (gatewayKey){
      e.preventDefault(); e.stopImmediatePropagation();
      showPlayerHud(gatewayKey);
      $("iframe", fullscreenPlayer)?.contentWindow?.postMessage({type:"cinenova-player-key", key:gatewayKey}, "*");
      return;
    }
  }
  if (!["Escape","Backspace","BrowserBack"].includes(e.key)) lastPlayerBackTime = 0;
  if ($(".player-frame.player-fullscreen")) {
    const keyForEmbed = ["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Enter"," ","Space","MediaPlayPause"].includes(e.key) ? e.key : undefined;
    showPlayerHud(keyForEmbed);
  }
  if (["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key) && isNativeApp()) activateNativeTvMode();
  const editing = e.target.matches("input,textarea,select,[contenteditable='true']");
  if (["Escape","Backspace"].includes(e.key) && !editing){ if (handleAppBack()){ e.preventDefault(); e.stopImmediatePropagation(); } }
  const modal = $("#modal");
  if (!modal.classList.contains("hidden") && e.key.startsWith("Arrow")){
    e.preventDefault(); e.stopPropagation();
    const items = $$("#modal button:not(:disabled),#modal a[href],#modal [tabindex='0'],#modal input:not(:disabled),#modal select:not(:disabled)")
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
    const current = document.activeElement, rect = current.getBoundingClientRect();
    const [dx,dy] = ({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]})[e.key];
    const cx = rect.left + rect.width/2, cy = rect.top + rect.height/2;
    const candidate = items.filter(el => el !== current).map(el => {
      const r = el.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
      const primary = dx ? (x-cx)*dx : (y-cy)*dy, cross = dx ? Math.abs(y-cy) : Math.abs(x-cx);
      return {el,score:primary+cross*1.5};
    }).filter(v => v.score > 4).sort((a,b)=>a.score-b.score)[0];
    (candidate?.el || items[0] || $("#mclose"))?.focus({preventScroll:true}); return;
  }
  if (isTvMode && e.target.matches("#searchQuery") && (e.key === "Enter" || e.key === "OK") && e.target.readOnly){
    e.preventDefault();
    if(e.target.value.trim()){ e.target.form?.requestSubmit(); return; }
    e.target.readOnly = false; e.target.blur(); e.target.focus(); e.target.select(); return;
  }
  if (isTvMode && e.target.matches("#searchQuery") && e.target.readOnly && e.key === "ArrowLeft"){
    e.preventDefault(); $("#tvSidebar [data-r='buscar']")?.focus({preventScroll:true}); return;
  }
  if (isTvMode && e.target.matches("#searchQuery") && e.target.readOnly && e.key === "ArrowRight"){
    e.preventDefault(); ($("[data-search-clear]") || $("#searchForm button[type='submit']"))?.focus({preventScroll:true}); return;
  }
  if (isTvMode && e.target.matches("[data-search-clear],#searchForm button[type='submit']") && e.key === "ArrowUp"){
    e.preventDefault(); $("#searchQuery")?.focus({preventScroll:true}); return;
  }
  if (isTvMode && e.target.matches("#searchQuery") && e.key === "ArrowDown"){
    const first = $("#grid .card"); if (first){ e.preventDefault(); first.focus({preventScroll:true}); first.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"}); return; }
  }
  if (isTvMode && e.target.matches("#playSeason")){
    if (e.key === "ArrowLeft" || e.key === "ArrowRight"){
      e.preventDefault();
      e.target.selectedIndex = Math.max(0, Math.min(e.target.options.length - 1, e.target.selectedIndex + (e.key === "ArrowLeft" ? -1 : 1)));
      e.target.dispatchEvent(new Event("change", {bubbles:true}));
      return;
    }
    if (e.key === "ArrowUp"){ e.preventDefault(); ($("[data-act='play-detail']") || $(".dinfo .actions button:not(:disabled)"))?.focus({preventScroll:true}); return; }
    if (e.key === "ArrowDown"){
      e.preventDefault();
      const episode = $(".episode-list .episode-card, .episode-grid .episode-card"), tab = $(".detail-tabs .detail-tab");
      const target = episode?.querySelector(".episode-link, button:not(:disabled), [tabindex='0']") || episode || tab;
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"});
      return;
    }
  }
  if (e.key === "Enter" && e.target.matches('[role="button"][tabindex="0"]') && !e.target.matches("button,a")){ e.preventDefault(); e.target.click(); return; }
  const playerOverlay = $(".player-frame.player-fullscreen");
  if (playerOverlay && handlePlayerHudKey(e.key, playerOverlay, e)) return;
  if (playerOverlay && handleFullscreenPlayerKey(e.key, playerOverlay, e)) return;
  if ((isTvMode || isNativeApp()) && !editing && (e.key === "Enter" || e.key === "OK")){
    const focusedEpisode = document.activeElement?.closest?.(".episode-card");
    if (focusedEpisode && document.activeElement?.closest?.(".episode-link") && playEpisodeCardDirect(focusedEpisode, e)) return;
    if (isTvMode && document.activeElement?.matches?.("[data-act='trailer']")){
      e.preventDefault(); e.stopImmediatePropagation(); document.activeElement.click(); return;
    }
    // ▶ Reproducir / ▶ Reproducir episodio: Enter/OK dispara la reproducción al
    // primer pulso, con click explícito (nunca depende de la acción por defecto
    // del WebView ni de contenedores padres como el + Mi lista oculto).
    if (isTvMode && document.activeElement?.matches?.("[data-act='play-detail'],[data-act='episode-view-play']")){
      e.preventDefault(); e.stopImmediatePropagation(); document.activeElement.click(); return;
    }
    const focusedCard = document.activeElement?.closest?.("#app .card");
    if (isTvMode && focusedCard && !focusedCard.classList.contains("tv-see-more") && tvCardMediaType(focusedCard) === "movie"){
      e.preventDefault(); e.stopImmediatePropagation();
      tvPlayMovieCard(focusedCard);
      return;
    }
  }
  const sideMenuActive = document.activeElement?.closest?.("#tvSidebar");
  if (isTvMode && !editing && (e.key === "Enter" || e.key === "OK") && sideMenuActive){
    const item = document.activeElement;
    if (item?.matches?.("a[data-r]")){
      const wantSearch = item.dataset.r === "buscar";
      setTimeout(() => focusFirstTvContent({ search: wantSearch }), 30);
      return;
    }
  }
  if (isTvMode && !editing && tvHomeKey(e)) return;
  if (!isTvMode || editing || !e.key.startsWith("Arrow")) return;
  const current = document.activeElement;
  const playerOverlayFallback = $(".player-frame.player-fullscreen");
  if (playerOverlayFallback) { if (e.key.startsWith("Arrow")) showPlayerHud(); return; }
  const sideMenu = current.closest("#tvSidebar");
  if (sideMenu){
    if (e.key === "ArrowUp" || e.key === "ArrowDown"){
      const menuItems = $$("a[href],button:not(:disabled)", sideMenu).filter(el => el.getClientRects().length && getComputedStyle(el).display !== "none");
      const at = menuItems.indexOf(current), next = menuItems[at + (e.key === "ArrowUp" ? -1 : 1)];
      if (next){ e.preventDefault(); next.focus({preventScroll:true}); next.scrollIntoView({block:"nearest"}); }
      return;
    }
    if (e.key === "ArrowRight"){
      e.preventDefault();
      focusFirstTvContent({ search: current.dataset.r === "buscar" });
      return;
    }
    return;
  }
  if (isTvMode && !editing && e.key === "ArrowLeft" && !e.target.closest("#modal,.player-frame.player-fullscreen")){
    const currentRect = current.getBoundingClientRect();
    const currentCenterX = currentRect.left + currentRect.width / 2;
    const appControls = $$('#app a[href],#app button:not(:disabled):not(.arr),#app select:not(:disabled),#app input:not(:disabled),#app [tabindex="0"]')
      .filter(el => el !== current && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none" && !el.closest("[hidden]"));
    const hasLeftNeighbor = appControls.some(el => {
      const rect = el.getBoundingClientRect(), centerX = rect.left + rect.width / 2;
      const verticalOverlap = Math.min(currentRect.bottom, rect.bottom) - Math.max(currentRect.top, rect.top);
      const sameRow = verticalOverlap > Math.min(currentRect.height, rect.height) * .35
        || Math.abs(rect.top + rect.height / 2 - (currentRect.top + currentRect.height / 2)) <= Math.max(24, Math.min(currentRect.height, rect.height) * .65);
      return centerX < currentCenterX - 4 && sameRow;
    });
    if (!hasLeftNeighbor){ e.preventDefault(); focusTvSidebar(); return; }
  }
  const tabs = $(".detail-tabs");
  if (tabs && current.closest(".detail-tabs")){
    const items = $$(".detail-tab", tabs), index = items.indexOf(current);
    if (e.key === "ArrowLeft" || e.key === "ArrowRight"){
      e.preventDefault(); const next = items[index + (e.key === "ArrowLeft" ? -1 : 1)];
      if (next){ next.focus({preventScroll:true}); activateDetailTab(next.dataset.detailTab); next.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"}); }
      else if (e.key === "ArrowLeft") focusTvSidebar();
      return;
    }
    if (e.key === "ArrowDown"){
      const activePanel = $(".detail-panel:not([hidden])");
      const first = activePanel && $$('a[href],button:not(.arr):not(:disabled),select:not(:disabled),[tabindex="0"]', activePanel)
        .find(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none" && !el.closest("[hidden]"));
      if (first){ e.preventDefault(); first.focus({preventScroll:true}); first.scrollIntoView({block:"nearest",inline:"nearest"}); }
      return;
    }
  }
  if (current.matches(".detail-tab") && e.key === "ArrowUp"){
    e.preventDefault(); $("[data-act='play-detail']")?.focus({preventScroll:true}); return;
  }
  const actionGroup = current.closest(".dinfo .actions");
  if (actionGroup && (e.key === "ArrowLeft" || e.key === "ArrowRight")){
    // Solo botones visibles: el foco salta directo entre Reproducir y Tráiler
    // sin quedarse atrapado en elementos ocultos (p. ej. + Mi lista fuera del DOM).
    const items = $$('button:not(:disabled)', actionGroup)
      .filter(el => el.getClientRects().length && getComputedStyle(el).display !== "none");
    const index = items.indexOf(current);
    const next = items[index + (e.key === "ArrowLeft" ? -1 : 1)];
    if (index >= 0){ e.preventDefault(); if (next) next.focus({preventScroll:true}); else if (e.key === "ArrowLeft") $("#tvSidebar [data-r].active")?.focus({preventScroll:true}); return; }
  }
  if (current.closest(".detail-panel") && e.key === "ArrowLeft"){
    const rect = current.getBoundingClientRect();
    if (rect.left <= 20){ e.preventDefault(); $("#tvSidebar [data-r].active")?.focus({preventScroll:true}); return; }
  }
  const heroControl = current.closest(".hero-carousel-controls") && current.closest(".hero-arrow, .hero-thumb");
  if (heroControl){
    if (e.key === "ArrowLeft" || e.key === "ArrowRight"){
      const controls = $$(".hero-carousel-controls .hero-arrow, .hero-carousel-controls .hero-thumb").filter(el => el.getClientRects().length);
      const index = controls.indexOf(current), next = controls[index + (e.key === "ArrowLeft" ? -1 : 1)];
      if (index >= 0){ e.preventDefault(); if (next){ next.focus({preventScroll:true}); next.scrollIntoView({block:"nearest",inline:"center",behavior:"smooth"}); } else if (e.key === "ArrowLeft" && index === 0) $("#tvSidebar [data-r].active")?.focus({preventScroll:true}); return; }
    }
    if (e.key === "ArrowUp"){ const watch = $(".hero [data-hero-action='watch']"); if (watch){ e.preventDefault(); watch.focus({preventScroll:true}); } return; }
    if (e.key === "ArrowDown"){ const card = $(".row .scroller .card"); if (card){ e.preventDefault(); card.focus({preventScroll:true}); card.scrollIntoView({block:"nearest",inline:"nearest"}); } return; }
  }
  const heroActions = current.closest(".hero .actions");
  if (heroActions && (e.key === "ArrowLeft" || e.key === "ArrowRight")){
    const actions = $$("[data-hero-action]", heroActions), index = actions.indexOf(current);
    const next = actions[index + (e.key === "ArrowLeft" ? -1 : 1)];
    if (index >= 0){ e.preventDefault(); if (next) next.focus({preventScroll:true}); return; }
  }
  if (heroActions && e.key === "ArrowDown"){
    const thumb = $(".hero-thumb");
    if (thumb){ e.preventDefault(); thumb.focus({preventScroll:true}); thumb.scrollIntoView({block:"nearest",inline:"center"}); return; }
  }
  if (heroActions && e.key === "ArrowUp"){
    e.preventDefault(); window.scrollTo({top:0,behavior:"smooth"}); return;
  }
  const episodeCard = current.closest(".episode-card");
  const episodeRail = current.closest(".episode-list, .episode-grid");
  if (episodeCard && episodeRail){
    const cards = $$(".episode-card", episodeRail).filter(el => !el.hidden && el.getClientRects().length);
    const index = cards.indexOf(episodeCard), columns = Math.max(1, getComputedStyle(episodeRail).gridTemplateColumns.split(" ").filter(Boolean).length);
    const delta = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" ? -columns : e.key === "ArrowDown" ? columns : 0;
    const focusCard = card => {
      const target = card?.querySelector(".episode-link, button:not(:disabled), [tabindex='0']") || card;
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"});
    };
    if (index >= 0 && delta){
      e.preventDefault();
      if (e.key === "ArrowUp" && index < columns) {
        const season = $("#playSeason");
        const action = $(".dinfo .actions [data-act='play-detail'], .dinfo .actions button:not(:disabled)");
        (season || action)?.focus({preventScroll:true});
        (season || action)?.scrollIntoView({block:"center",behavior:"smooth"});
        return;
      }
      if (e.key === "ArrowDown" && index + columns >= cards.length) { $(".detail-tabs .detail-tab")?.focus({preventScroll:true}); return; }
      if (e.key === "ArrowLeft" && index % columns === 0) { focusTvSidebar(); return; }
      const next = cards[index + delta];
      if (next) focusCard(next);
      return;
    }
  }
  const grid = current.closest(".grid");
  if (current.matches(".card") && grid){
    const cards = $$(".card", grid).filter(el => !el.hidden && el.getClientRects().length);
    const index = cards.indexOf(current);
    if (index >= 0){
      const columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length);
      const delta = e.key === "ArrowUp" ? -columns : e.key === "ArrowDown" ? columns : e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (delta){ e.preventDefault(); const next = cards[index + delta];
        if (next){ next.focus({preventScroll:true}); next.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"}); }
        else if (e.key === "ArrowLeft" && index % columns === 0) $("#tvSidebar [data-r].active")?.focus({preventScroll:true});
        else if (e.key === "ArrowUp" && index < columns){
          const top = $("#searchQuery") || $(".tabs .chip.on") || $(".page h1");
          if (top){ if (top.tagName === "H1") top.setAttribute("tabindex","-1"); top.focus({preventScroll:true}); }
          window.scrollTo({top:0,behavior:"smooth"});
        }
        return;
      }
    }
  }
  if (e.key === "ArrowDown" && current.closest(".dinfo .actions")){
    const season = $("#playSeason");
    const episode = $(".episode-list .episode-card, .episode-grid .episode-card");
    const target = season || episode;
    if (target){
      e.preventDefault();
      const focusTarget = season || episode.querySelector(".episode-link, button:not(:disabled), [tabindex='0']") || episode;
      focusTarget.focus({preventScroll:true});
      focusTarget.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"});
      return;
    }
  }
  if (e.key === "ArrowUp" && current.matches(".detail-panel .scroller .card")){
    const season = $("#playSeason");
    const action = $(".dinfo .actions [data-act='play-detail'], .dinfo .actions .btn.primary, .dinfo .actions button:not(:disabled), .dinfo .actions a.btn");
    const target = season || action;
    if (target){
      e.preventDefault();
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"});
      return;
    }
  }
  const scroller = current.closest(".scroller");
  if (current.matches(".scroller .card") && scroller){
    const cards = $$("a.card", scroller).filter(el => !el.hidden && el.getClientRects().length);
    const at = cards.indexOf(current);
    if (at >= 0){
      if (e.key === "ArrowLeft" || e.key === "ArrowRight"){
        const next = cards[at + (e.key === "ArrowLeft" ? -1 : 1)];
        e.preventDefault();
        if (next){ next.focus({preventScroll:true}); next.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"}); }
        else if (e.key === "ArrowLeft" && at === 0) focusTvSidebar();
        return;
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown"){
        e.preventDefault();
        const row = current.closest("section.row, section.block");
        const rows = $$("#app section.row, #app section.block")
          .filter(sec => sec.querySelector(".scroller a.card") && sec.getClientRects().length);
        const rowIndex = rows.indexOf(row);
        const targetRow = rowIndex >= 0 ? rows[rowIndex + (e.key === "ArrowUp" ? -1 : 1)] : null;
        if (targetRow){
          const currentRect = current.getBoundingClientRect();
          const currentCenter = currentRect.left + currentRect.width / 2;
          const targetCards = $$(".scroller a.card", targetRow).filter(el => !el.hidden && el.getClientRects().length);
          let best = null, bestDist = Infinity;
          targetCards.forEach(el => {
            const rect = el.getBoundingClientRect();
            const dist = Math.abs(rect.left + rect.width / 2 - currentCenter);
            if (dist < bestDist){ bestDist = dist; best = el; }
          });
          if (best){
            best.focus({preventScroll:true});
            best.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"});
          }
        } else if (e.key === "ArrowUp"){
          const firstAction = $(".hero [data-hero-action='watch']");
          if (firstAction){ firstAction.focus({preventScroll:true}); window.scrollTo({top:0,behavior:"smooth"}); }
        }
        return;
      }
    }
  }
  const rowLink = current.closest(".rhead")?.querySelector("a");
  if (e.key === "ArrowDown" && rowLink === current){
    const firstCard = current.closest(".row")?.querySelector(".scroller .card");
    if (firstCard){ e.preventDefault(); firstCard.focus({preventScroll:true}); firstCard.scrollIntoView({block:"nearest",inline:"nearest"}); }
    return;
  }
  if (e.key === "ArrowDown" && current.closest(".hero .actions")){
    const firstCard = $(".row .scroller .card");
    if (firstCard){ e.preventDefault(); firstCard.focus({preventScroll:true}); firstCard.scrollIntoView({block:"nearest",inline:"nearest"}); }
    return;
  }
  const directions = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
  const [dx,dy] = directions[e.key];
  const focusables = $$('#app a[href],#app button:not(:disabled):not(.arr),#app select:not(:disabled),#app input:not(:disabled),#app [tabindex="0"]:not(.arr)')
    .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  if (!focusables.includes(current)){ focusables[0]?.focus(); return; }
  const from = current.getBoundingClientRect(), fx = from.left + from.width/2, fy = from.top + from.height/2;
  const candidates = focusables.filter(el => el !== current).map(el => {
    const r = el.getBoundingClientRect(), x = r.left + r.width/2, y = r.top + r.height/2;
    const px = (x-fx)*dx, py = (y-fy)*dy, primary = dx ? px : py, cross = dx ? Math.abs(y-fy) : Math.abs(x-fx);
    return {el, primary, cross, score:primary + cross*1.6};
  }).filter(v => v.primary > 4).sort((a,b) => a.score-b.score);
  if (candidates.length){
    e.preventDefault(); candidates[0].el.focus({preventScroll:true});
    const atTopHero = candidates[0].el.closest(".hero, .dhero");
    candidates[0].el.scrollIntoView({block:atTopHero && e.key === "ArrowUp" ? "start" : "nearest",inline:"nearest",behavior:"smooth"});
    if (atTopHero && e.key === "ArrowUp") window.scrollTo({top:0,behavior:"smooth"});
    return;
  }
  if (e.key === "ArrowUp"){ e.preventDefault(); window.scrollTo({top:0,behavior:"smooth"}); }
  if (scroller && dx){ e.preventDefault(); scroller.scrollBy({left:dx*scroller.clientWidth*.75,behavior:"smooth"}); }
});
let toastT;
function toast(msg){ const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2200); }

document.addEventListener("click", e => {
  if (e.target.closest("[data-open-settings],#tvSettings")){ e.preventDefault(); openSettings(); return; }
  const episodeCard = e.target.closest(".episode-card");
  if (episodeCard && e.target.closest(".episode-link") && playEpisodeCardDirect(episodeCard, e)) return;
  const arr = e.target.closest(".arr");
  if (arr){ const sc = arr.parentElement.querySelector(".scroller"); sc.scrollBy({left:(arr.classList.contains("r") ? 1 : -1) * sc.clientWidth * .85}); return; }
  const vaultAction = e.target.closest("[data-vault]");
  if (vaultAction){ e.preventDefault(); e.stopPropagation(); handleVaultAction(vaultAction); return; }
  const act = e.target.closest("[data-act]");
  if (act){
    const a = act.dataset.act;
    if (a === "offline-download"){ e.preventDefault(); e.stopPropagation(); startOfflineDownload(offlineMetaFromElement(act)); return; }
    if (a === "open-downloads"){ e.preventDefault(); e.stopPropagation(); location.hash = "#/descargas"; return; }
    if (a === "play-detail"){
      activateDetailTab(act.dataset.tab);
      const season = Number($("#playSeason")?.value || 1), episode = Number($("#playEpisode")?.value || 1);
      startDetailPlayback(act.dataset.id, act.dataset.type, season, episode, {name:act.closest(".episode-card")?.querySelector(".episode-meta strong")?.textContent?.trim()});
    }
    if (a === "episode-view-play"){
      const id = act.dataset.id, season = Number(act.dataset.season) || 1, episode = Number(act.dataset.episode) || 1;
      const meta = { name:act.dataset.name || "", runtime:Number(act.dataset.runtime) || 0 };
      if (isNativeApp() || isTvMode) startDetailPlayback(id, "tv", season, episode, meta);
      else location.hash = `#/serie/${id}-${encodeURIComponent(slugifyTitle(currentDetailContext?.title || ""))}?temporada=${season}&episodio=${episode}&play=1`;
    }
    if (a === "play-current-episode" || a === "play-episode"){
      const season = Number(act.dataset.season || $("#playSeason")?.value || 1);
      const episode = Number(act.dataset.episode || $("#playEpisode")?.value || 1);
      if ($("#playSeason")) $("#playSeason").value = String(season);
      if ($("#playEpisode")) $("#playEpisode").value = String(episode);
      activateDetailTab("ver");
      startDetailPlayback(act.dataset.id, "tv", season, episode, {name:act.querySelector(".episode-meta strong")?.textContent?.trim(),runtime:Number(act.dataset.runtime)||0});
    }
    if (a === "trailer"){ if (act.dataset.key) playVideo(act.dataset.key); else playTrailer(act.dataset.type, act.dataset.id); }
    if (a === "video") playVideo(act.dataset.key);
    if (a === "fav"){ const on = toggleFav(act.dataset.type, act.dataset.id); act.classList.toggle("fav-on", on); act.textContent = on ? "✓ En Mi lista" : "+ Mi lista"; }
    if (a === "share"){ const url = location.href; if (navigator.share) navigator.share({title:document.title, url}).catch(() => {}); else navigator.clipboard?.writeText(url).then(() => toast("Link copiado")); }
    return;
  }
  const sc = e.target.closest("[data-scroll]");
  if (sc){ e.preventDefault(); document.getElementById(sc.dataset.scroll)?.scrollIntoView({behavior:"smooth"}); return; }
});

/* ===== CABECERA: BUSCADOR Y NOTIFICACIONES ===== */
const SEARCH_PLACEHOLDERS = ["Buscar películas", "Buscar series", "Buscar documentales", "Buscar anime", "Buscar actores"];
function setupHeaderSearch(){
  const form = $("#headerSearch"), input = $("#headerSearchInput"), box = $("#searchSuggest");
  if (!form || !input || !box) return;
  const close = () => { box.hidden = true; box.innerHTML = ""; input.setAttribute("aria-expanded", "false"); };
  if (isTvMode){
    input.readOnly = true;
    input.addEventListener("focus", () => { close(); location.hash = "#/buscar"; });
    return;
  }
  let timer = 0, requestSeq = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const query = input.value.trim();
    if (!query){ close(); return; }
    timer = setTimeout(async () => {
      const seq = ++requestSeq;
      try{
        const data = await api("/search/multi", {query, include_adult:false});
        if (seq !== requestSeq) return;
        const items = (data.results || []).filter(x => x.media_type !== "person" && x.poster_path).slice(0, 6);
        if (!items.length){ box.innerHTML = '<p class="suggest-empty">Sin resultados.</p>'; box.hidden = false; input.setAttribute("aria-expanded", "true"); return; }
        box.innerHTML = items.map(item => {
          const type = typeOf(item, "movie"), title = titleOf(item);
          const href = CINE.mediaHref ? CINE.mediaHref(type, item) : detailHref(type, item);
          return `<a class="suggest-item" href="${href}"><img loading="lazy" src="${img(item.poster_path, "w92")}" alt=""><span><strong>${esc(title)}</strong><small>${typeName(type)} · ${year(item) || "—"}</small></span></a>`;
        }).join("") + `<a class="suggest-all" href="#/buscar?q=${encodeURIComponent(query)}">Ver todos los resultados de “${esc(query)}”</a>`;
        box.hidden = false;
        input.setAttribute("aria-expanded", "true");
      }catch(e){ if (seq === requestSeq) close(); }
    }, 350);
  });
  form.addEventListener("submit", e => {
    e.preventDefault();
    const query = input.value.trim();
    if (!query) return;
    close();
    location.hash = `#/buscar?q=${encodeURIComponent(query)}`;
  });
  box.addEventListener("click", e => { if (e.target.closest("a")) close(); });
  document.addEventListener("click", e => { if (!form.contains(e.target) && !box.contains(e.target)) close(); });
  let index = 0;
  setInterval(() => {
    if (document.activeElement === input || input.value) return;
    index = (index + 1) % SEARCH_PLACEHOLDERS.length;
    input.placeholder = SEARCH_PLACEHOLDERS[index];
  }, 4500);
}
const NOTIFICATIONS_KEY = "cinenova_notifications_v1";
function notificationState(){ return store.get(NOTIFICATIONS_KEY, {day:"", items:[], read:[]}); }
function updateNotificationBadge(){
  const button = $("#notifBtn"), dot = $("#notifDot");
  if (!button || !dot) return;
  const state = notificationState();
  const unread = (state.items || []).filter(item => !(state.read || []).includes(String(item.id))).length;
  dot.hidden = unread === 0;
  button.setAttribute("aria-label", unread ? `Notificaciones, ${unread} nuevas` : "Notificaciones");
}
async function loadNotifications(force = false){
  const state = notificationState();
  const day = new Date().toISOString().slice(0, 10);
  if (!force && state.day === day){ updateNotificationBadge(); return state; }
  try{
    const data = await api("/tv/on_the_air");
    const items = (data.results || []).filter(x => x.poster_path).slice(0, 12).map(item => {
      const ep = item.last_episode_to_air || {};
      return { id:item.id, title:titleOf(item), poster_path:item.poster_path, date:ep.air_date || item.first_air_date || "", season:Number(ep.season_number) || 0, episode:Number(ep.episode_number) || 0, vote_average:item.vote_average };
    });
    const next = {day, items, read:(state.read || []).filter(id => items.some(item => String(item.id) === String(id)))};
    store.set(NOTIFICATIONS_KEY, next);
    updateNotificationBadge();
    return next;
  }catch(e){ return state; }
}
function renderNotifications(force = false){
  const panel = $("#notifPanel");
  if (!panel) return;
  if (!panel.hidden){ panel.hidden = true; return; }
  panel.innerHTML = '<div class="notif-head"><h3>Nuevos episodios</h3><button type="button" data-notif-close aria-label="Cerrar">✕</button></div><p class="muted">Cargando…</p>';
  panel.hidden = false;
  loadNotifications(force).then(state => {
    if (panel.hidden) return;
    const items = state.items || [];
    panel.innerHTML = `<div class="notif-head"><h3>Nuevos episodios</h3><button type="button" data-notif-close aria-label="Cerrar">✕</button></div>
      ${items.length ? `<div class="notif-list">${items.map(item => {
        const type = "tv", href = CINE.episodeHref && item.season ? CINE.episodeHref(item.id, item.title, item.season, item.episode || 1) : detailHref(type, item);
        return `<a class="notif-item" href="${href}"><img loading="lazy" src="${img(item.poster_path, "w92")}" alt=""><span><strong>${esc(item.title)}</strong><small>${item.season ? `T${item.season} · E${item.episode}` : "Nuevo episodio"}${item.date ? ` · ${fmtDate(item.date)}` : ""}</small></span></a>`;
      }).join("")}</div>` : '<p class="muted notif-empty">No hay novedades por ahora.</p>'}
      <button class="btn ghost notif-refresh" type="button" data-notif-refresh>Actualizar</button>`;
    const read = items.map(item => String(item.id));
    store.set(NOTIFICATIONS_KEY, {...state, read:Array.from(new Set([...(state.read || []), ...read]))});
    updateNotificationBadge();
  });
}

/* ===== INICIO ===== */
$("#yr").textContent = new Date().getFullYear();
window.addEventListener("hashchange", router);
$("#notifBtn")?.addEventListener("click", e => { e.preventDefault(); renderNotifications(); });
document.addEventListener("click", e => {
  if (e.target.closest("[data-notif-close]")){ const panel = $("#notifPanel"); if (panel) panel.hidden = true; return; }
  if (e.target.closest("[data-notif-refresh]")){ renderNotifications(true); return; }
  if (e.target.closest("[data-notif-open]")){ const panel = $("#notifPanel"); if (panel) panel.hidden = false; }
});
(async () => {
  hashFromPath();
  const localBrowser = (location.hostname === "127.0.0.1" || location.hostname === "localhost") && !isNativeApp();
  let configData = {};
  try{
    const cfg = await fetch("./app-config.json", {headers:{accept:"application/json"}});
    if (cfg.ok) configData = await cfg.json();
  }catch(e){}
  if (!localBrowser && typeof configData.apiBaseUrl === "string" && configData.apiBaseUrl.trim()) API_BASE_URL = configData.apiBaseUrl.trim().replace(/\/$/, "");
  try{ await applyGatewayConfig(configData); }catch(e){}
  try{ await verifyStoredEntitlement(); }catch(e){}
  try{ await loadGenres(); }catch(e){}
  try{ setupHeaderSearch(); }catch(e){}
  updateNotificationBadge();
  try{ if (!isTvMode) loadNotifications(); }catch(e){}
  try{ if (canUseOfflineDownloads()) refreshDownloads(); }catch(e){}
  router();
})();
// Shell offline (PWA/WebView): permite abrir Descargas y reproducir lo bajado sin red.
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
