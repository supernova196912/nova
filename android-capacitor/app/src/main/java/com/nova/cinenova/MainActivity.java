package com.nova.cinenova;

import android.graphics.Bitmap;
import android.net.Uri;
import android.app.UiModeManager;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.content.res.Configuration;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.StatFs;
import android.os.SystemClock;
import android.util.Log;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONArray;
import org.json.JSONObject;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

import java.io.ByteArrayInputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

public class MainActivity extends BridgeActivity {
    private static final Set<String> AD_HOSTS = new HashSet<>(Arrays.asList(
        "doubleclick.net", "googlesyndication.com", "googleadservices.com",
        "imasdk.googleapis.com", "adnxs.com", "popads.net", "popcash.net",
        "exoclick.com", "juicyads.com", "adsterra.com",
        "highperformanceformat.com", "monetag.com", "onclickalgo.com", "acscdn.com",
        "tagivi.com", "adplox.com", "2embed.skin", "whos.amung.us",
        "profitableratecpm.com", "hilltopads.net", "realsrv.com", "clickadu.com",
        "galaksion.com", "trafficjunky.net"
    ));
    /** Nunca se bloquean: Turnstile y hosts de reproductores de video (incluido Dood/d000d). */
    private static final String[] PROTECTED_HOST_MARKERS = {
        "challenges.cloudflare.com", "xmovie", "streamwish", "vidhide", "filemoon",
        "bysedikamoum.com", "vimeos", "vidara", "fastream", "videoapp",
        "hlswish", "unlimplay", "dood", "d000d", "vg.novapelis.com"
    };
    /** Filemoon firma sus segmentos con la IP del cliente: se extrae en el WebView del teléfono. */
    private static final String[] FILEMOON_HOST_MARKERS = {
        "filemoon", "bysedikamoum.com"
    };
    /** Orígenes propios (Capacitor) que sí pueden recibir X-Requested-With: com.nova.cinenova. */
    private static final Set<String> APP_LOCAL_ORIGINS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("https://localhost", "http://localhost", "capacitor://localhost", "https://novapelis.com", "https://www.novapelis.com")));

    private View fullscreenView;
    private BridgeWebChromeClient fullscreenChromeClient;
    private BridgeWebChromeClient.CustomViewCallback fullscreenCallback;
    private int previousSystemUiVisibility;
    private int previousRequestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private int playerPreviousSystemUiVisibility;
    private int playerPreviousRequestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private boolean playerFullscreenActive;
    private String configuredApiHost = "";
    private String configuredGatewayHost = "";
    private String configuredApiKey = "";
    /** UA real del WebView (sin "; wv") y el que envía web/app.js para descargas. */
    private volatile String webUserAgent = "";
    private volatile String mobileDownloadUserAgent = "";
    private CinenovaVault vault;
    private volatile EmbedStreamExtractor activeEmbedExtractor;
    private volatile String activeEmbedRequestId = "";
    private LiveStreamBridge liveBridge;
    private LocalStreamProxy streamProxy;
    // Recuperación automática si el WebView/renderer se cuelga en TV.
    private final Handler recoveryHandler = new Handler(Looper.getMainLooper());
    private volatile long lastPlayerHeartbeatAt = 0L;
    private volatile boolean activityResumed = false;
    private volatile boolean recoveringWebView = false;
    private final Runnable playerWatchdog = new Runnable() {
        @Override
        public void run() {
            if (recoveringWebView) return;
            if (activityResumed && playerFullscreenActive && lastPlayerHeartbeatAt > 0L
                    && SystemClock.elapsedRealtime() - lastPlayerHeartbeatAt > 15000L) {
                Log.w("CinenovaRecovery", "TV sin heartbeat del reproductor; recuperando WebView");
                recoverFromHang();
                return;
            }
            recoveryHandler.postDelayed(this, 3000L);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (bridge == null) return;

        loadConfiguredApiHost();

        WebView webView = bridge.getWebView();
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        // Compatibilidad: https y http mezclados en el mismo reproductor sin romper
        // el resto del shell (Vimeos/VidHide/StreamWish/Filemoon/UnLimPlay lo exigen).
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUserAgentString(settings.getUserAgentString().replace("; wv", ""));
        // User-Agent real del WebView para las descargas móviles (nunca un fijo desactualizado).
        webUserAgent = WebSettings.getDefaultUserAgent(MainActivity.this).replace("; wv", "");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(bridge.getWebView(), true);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setDatabaseEnabled(true);
        // Aceleración por hardware también en emulador: forzar LAYER_TYPE_SOFTWARE
        // en Android Studio duplicaba el tiempo de arranque/render del reproductor.
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        // Evita enviar "X-Requested-With: com.nova.cinenova" a embeds externos
        // (*.workers.dev, tukiplay.com, filemoon.*): solo al origen propio.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
            try {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, APP_LOCAL_ORIGINS);
            } catch (Exception error) {
                Log.w("Cinenova", "No se pudo restringir X-Requested-With", error);
            }
        }
        webView.addJavascriptInterface(new TvRemoteBridge(), "CinenovaTvRemote");
        // Extracción en vivo disponible en celular y Android TV. La bóveda también se
        // expone en TV: contiene el extractor silencioso de embeds del reproductor nativo.
        liveBridge = new LiveStreamBridge();
        webView.addJavascriptInterface(liveBridge, "CinenovaLive");
        vault = new CinenovaVault();
        webView.addJavascriptInterface(vault, "CinenovaVault");
        // Las descargas offline siguen siendo exclusivas del móvil.
        if (!detectTelevisionDevice()) vault.reconcileOnStartup();
        // Proxy HTTP local de streams en vivo: CORS y Referer/UA/Cookie se resuelven
        // dentro del dispositivo para el reproductor TV propio (Hls.js sin iframes).
        streamProxy = new LocalStreamProxy();
        streamProxy.start();

        webView.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Ventana principal: solo dominios propios; el resto se cancela sin Intent.
                return shouldBlockMainNavigation(request);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.w("CinenovaRecovery", "Renderer del WebView caído; recreando Activity");
                recoverFromHang();
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
                // Banner flotante de proveedores: nunca se descarga (0 bytes).
                if (uri.toString().toLowerCase(Locale.ROOT).contains("eltiopelis")) {
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
                if (shouldBlockAdRequest(uri, host)) {
                    return new WebResourceResponse(
                        "text/plain", "UTF-8", new ByteArrayInputStream(new byte[0])
                    );
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        fullscreenChromeClient = new BridgeWebChromeClient(bridge) {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreenView = view;
                fullscreenCallback = callback;
                view.setFocusableInTouchMode(true);
                view.requestFocus();
                previousRequestedOrientation = getRequestedOrientation();
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                WebView currentWebView = bridge.getWebView();
                currentWebView.setVisibility(View.GONE);

                ViewGroup decor = (ViewGroup) getWindow().getDecorView();
                if (view.getParent() instanceof ViewGroup) {
                    ((ViewGroup) view.getParent()).removeView(view);
                }
                decor.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
                ));
                previousSystemUiVisibility = decor.getSystemUiVisibility();
                decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                );
            }

            @Override
            public void onHideCustomView() {
                hideFullscreenView();
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
                // Siempre false: ni pestañas secundarias ni Intent externos al pulsar OK/Play.
                return false;
            }
        };
        webView.setWebChromeClient(fullscreenChromeClient);
        recoveryHandler.postDelayed(playerWatchdog, 3000L);
    }

    /** Recupera la app cuando el WebView/renderer queda colgado: recrea la
     *  Activity limpia en vez de dejar pantalla negra o expulsar al usuario. */
    private void recoverFromHang() {
        if (recoveringWebView || isFinishing() || isDestroyed()) return;
        recoveringWebView = true;
        playerFullscreenActive = false;
        recoveryHandler.removeCallbacksAndMessages(null);
        try { cancelEmbedExtraction(""); } catch (Exception ignored) {}
        runOnUiThread(() -> {
            try {
                WebView webView = bridge == null ? null : bridge.getWebView();
                if (webView != null) webView.stopLoading();
            } catch (Exception ignored) {}
            try {
                recreate();
            } catch (Exception error) {
                finish();
            }
        });
    }

    private boolean isAllowedNavigation(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        return "capacitor".equals(scheme)
            || "localhost".equals(host)
            || isFilemoonHost(host)
            || isVideoGatewayHost(host)
            || (!configuredApiHost.isEmpty() && configuredApiHost.equals(host))
            || isMediaResource(uri);
    }

    /**
     * Ventana principal: solo el shell y los dominios propios. Cualquier intento
     * de un embed por redirigir el top-level a publicidad/terceros se cancela.
     */
    private boolean isAllowedTopLevelNavigation(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if ("capacitor".equals(scheme)) return true;
        if (!"http".equals(scheme) && !"https".equals(scheme)) return false;
        if (host.isEmpty()) return false;
        if ("localhost".equals(host) || "127.0.0.1".equals(host)) return true;
        if ("novapelis.com".equals(host) || host.endsWith(".novapelis.com")) return true;
        if ("vg-core.novapelis.workers.dev".equals(host)) return true;
        return isVideoGatewayHost(host);
    }

    /** true = cancelar. La ventana principal usa la lista blanca estricta. */
    private boolean shouldBlockMainNavigation(WebResourceRequest request) {
        if (!request.isForMainFrame()) return shouldBlockNavigation(request);
        return !isAllowedTopLevelNavigation(request.getUrl());
    }

    private void loadConfiguredApiHost() {
        try (java.io.InputStream input = getAssets().open("public/app-config.json")) {
            java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            JSONObject config = new JSONObject(output.toString("UTF-8"));
            configuredApiHost = hostOf(config.optString("apiBaseUrl", ""));
            configuredGatewayHost = hostOf(config.optString("videoGatewayUrl", ""));
            configuredApiKey = config.optString("videoGatewayApiKey", "").trim();
            if (configuredApiKey.isEmpty()) configuredApiKey = config.optString("apiKey", "").trim();
        } catch (Exception ignored) {
            configuredApiHost = "";
            configuredGatewayHost = "";
            configuredApiKey = "";
        }
        if (configuredGatewayHost.isEmpty()) configuredGatewayHost = "vg-core.novapelis.workers.dev";
    }

    private String gatewayOrigin() {
        String value = configuredGatewayHost == null ? "" : configuredGatewayHost.trim();
        if (value.isEmpty()) value = "vg-core.novapelis.workers.dev";
        if (value.startsWith("http://") || value.startsWith("https://")) {
            return value.replaceAll("/+$", "");
        }
        return "https://" + value.replaceAll("/+$", "");
    }

    private String gatewayApiKey() {
        String key = configuredApiKey == null ? "" : configuredApiKey.trim();
        return key.isEmpty() ? "cinenova-dev-key" : key;
    }

    /** UA de descarga: el que envía web/app.js o el real del WebView; VAULT_USER_AGENT es último respaldo. */
    private String vaultUserAgent() {
        String provided = mobileDownloadUserAgent == null ? "" : mobileDownloadUserAgent.trim();
        if (!provided.isEmpty()) return provided;
        String webDefault = webUserAgent == null ? "" : webUserAgent.trim();
        return webDefault.isEmpty() ? VAULT_USER_AGENT : webDefault;
    }

    /** Conserva el UA propio del candidato y sustituye el VAULT_USER_AGENT desactualizado. */
    private String downloadUserAgent(String candidateAgent) {
        String provided = candidateAgent == null ? "" : candidateAgent.trim();
        if (!provided.isEmpty() && !VAULT_USER_AGENT.equals(provided)) return provided;
        return vaultUserAgent();
    }

    /** Candidato completo de /v1/sources para la cascada de descargas (LAT primero). */
    private static final class GatewayCandidate {
        String kind;      // "hls" | "mp4" | "embed"
        String url;       // URL absoluta del stream o del embed
        String referer = "";
        String origin = "";
        String userAgent = "";
        String cookie = "";
        String label = ""; // proveedor/servidor para el detalle de errores
        boolean lat;
    }

    private static final class GatewaySources {
        StreamInfo direct;
        String filemoon;
        final List<String> embeds = new ArrayList<>();
        final List<Integer> embedRanks = new ArrayList<>();
        final List<GatewayCandidate> ordered = new ArrayList<>();

        /** Inserta el embed respetando Vimeos/LAT primero, luego el resto. */
        void addEmbed(String url, int rank) {
            int index = 0;
            while (index < embedRanks.size() && embedRanks.get(index) <= rank) index += 1;
            embeds.add(index, url);
            embedRanks.add(index, rank);
        }

        /** LAT primero; dentro de cada idioma, menor prioridad de descarga y,
         *  con empate, streams directos antes que embeds. */
        void addOrdered(GatewayCandidate candidate) {
            int index = 0;
            int tier = downloadPriorityTier(candidate);
            while (index < ordered.size()) {
                GatewayCandidate other = ordered.get(index);
                if (candidate.lat && !other.lat) break;
                if (candidate.lat == other.lat) {
                    int otherTier = downloadPriorityTier(other);
                    if (tier < otherTier) break;
                    if (tier == otherTier
                        && !"embed".equals(candidate.kind) && "embed".equals(other.kind)) break;
                }
                index += 1;
            }
            ordered.add(index, candidate);
        }
    }

    /**
     * Lista de prioridad para DESCARGAS (menor número = se intenta primero):
     *   0. MP4 directo / Vidara / Fastream: archivo o HLS limpio y reanudable,
     *      sin tokens cortos ni proxy de segmentos.
     *   1. StreamWish: HLS muxado (video+AAC) servido directo por su CDN; en
     *      pruebas descargó 259/259 segmentos sin fallos y no gasta /p/seg.
     *   2. VidHide / FileLions / Voe: HLS directo o extraíble, buen respaldo.
     *   3. Vimeos: funciona (segmentos H264+AAC), pero pasa por el proxy del
     *      gateway y sus tokens/anti-leech son menos estables a mitad de bajada.
     *   4. VideoApp / Dood / Earnvids y demás embeds: extracción más lenta,
     *      CAPTCHA/Cloudflare frecuentes; solo como último recurso.
     */
    private static int downloadPriorityTier(GatewayCandidate candidate) {
        if (candidate == null) return 4;
        if ("mp4".equals(candidate.kind)) return 0;
        String haystack = ((candidate.label == null ? "" : candidate.label) + " "
            + hostLabel(candidate.url == null ? "" : candidate.url)).toLowerCase(Locale.ROOT);
        if (haystack.contains("vidara") || haystack.contains("fastream")) return 0;
        if (haystack.contains("streamwish")) return 1;
        if (haystack.contains("vidhide") || haystack.contains("filelions")
            || haystack.contains("voe")) return 2;
        if (haystack.contains("vimeos")) return 3;
        return 4;
    }

    /** Prioridad de embeds: Vimeos LAT (0), Vimeos (1), otro LAT (2), resto (3). */
    private static int embedRank(JSONObject candidate, String url) {
        String host = "";
        try {
            host = Uri.parse(url).getHost();
        } catch (Exception ignored) {
            // URL sin host.
        }
        String haystack = (candidate.optString("server", "") + " "
            + candidate.optString("provider", "") + " " + (host == null ? "" : host))
            .toLowerCase(Locale.ROOT);
        boolean vimeos = haystack.contains("vimeos");
        boolean lat = "LAT".equalsIgnoreCase(candidate.optString("language", ""));
        if (vimeos && lat) return 0;
        if (vimeos) return 1;
        return lat ? 2 : 3;
    }

    private static boolean isHttpUrl(String value) {
        String text = value == null ? "" : value.trim();
        return text.startsWith("http://") || text.startsWith("https://");
    }

    /** Base http(s) sin barra final; vacío cuando no es una URL válida. */
    private static String normalizeHttpUrl(String raw) {
        String value = raw == null ? "" : raw.trim().replaceAll("/+$", "");
        return isHttpUrl(value) ? value : "";
    }

    /** Parámetro de consulta (u=, r=) de una URL; vacío si falta o es inválida. */
    private static String queryParam(String url, String name) {
        try {
            String value = Uri.parse(url == null ? "" : url).getQueryParameter(name);
            return value == null ? "" : value.trim();
        } catch (Exception ignored) {
            return "";
        }
    }

    /** Host legible (sin www.) para el detalle de errores de un candidato. */
    private static String hostLabel(String url) {
        try {
            String host = Uri.parse(url == null ? "" : url).getHost();
            return host == null ? "" : host.replaceFirst("^www\\.", "");
        } catch (Exception ignored) {
            return "";
        }
    }

    /** Nombre legible del proveedor: server/provider del gateway o el host de la URL. */
    private static String candidateLabel(JSONObject candidate, String url) {
        String label = candidate.optString("server", "").trim();
        if (label.isEmpty()) label = candidate.optString("provider", "").trim();
        if (label.isEmpty()) label = hostLabel(url);
        return label.isEmpty() ? "servidor" : label;
    }

    /** unlimplay y tukiplay están bloqueados/caídos: nunca se usan en descargas. */
    private static boolean isBlockedProvider(JSONObject candidate) {
        String haystack = (candidate.optString("server", "") + " "
            + candidate.optString("provider", "") + " " + candidate.optString("url", "")
            + " " + candidate.optString("directUrl", "")).toLowerCase(Locale.ROOT);
        return haystack.contains("unlimplay") || haystack.contains("tukiplay");
    }

    /**
     * URL real del embed para el WebView oculto. Prioriza `directUrl`; si solo
     * viene el proxy /p/&lt;provider&gt;?u=..., recupera el `u=` original (el proxy
     * usaría la IP del Worker y los segmentos responderían 403). Un /p/ sin `u=`
     * se descarta.
     */
    private String directEmbedUrlOf(JSONObject candidate, String origin) {
        String direct = candidate.optString("directUrl", "").trim();
        if (isHttpUrl(direct)) return direct;
        String absolute = absoluteGatewayUrl(candidate.optString("url", ""), origin);
        if (!isHttpUrl(absolute)) return "";
        String original = "";
        try {
            original = Uri.parse(absolute).getQueryParameter("u");
        } catch (Exception ignored) {
            // URL sin parámetro u=.
        }
        if (isHttpUrl(original)) return original.trim();
        String host = hostOf(absolute);
        if (isVideoGatewayHost(host) && absolute.contains("/p/")) return "";
        return absolute;
    }

    /**
     * Consulta /v1/sources/* una sola vez. Devuelve el primer candidato hls/mp4
     * (preferentemente LAT), el embed original de Filemoon y los embeds directos
     * (directUrl) ordenados con Vimeos LAT primero. Los embeds se cargan en el
     * WebView oculto solo cuando no hay stream directo. gatewayUrl/gatewayKey/
     * appOrigin vienen de la descarga activa; vacíos = configuración local.
     */
    private GatewaySources resolveGatewaySources(String tmdbId, boolean tv, int season, int episode,
                                                 int connectTimeoutMs, int readTimeoutMs) {
        return resolveGatewaySources(tmdbId, tv, season, episode,
            connectTimeoutMs, readTimeoutMs, "", "", "");
    }

    private GatewaySources resolveGatewaySources(String tmdbId, boolean tv, int season, int episode,
                                                 int connectTimeoutMs, int readTimeoutMs,
                                                 String gatewayUrl, String gatewayKey, String appOrigin) {
        GatewaySources sources = new GatewaySources();
        String id = tmdbId == null ? "" : tmdbId.trim();
        if (id.isEmpty()) return sources;
        String origin = normalizeHttpUrl(gatewayUrl);
        if (origin.isEmpty()) origin = gatewayOrigin();
        String key = gatewayKey == null ? "" : gatewayKey.trim();
        if (key.isEmpty()) key = gatewayApiKey();
        String app = normalizeHttpUrl(appOrigin);
        if (app.isEmpty()) app = "https://novapelis.com";
        String path = tv
            ? "/v1/sources/tv/" + id + "/" + Math.max(1, season) + "/" + Math.max(1, episode)
            : "/v1/sources/movie/" + id;
        HttpURLConnection connection = null;
        try {
            // Misma variante nativa que el reproductor: si se consulta sin query el
            // gateway responde la lista Web (solo VideoApp embed) y la descarga
            // intenta extraer un embed → HTTP 403. Con cn_app/lp recibe los HLS
            // que el gateway ya resolvió para el dispositivo.
            String query = "?lang=es-MX&" + (tv ? "cn_tv=1" : "cn_app=1")
                + "&lp=" + LOCAL_PROXY_VERSION;
            URL url = new URL(origin + path + query);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(Math.max(1000, connectTimeoutMs));
            connection.setReadTimeout(Math.max(1000, readTimeoutMs));
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("x-api-key", key);
            connection.setRequestProperty("Origin", app);
            connection.setRequestProperty("Referer", app + "/");
            connection.setInstanceFollowRedirects(true);
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) {
                Log.d("CinenovaGateway", "Sources HTTP " + status + " para " + id);
                return sources;
            }
            StringBuilder body = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    body.append(line);
                    if (body.length() > 2_000_000) break;
                }
            }
            JSONObject root = new JSONObject(body.toString());
            JSONArray candidates = root.optJSONArray("candidates");
            if (candidates == null) candidates = root.optJSONArray("sources");
            return parseGatewaySources(candidates, origin, app);
        } catch (Exception error) {
            Log.d("CinenovaGateway", "Sin stream directo para " + id + ": " + error.getMessage());
            return sources;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /**
     * Convierte los candidatos de /v1/sources (consulta fresca o el prefetch que
     * mandó web/app.js desde el reproductor) en GatewaySources ordenados.
     */
    private GatewaySources parseGatewaySources(JSONArray candidates, String origin, String app) {
        GatewaySources sources = new GatewaySources();
        StreamInfo first = null;
        StreamInfo latino = null;
        if (candidates != null) {
            for (int position = 0; position < candidates.length(); position += 1) {
                JSONObject candidate = candidates.optJSONObject(position);
                if (candidate == null) continue;
                // unlimplay/tukiplay están caídos o bloqueados: ni candidatos ni respaldo.
                if (isBlockedProvider(candidate)) continue;
                if (sources.filemoon == null) {
                    String filemoon = filemoonEmbedOf(candidate);
                    if (!filemoon.isEmpty()) sources.filemoon = filemoon;
                }
                String kind = candidate.optString("kind", "").toLowerCase(Locale.ROOT);
                if ("embed".equals(kind)) {
                    String embedUrl = directEmbedUrlOf(candidate, origin);
                    if (!embedUrl.isEmpty() && !sources.embeds.contains(embedUrl)) {
                        sources.addEmbed(embedUrl, embedRank(candidate, embedUrl));
                        sources.addOrdered(embedCandidateOf(candidate, embedUrl));
                    }
                    continue;
                }
                if (!"hls".equals(kind) && !"mp4".equals(kind)) continue;
                String absolute = absoluteGatewayUrl(candidate.optString("url", ""), origin);
                if (!absolute.startsWith("http://") && !absolute.startsWith("https://")) continue;

                // /p/hls?u=...&r=...: el .m3u8/.mp4 real (u=) se descarga con la IP del
                // teléfono usando el Referer real (r=); el proxy queda como respaldo
                // (con x-api-key) por si el CDN responde 403 a la IP del dispositivo.
                if (isVideoGatewayHost(hostOf(absolute)) && absolute.contains("/p/hls")) {
                    String inner = queryParam(absolute, "u");
                    String innerReferer = queryParam(absolute, "r");
                    if (!isHttpUrl(inner)) continue;
                    StreamInfo info = gatewayStreamInfo(inner, kind, candidate, origin);
                    if (info == null) continue;
                    if (!innerReferer.isEmpty()) {
                        info.referer = innerReferer;
                        info.origin = liveOriginOf(innerReferer);
                    }
                    sources.addOrdered(directCandidateOf(kind, info, candidate));
                    GatewayCandidate proxy = directCandidateOf(kind, info, candidate);
                    proxy.url = absolute;
                    proxy.origin = app;
                    sources.addOrdered(proxy);
                    if (first == null) first = info;
                    if (latino == null && "LAT".equalsIgnoreCase(candidate.optString("language", ""))) {
                        latino = info;
                    }
                    continue;
                }

                StreamInfo info = gatewayStreamInfo(absolute, kind, candidate, origin);
                if (info == null) continue;
                sources.addOrdered(directCandidateOf(kind, info, candidate));
                if (first == null) first = info;
                if (latino == null && "LAT".equalsIgnoreCase(candidate.optString("language", ""))) {
                    latino = info;
                }
            }
        }
        StreamInfo chosen = latino != null ? latino : first;
        sources.direct = chosen;
        if (chosen != null) {
            Log.d("CinenovaGateway", "Stream directo " + chosen.streamType);
        }
        if (sources.filemoon != null) {
            Log.d("CinenovaGateway", "Embed Filemoon para extracción local: " + sources.filemoon);
        }
        if (!sources.embeds.isEmpty()) {
            Log.d("CinenovaGateway", "Embeds directos del gateway: " + sources.embeds.size()
                + " (primero: " + sources.embeds.get(0) + ")");
        }
        return sources;
    }

    /** Normaliza una URL relativa del catálogo contra el origen del gateway. */
    private static String absoluteGatewayUrl(String raw, String origin) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return "";
        if (value.startsWith("//")) return "https:" + value;
        if (value.startsWith("/")) return origin + value;
        if (value.startsWith("http://") || value.startsWith("https://")) return value;
        return origin + "/" + value;
    }

    /** Extrae el embed de Filemoon de un candidato (directUrl o el parámetro u= del proxy). */
    private String filemoonEmbedOf(JSONObject candidate) {
        if (candidate == null) return "";
        String direct = candidate.optString("directUrl", "").trim();
        String raw = candidate.optString("url", "").trim();
        String resolved = isFilemoonUrl(direct) ? direct : "";
        if (resolved.isEmpty() && isFilemoonUrl(raw)) resolved = raw;
        if (resolved.isEmpty()) resolved = filemoonEmbedFromProxy(raw);
        return isFilemoonUrl(resolved) ? resolved : "";
    }

    private StreamInfo gatewayStreamInfo(String url, String kind, JSONObject candidate, String origin) {
        StreamInfo info = new StreamInfo();
        info.url = url;
        info.streamType = "mp4".equals(kind) ? "mp4" : "m3u8";
        info.userAgent = VAULT_USER_AGENT;
        String referer = "";
        String originHeader = "";
        String cookie = "";
        JSONObject headers = candidate.optJSONObject("headers");
        if (headers != null) {
            referer = headers.optString("Referer", headers.optString("referer", ""));
            originHeader = headers.optString("Origin", headers.optString("origin", ""));
            String agent = headers.optString("User-Agent", headers.optString("user-agent", ""));
            if (!agent.isEmpty()) info.userAgent = agent;
            cookie = headers.optString("Cookie", headers.optString("cookie", ""));
        }
        if (referer.isEmpty()) referer = liveOriginOf(url) + "/";
        info.referer = referer;
        info.origin = originHeader.isEmpty() ? liveOriginOf(referer) : originHeader;
        info.cookie = cookie;
        return info;
    }

    /** Embed de /v1/sources como candidato de cascada, con sus cabeceras propias. */
    private static GatewayCandidate embedCandidateOf(JSONObject candidate, String url) {
        GatewayCandidate entry = new GatewayCandidate();
        entry.kind = "embed";
        entry.url = url;
        entry.label = candidateLabel(candidate, url);
        entry.lat = "LAT".equalsIgnoreCase(candidate.optString("language", ""));
        JSONObject headers = candidate.optJSONObject("headers");
        if (headers != null) {
            entry.referer = headers.optString("Referer", headers.optString("referer", ""));
            entry.origin = headers.optString("Origin", headers.optString("origin", ""));
            entry.userAgent = headers.optString("User-Agent", headers.optString("user-agent", ""));
            entry.cookie = headers.optString("Cookie", headers.optString("cookie", ""));
        }
        return entry;
    }

    /** Stream directo hls/mp4 como candidato de cascada con todas sus cabeceras. */
    private static GatewayCandidate directCandidateOf(String kind, StreamInfo info, JSONObject candidate) {
        GatewayCandidate entry = new GatewayCandidate();
        entry.kind = "mp4".equals(kind) ? "mp4" : "hls";
        entry.url = info.url;
        entry.referer = info.referer == null ? "" : info.referer;
        entry.origin = info.origin == null ? "" : info.origin;
        entry.userAgent = info.userAgent == null ? "" : info.userAgent;
        entry.cookie = info.cookie == null ? "" : info.cookie;
        entry.label = candidateLabel(candidate, info.url);
        entry.lat = "LAT".equalsIgnoreCase(candidate.optString("language", ""));
        return entry;
    }

    /** Respaldo de cascada: reproductor embebido (embed) con URL ya absoluta. */
    private static GatewayCandidate embedGatewayCandidate(String url) {
        GatewayCandidate entry = new GatewayCandidate();
        entry.kind = "embed";
        entry.url = url == null ? "" : url.trim();
        entry.label = hostLabel(entry.url);
        return entry;
    }

    private String hostOf(String value) {
        String host = Uri.parse(value).getHost();
        return host == null ? "" : host.toLowerCase(Locale.ROOT);
    }

    private boolean isVideoGatewayHost(String host) {
        return "vg-core.novapelis.workers.dev".equals(host)
            || (!configuredGatewayHost.isEmpty() && configuredGatewayHost.equals(host));
    }

    /** Filemoon y sus espejos (filemoon.sx/.to, bysedikamoum.com, etc.). */
    private static boolean isFilemoonHost(String host) {
        String value = host == null ? "" : host.toLowerCase(Locale.ROOT);
        if (value.isEmpty()) return false;
        for (String marker : FILEMOON_HOST_MARKERS) {
            if (value.equals(marker) || value.startsWith(marker + ".")
                || value.endsWith("." + marker) || value.contains("." + marker + ".")) {
                return true;
            }
        }
        return false;
    }

    private static boolean isFilemoonUrl(String url) {
        String value = url == null ? "" : url.trim();
        if (!value.startsWith("http://") && !value.startsWith("https://")) return false;
        try {
            return isFilemoonHost(Uri.parse(value).getHost());
        } catch (Exception ignored) {
            return false;
        }
    }

    /** El catálogo puede publicar /p/filemoon?u=<embed original>: recupera el embed directo. */
    private static String filemoonEmbedFromProxy(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        try {
            String value = Uri.parse(raw).getQueryParameter("u");
            return isFilemoonUrl(value) ? value.trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private boolean isMediaResource(Uri uri) {
        String path = uri.getPath();
        if (path == null) return false;
        String value = path.toLowerCase(Locale.ROOT);
        return value.endsWith(".m3u8") || value.endsWith(".ts")
            || value.endsWith(".mp4") || value.endsWith(".vtt");
    }

    private boolean shouldBlockNavigation(WebResourceRequest request) {
        Uri uri = request.getUrl();
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if (!request.isForMainFrame()) {
            // Sub-iframes de reproductores: se permiten http(s) salvo redes publicitarias;
            // esquemas externos (intent://, market://) se cancelan siempre.
            boolean web = "http".equals(scheme) || "https".equals(scheme);
            return !web || shouldBlockAdRequest(uri, host);
        }
        return !isAllowedNavigation(uri);
    }

    private boolean isProtectedHost(String host) {
        for (String marker : PROTECTED_HOST_MARKERS) {
            if (host.equals(marker) || host.endsWith("." + marker) || host.contains(marker)) return true;
        }
        return false;
    }

    private boolean shouldBlockAdRequest(Uri uri, String host) {
        if (host.isEmpty() || isVideoGatewayHost(host)
            || isProtectedHost(host) || isMediaResource(uri)) return false;
        return isAdHost(host);
    }

    private boolean isAdHost(String host) {
        for (String adHost : AD_HOSTS) {
            if (host.equals(adHost) || host.endsWith("." + adHost)) return true;
        }
        return false;
    }

    private void hideFullscreenView() {
        if (fullscreenView == null) return;
        ViewGroup decor = (ViewGroup) getWindow().getDecorView();
        decor.removeView(fullscreenView);
        fullscreenView = null;
        setRequestedOrientation(previousRequestedOrientation);
        WebView webView = bridge.getWebView();
        webView.setVisibility(View.VISIBLE);
        webView.evaluateJavascript("window.cinenovaExitPlayerFullscreen && window.cinenovaExitPlayerFullscreen()", null);
        decor.setSystemUiVisibility(previousSystemUiVisibility);
        if (fullscreenCallback != null) {
            fullscreenCallback.onCustomViewHidden();
            fullscreenCallback = null;
        }
    }

    private void setPlayerFullscreen(boolean active) {
        View decor = getWindow().getDecorView();
        if (active == playerFullscreenActive) return;
        if (active) {
            playerFullscreenActive = true;
            lastPlayerHeartbeatAt = SystemClock.elapsedRealtime();
            playerPreviousRequestedOrientation = getRequestedOrientation();
            playerPreviousSystemUiVisibility = decor.getSystemUiVisibility();
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            );
        } else {
            playerFullscreenActive = false;
            lastPlayerHeartbeatAt = 0L;
            setRequestedOrientation(playerPreviousRequestedOrientation);
            decor.setSystemUiVisibility(playerPreviousSystemUiVisibility);
        }
    }

    private final class TvRemoteBridge {
        @JavascriptInterface
        public boolean isTelevisionDevice() {
            return detectTelevisionDevice();
        }

        @JavascriptInterface
        public void setPlayerFullscreen(boolean active) {
            if (active) lastPlayerHeartbeatAt = SystemClock.elapsedRealtime();
            runOnUiThread(() -> MainActivity.this.setPlayerFullscreen(active));
        }

        @JavascriptInterface
        public void playerHeartbeat() {
            lastPlayerHeartbeatAt = SystemClock.elapsedRealtime();
        }
    }

    private boolean detectTelevisionDevice() {
        UiModeManager uiModeManager = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        boolean televisionUiMode = uiModeManager != null
            && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
        return getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
            || getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_TELEVISION)
            || televisionUiMode;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (bridge == null) {
            if (fullscreenView != null) {
                hideFullscreenView();
                return;
            }
            super.onBackPressed();
            return;
        }
        final WebView webView = bridge.getWebView();
        if (webView == null) {
            if (fullscreenView != null) hideFullscreenView();
            else super.onBackPressed();
            return;
        }
        // Si el WebView quedó colgado, Atrás no debe expulsar ni congelar la app:
        // tras 1.2 s sin respuesta se recrea la Activity limpia (vuelve al menú).
        final boolean[] answered = {false};
        final Runnable fallback = () -> { if (!answered[0]) recoverFromHang(); };
        webView.postDelayed(fallback, 1200);
        webView.evaluateJavascript(
            "window.onAndroidBackPressed ? window.onAndroidBackPressed() : false",
            result -> {
                answered[0] = true;
                webView.removeCallbacks(fallback);
                if (fullscreenView != null && !playerFullscreenActive) hideFullscreenView();
                else if (!"true".equals(result)) super.onBackPressed();
            }
        );
    }

    private boolean isPlayerFullscreenActive() {
        return playerFullscreenActive || fullscreenView != null;
    }

    /**
     * Con el reproductor abierto, todas las teclas se consumen en Java y se
     * reenvían a JS: así un iframe cross-origin (Vimeos) no puede quedarse
     * con el foco ni secuestrar las flechas, Enter ni la reproducción.
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (isPlayerFullscreenActive()) {
            String playerKey = null;
            boolean repeatable = false;
            switch (event.getKeyCode()) {
                case KeyEvent.KEYCODE_DPAD_LEFT: playerKey = "ArrowLeft"; repeatable = true; break;
                case KeyEvent.KEYCODE_DPAD_RIGHT: playerKey = "ArrowRight"; repeatable = true; break;
                case KeyEvent.KEYCODE_DPAD_UP: playerKey = "ArrowUp"; break;
                case KeyEvent.KEYCODE_DPAD_DOWN: playerKey = "ArrowDown"; break;
                case KeyEvent.KEYCODE_DPAD_CENTER:
                case KeyEvent.KEYCODE_ENTER:
                case KeyEvent.KEYCODE_NUMPAD_ENTER: playerKey = "Enter"; break;
                case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                case KeyEvent.KEYCODE_MEDIA_PLAY:
                case KeyEvent.KEYCODE_MEDIA_PAUSE: playerKey = "MediaPlayPause"; break;
                case KeyEvent.KEYCODE_BACK:
                    if (playerFullscreenActive) playerKey = "Escape";
                    break;
                default: break;
            }
            if (playerKey != null) {
                if (event.getAction() == KeyEvent.ACTION_DOWN
                    && (event.getRepeatCount() == 0 || repeatable)) {
                    final String jsKey = JSONObject.quote(playerKey);
                    final WebView webView = bridge == null ? null : bridge.getWebView();
                    if (webView != null) {
                        // El reproductor TV propio (overlay en nova) tiene su propio mapa de
                        // teclas; si no está activo, sigue el puente del iframe del gateway.
                        final String script = "window.cinenovaTvPlayerActive===true"
                            + "?(window.cinenovaTvPlayerKey&&window.cinenovaTvPlayerKey(" + jsKey + "))"
                            + ":(window.cinenovaForwardPlayerKey&&window.cinenovaForwardPlayerKey(" + jsKey + "))";
                        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
                            // Atrás durante el reproductor: si el WebView no responde
                            // (video congelado), cerrar la Activity en vez de consumir la tecla.
                            final boolean[] answered = {false};
                            final Runnable fallback = () -> { if (!answered[0]) recoverFromHang(); };
                            webView.postDelayed(fallback, 1600);
                            webView.evaluateJavascript(script, result -> {
                                answered[0] = true;
                                webView.removeCallbacks(fallback);
                            });
                        } else {
                            runOnUiThread(() -> webView.evaluateJavascript(script, null));
                        }
                    }
                }
                // Consumir DOWN y UP impide que el WebView/iframe reciba la tecla.
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityResumed = true;
        if (playerFullscreenActive) lastPlayerHeartbeatAt = SystemClock.elapsedRealtime();
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        super.onPause();
    }

    @Override
    public void onDestroy() {
        recoveryHandler.removeCallbacksAndMessages(null);
        cancelEmbedExtraction("");
        if (vault != null) vault.shutdown();
        if (liveBridge != null) liveBridge.shutdown();
        if (streamProxy != null) streamProxy.stop();
        super.onDestroy();
    }

    /** Recibe del WebView oculto los streams detectados por JS durante la extracción en vivo. */
    private final class LiveProbeBridge {
        private final String itemId;
        private final String pageUrl;
        volatile StreamExtractor extractor;

        LiveProbeBridge(String itemId, String pageUrl) {
            this.itemId = itemId;
            this.pageUrl = pageUrl == null ? "" : pageUrl;
        }

        @JavascriptInterface
        public void reportDetectedStream(String reportedId, String streamUrl, String pageUrl) {
            if (!itemId.equals(reportedId)) return;
            String url = streamUrl == null ? "" : streamUrl.trim();
            String lower = url.toLowerCase(Locale.ROOT);
            if (!lower.startsWith("http://") && !lower.startsWith("https://")) return;
            if (lower.contains("test-videos.co.uk") || lower.contains("/v1/stream/")) return;
            Uri uri = Uri.parse(url);
            String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
            if (path.endsWith(".ts") || path.endsWith(".m4s")) return;
            if (isAdHost(uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT))) return;
            StreamInfo info = new StreamInfo();
            info.url = url;
            info.referer = pageUrl == null ? "" : pageUrl;
            info.origin = liveOriginOf(info.referer);
            info.userAgent = VAULT_USER_AGENT;
            info.streamType = lower.contains(".mp4") && !lower.contains(".m3u8") ? "mp4" : "m3u8";
            StreamExtractor current = extractor;
            if (current != null) current.deliver(info);
        }

        @JavascriptInterface
        public void reportDetectedManifest(String reportedId, String manifestContent, String baseUrl, String userAgent) {
            if (!itemId.equals(reportedId) || manifestContent == null) return;
            String manifest = manifestContent.replace("\uFEFF", "").trim();
            if (!manifest.startsWith("#EXTM3U")) return;
            String lower = manifest.toLowerCase(Locale.ROOT);
            if (lower.contains("test-videos.co.uk") || lower.contains("/v1/stream/")) return;
            String page = baseUrl == null ? "" : baseUrl.trim();
            String lowerPage = page.toLowerCase(Locale.ROOT);
            if (!lowerPage.startsWith("http://") && !lowerPage.startsWith("https://")) return;
            Uri pageUri = Uri.parse(page);
            String pageHost = pageUri.getHost() == null ? "" : pageUri.getHost().toLowerCase(Locale.ROOT);
            String pagePath = pageUri.getPath() == null ? "" : pageUri.getPath().toLowerCase(Locale.ROOT);
            if (isAdHost(pageHost)) return;
            // Si el manifiesto vino de un Blob, el JS reporta la página del embed como base:
            // solo aceptamos URLs que realmente parezcan un manifiesto HLS reproducible.
            boolean manifestUrl = pagePath.endsWith(".m3u8") || pagePath.endsWith(".m3u")
                || pagePath.contains("/master") || pagePath.contains("/manifest")
                || pagePath.contains("/playlist") || pagePath.contains("index-")
                || pagePath.endsWith(".txt");
            if (!manifestUrl) return;
            StreamInfo info = new StreamInfo();
            info.url = page;
            info.referer = pageUrl.isEmpty() ? page : pageUrl;
            info.origin = liveOriginOf(info.referer);
            String agent = userAgent == null ? "" : userAgent.trim();
            info.userAgent = agent.isEmpty() ? VAULT_USER_AGENT : agent;
            info.streamType = "m3u8";
            info.manifestText = manifest;
            StreamExtractor current = extractor;
            if (current != null) current.deliver(info);
        }
    }

    private static String liveOriginOf(String url) {
        try {
            Uri uri = Uri.parse(url == null ? "" : url);
            if (uri.getScheme() == null || uri.getAuthority() == null) return "";
            return uri.getScheme() + "://" + uri.getAuthority();
        } catch (Exception error) {
            return "";
        }
    }

    /**
     * Reproducción en vivo sin iframes de terceros: consulta /v1/sources y entrega el
     * stream directo (hls/mp4) al reproductor nativo sin abrir ningún WebView. Si el
     * título solo publica embeds IP-locked, carga su directUrl en el WebView oculto
     * (IP residencial del dispositivo) para capturar el .m3u8/.mp4 real, sin anuncios.
     */
    private final class LiveStreamBridge {
        private final ExecutorService executor = Executors.newSingleThreadExecutor();
        private volatile StreamExtractor current;
        private volatile String currentItemId = "";

        @JavascriptInterface
        public void extractLiveStream(String itemId, String tmdbId, String mediaType, int season, int episode) {
            startLiveExtraction(itemId, "", tmdbId, mediaType, season, episode);
        }

        /** La app ya conoce un embed de Filemoon: se extrae con la IP residencial del usuario. */
        @JavascriptInterface
        public void extractEmbedStream(String itemId, String embedUrl, String mediaType, int season, int episode) {
            startLiveExtraction(itemId, embedUrl, "", mediaType, season, episode);
        }

        private void startLiveExtraction(String itemId, String embedUrl, String tmdbId,
                                         String mediaType, int season, int episode) {
            final String id = itemId == null ? "" : itemId.trim();
            final String numericId = tmdbId == null ? "" : tmdbId.replaceAll("[^0-9]", "");
            final String explicit = isFilemoonUrl(embedUrl) ? embedUrl.trim() : "";
            if (!id.matches("[A-Za-z0-9_-]{1,64}") || (numericId.isEmpty() && explicit.isEmpty())) {
                notifyFailed(id);
                return;
            }
            final boolean tv = "tv".equals(mediaType);
            final int s = Math.max(1, season);
            final int e = Math.max(1, episode);
            StreamExtractor previous = current;
            if (previous != null) previous.destroyActiveProbe();
            currentItemId = id;
            executor.execute(() -> {
                if (!id.equals(currentItemId)) return;
                List<String> targets = new ArrayList<>();
                if (!explicit.isEmpty()) {
                    targets.add(explicit);
                } else {
                    GatewaySources sources = resolveGatewaySources(numericId, tv, s, e, 3000, 8000);
                    if (!id.equals(currentItemId)) return;
                    // Camino preferente: stream hls/mp4 del motor propio, sin WebView.
                    if (sources.direct != null) {
                        deliverLive(id, sources.direct);
                        return;
                    }
                    // Embeds directos ordenados (Vimeos LAT primero) y Filemoon al final.
                    targets.addAll(sources.embeds);
                    if (sources.filemoon != null && !targets.contains(sources.filemoon)) {
                        targets.add(sources.filemoon);
                    }
                }
                for (String target : targets) {
                    if (!id.equals(currentItemId)) return;
                    StreamInfo info = extractLiveTarget(id, target);
                    if (!id.equals(currentItemId)) return;
                    if (info != null && info.url != null && !info.url.isEmpty()) {
                        deliverLive(id, info);
                        return;
                    }
                }
                Log.d("CinenovaLive", "Sin stream directo ni embed reproducible para " + id);
                notifyFailed(id);
            });
        }

        /** Ejecuta un intento de extracción y mantiene `current` para poder cancelarlo. */
        private StreamInfo extractLiveTarget(String id, String target) {
            LiveProbeBridge probeBridge = new LiveProbeBridge(id, target);
            StreamExtractor extractor = new StreamExtractor(id, "", "", 9000L, true, probeBridge);
            probeBridge.extractor = extractor;
            current = extractor;
            try {
                return extractor.extract(target);
            } catch (Exception error) {
                return null;
            } finally {
                if (current == extractor) current = null;
            }
        }

        @JavascriptInterface
        public void cancelLiveExtract(String itemId) {
            String id = itemId == null ? "" : itemId.trim();
            if (!id.isEmpty() && !id.equals(currentItemId)) return;
            currentItemId = "";
            StreamExtractor active = current;
            current = null;
            if (active != null) active.destroyActiveProbe();
        }

        private void deliverLive(String id, StreamInfo info) {
            String streamUrl = info.url == null ? "" : info.url.trim();
            if (streamUrl.isEmpty()) {
                notifyFailed(id);
                return;
            }
            boolean localManifest = info.manifestText != null && !info.manifestText.isEmpty();
            boolean gatewayStream = isVideoGatewayHost(hostOf(streamUrl));
            if ((!gatewayStream || localManifest) && vault != null && vault.server != null) {
                // Manifiestos capturados en el dispositivo (Filemoon/VidHide/StreamWish) y
                // cualquier CDN firmado por IP: el loopback local reescribe el HLS y adjunta
                // Referer/Origin/Cookie sin enviar video a ningún VPS.
                String local = vault.server.registerLive(info);
                if (!local.isEmpty()) {
                    streamUrl = local;
                    Log.d("CinenovaLive", "Stream capturado servido en loopback para " + id);
                }
            }
            // Nunca se re-envuelve un stream capturado por el proxy del gateway: el
            // manifiesto va firmado con la IP del dispositivo (teléfono/TV) y usar el
            // Worker lo rompería. El loopback local ya adjunta Referer/Cookie.
            String referer = "";
            Log.d("CinenovaLive", "Stream en vivo resuelto (" + info.streamType + ") para " + id);
            notifyJs("window.__onCinenovaLiveStreamResolved&&window.__onCinenovaLiveStreamResolved("
                + JSONObject.quote(id) + "," + JSONObject.quote(streamUrl) + ","
                + JSONObject.quote(info.streamType == null ? "m3u8" : info.streamType) + ","
                + JSONObject.quote(referer) + ")");
        }

        private void notifyFailed(String id) {
            notifyJs("window.__onCinenovaLiveStreamFailed&&window.__onCinenovaLiveStreamFailed("
                + JSONObject.quote(id == null ? "" : id) + ")");
        }

        private void notifyJs(String script) {
            runOnUiThread(() -> {
                try {
                    if (bridge != null && bridge.getWebView() != null) bridge.getWebView().evaluateJavascript(script, null);
                } catch (Exception ignored) {}
            });
        }

        void shutdown() {
            currentItemId = "";
            StreamExtractor active = current;
            current = null;
            if (active != null) active.destroyActiveProbe();
            executor.shutdownNow();
        }
    }

    /** Sesión de un stream en vivo servida por el proxy local (cabeceras exactas del embed). */
    private static final class ProxySession {
        String targetUrl;
        String referer;
        String origin;
        String userAgent;
        String cookie;
        String streamType;
        Map<String, String> extraHeaders;
    }

    /**
     * Proxy HTTP en 127.0.0.1 (puerto dinámico) para streams en vivo del reproductor
     * TV propio: evita CORS y hotlinking reenviando Referer/Origin/User-Agent/Cookie
     * reales, siguiendo 301/302/307/308, reescribiendo manifiestos HLS (variantes,
     * pistas, llaves y segmentos) hacia /live/&lt;id&gt;/seg?u=&lt;url&gt; y transmitiendo los
     * bytes con soporte de Range para adelantar/atrasar con fluidez.
     */
    private final class LocalStreamProxy implements Runnable {
        private final ExecutorService pool = Executors.newCachedThreadPool();
        private final Map<String, ProxySession> sessions = new java.util.concurrent.ConcurrentHashMap<>();
        private ServerSocket serverSocket;
        private volatile boolean running;

        void start() {
            try {
                serverSocket = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
                running = true;
                Thread thread = new Thread(this, "cinenova-stream-proxy");
                thread.setDaemon(true);
                thread.start();
            } catch (IOException ignored) {
                running = false;
            }
        }

        boolean isRunning() {
            return running && serverSocket != null;
        }

        /** Registra la sesión y devuelve http://127.0.0.1:<puerto>/live/<id>/master.m3u8 (o /video.mp4).
         *  El objetivo viaja tal cual: los parámetros ya codificados de /p/hls o
         *  /m/comx jamás se recodifican ni decodifican (solo el envoltorio u= del
         *  propio proxy se codifica en proxied() y se decodifica en queryParam()). */
        String registerProxyStream(String targetUrl, String referer, String origin,
                                  String userAgent, String cookie, String streamType) {
            return registerProxyStream(targetUrl, referer, origin, userAgent, cookie, streamType, null);
        }

        String registerProxyStream(String targetUrl, String referer, String origin,
                                  String userAgent, String cookie, String streamType,
                                  Map<String, String> extraHeaders) {
            if (serverSocket == null) return "";
            String url = targetUrl == null ? "" : targetUrl.trim();
            if (!url.startsWith("http://") && !url.startsWith("https://")) return "";
            ProxySession session = new ProxySession();
            session.targetUrl = url;
            session.referer = referer == null ? "" : referer.trim();
            session.origin = origin == null ? "" : origin.trim();
            session.userAgent = userAgent == null ? "" : userAgent.trim();
            session.cookie = cookie == null ? "" : cookie.trim();
            session.streamType = "mp4".equalsIgnoreCase(streamType) ? "mp4" : "m3u8";
            session.extraHeaders = extraHeaders == null || extraHeaders.isEmpty()
                ? null : new java.util.LinkedHashMap<>(extraHeaders);
            String sessionId = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            sessions.put(sessionId, session);
            String name = "mp4".equals(session.streamType) ? "video.mp4" : "master.m3u8";
            return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/live/" + sessionId + "/" + name;
        }

        void stop() {
            running = false;
            sessions.clear();
            try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
            pool.shutdownNow();
        }

        @Override
        public void run() {
            while (running) {
                try {
                    final Socket socket = serverSocket.accept();
                    pool.execute(() -> handle(socket));
                } catch (IOException error) {
                    if (!running) break;
                }
            }
        }

        private String proxied(String sessionId, String absoluteUrl) {
            try {
                return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/live/" + sessionId
                    + "/seg?u=" + java.net.URLEncoder.encode(absoluteUrl, "UTF-8");
            } catch (Exception error) {
                return absoluteUrl;
            }
        }

        /** URL local /seg?u= para una URL absoluta dentro de una sesión ya registrada
         *  (la que usa la descarga para manifiestos Blob y segmentos auto-HLS). */
        String proxiedUrlFor(String localBase, String absoluteUrl) {
            try {
                Matcher matcher = Pattern.compile("/live/([0-9a-f]{6,32})/").matcher(localBase);
                if (serverSocket == null || absoluteUrl == null || absoluteUrl.isEmpty() || !matcher.find()) {
                    return "";
                }
                return proxied(matcher.group(1), absoluteUrl);
            } catch (Exception error) {
                return "";
            }
        }

        private String resolve(String base, String reference) {
            try { return new URL(new URL(base), reference).toString(); } catch (Exception error) { return reference; }
        }

        /** Reescribe variantes, pistas de audio, llaves EXT-X-KEY y segmentos hacia el proxy. */
        private String rewriteManifest(String manifest, String baseUrl, String sessionId) {
            StringBuilder out = new StringBuilder();
            Pattern uriAttr = Pattern.compile("URI=\"([^\"]+)\"");
            for (String raw : manifest.replace("\uFEFF", "").split("\\r?\\n")) {
                String line = raw.trim();
                if (line.isEmpty()) {
                    out.append('\n');
                } else if (line.startsWith("#")) {
                    Matcher matcher = uriAttr.matcher(line);
                    StringBuffer rewritten = new StringBuffer();
                    while (matcher.find()) {
                        String proxied = proxied(sessionId, resolve(baseUrl, matcher.group(1)));
                        matcher.appendReplacement(rewritten, Matcher.quoteReplacement("URI=\"" + proxied + "\""));
                    }
                    matcher.appendTail(rewritten);
                    out.append(rewritten).append('\n');
                } else {
                    out.append(proxied(sessionId, resolve(baseUrl, line))).append('\n');
                }
            }
            return out.toString();
        }

        private void handle(Socket socket) {
            try {
                socket.setSoTimeout(15000);
                BufferedReader reader = new BufferedReader(
                    new InputStreamReader(socket.getInputStream(), StandardCharsets.ISO_8859_1));
                String requestLine = reader.readLine();
                if (requestLine == null) return;
                if (requestLine.startsWith("OPTIONS ")) {
                    respond(socket, 204, "text/plain", new byte[0], null);
                    return;
                }
                String range = null;
                String line;
                while ((line = reader.readLine()) != null && !line.isEmpty()) {
                    if (line.toLowerCase(Locale.ROOT).startsWith("range:")) range = line.substring(6).trim();
                }
                String[] words = requestLine.split(" ");
                String path = words.length > 1 ? words[1] : "";
                String[] parts = path.split("/");
                boolean head = requestLine.startsWith("HEAD ");
                // Ruta servida: /live/<sessionId>/<nombre>?u=<url>
                if (parts.length < 4 || !"live".equals(parts[1])) {
                    respond(socket, 404, "text/plain", new byte[0], null);
                    return;
                }
                ProxySession session = sessions.get(parts[2]);
                if (session == null) {
                    respond(socket, 404, "text/plain", new byte[0], null);
                    return;
                }
                String target = queryParam(path, "u");
                if (target.isEmpty()) target = session.targetUrl;
                serveStream(socket, session, parts[2], target, range, head);
            } catch (Exception ignored) {
                try { respond(socket, 500, "text/plain", new byte[0], null); } catch (Exception inner) {}
            } finally {
                try { socket.getOutputStream().flush(); } catch (IOException ignored) {}
                try { socket.shutdownOutput(); } catch (IOException ignored) {}
                try { socket.close(); } catch (IOException ignored) {}
            }
        }

        private void serveStream(Socket socket, ProxySession session, String sessionId,
                                 String target, String range, boolean head) throws IOException {
            String lowerTarget = target.toLowerCase(Locale.ROOT);
            if (!lowerTarget.startsWith("http://") && !lowerTarget.startsWith("https://")) {
                respond(socket, 403, "text/plain", new byte[0], null);
                return;
            }
            HttpURLConnection link = null;
            // true cuando el cuerpo se leyó hasta EOF: la conexión TLS del CDN
            // vuelve al pool Keep-Alive del sistema, sin handshake nuevo por .ts.
            boolean keepAlive = false;
            try {
                // Redirecciones manuales: HttpURLConnection no cruza de https a http.
                URL current = new URL(target);
                int code = 0;
                for (int hop = 0; hop < 5; hop += 1) {
                    link = (HttpURLConnection) current.openConnection();
                    link.setConnectTimeout(10000);
                    link.setReadTimeout(12000);
                    link.setInstanceFollowRedirects(false);
                    link.setRequestMethod(head ? "HEAD" : "GET");
                    applyHeaders(link, session, range);
                    code = link.getResponseCode();
                    if (code == 301 || code == 302 || code == 307 || code == 308) {
                        String location = link.getHeaderField("Location");
                        URL next = location == null || location.isEmpty() ? null : new URL(current, location);
                        link.disconnect();
                        link = null;
                        if (next == null) {
                            respond(socket, 404, "text/plain", new byte[0], null);
                            return;
                        }
                        current = next;
                        continue;
                    }
                    break;
                }
                // Solo 200/206 sirven: cualquier otra respuesta corta la
                // conexión (finally la desconecta) para no dejar sockets
                // colgados en el pool Keep-Alive del proxy local.
                if (code != 200 && code != 206) {
                    respond(socket, code >= 400 ? code : 502, "text/plain", new byte[0], null);
                    return;
                }
                String type = link.getContentType() == null ? "" : link.getContentType();
                String lowerType = type.toLowerCase(Locale.ROOT);
                long length = link.getContentLengthLong();
                String contentRange = link.getHeaderField("Content-Range");
                int status = code == 206 ? 206 : 200;
                boolean maybeManifest = lowerType.contains("mpegurl") || lowerTarget.contains(".m3u8")
                    || (length >= 0 && length < 4L * 1024 * 1024
                        && (lowerType.startsWith("text/") || lowerType.contains("octet-stream") || lowerType.isEmpty())
                        && !lowerTarget.contains(".ts") && !lowerTarget.contains(".m4s")
                        && !lowerTarget.contains(".mp4"));
                if (maybeManifest && !head) {
                    java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
                    boolean complete = true;
                    try (InputStream input = link.getInputStream()) {
                        // Búfer de 32 KB: menos vueltas de lectura por manifiesto.
                        byte[] chunk = new byte[32768];
                        int read;
                        while ((read = input.read(chunk)) != -1) {
                            buffer.write(chunk, 0, read);
                            if (buffer.size() > 8 * 1024 * 1024) { complete = false; break; }
                        }
                    }
                    byte[] bytes = buffer.toByteArray();
                    String text = new String(bytes, StandardCharsets.UTF_8).replace("\uFEFF", "");
                    if (text.trim().startsWith("#EXTM3U")) {
                        String base = link.getURL() == null ? target : link.getURL().toString();
                        byte[] body = rewriteManifest(text, base, sessionId).getBytes(StandardCharsets.UTF_8);
                        // Cuerpo del CDN leído hasta EOF: conexión reutilizable.
                        if (complete) keepAlive = true;
                        respond(socket, 200, "application/vnd.apple.mpegurl", body, null);
                        return;
                    }
                    if (complete) keepAlive = true;
                    respond(socket, status, type.isEmpty() ? "application/octet-stream" : type, bytes, contentRange);
                    return;
                }
                writeHead(socket, status, type.isEmpty() ? "application/octet-stream" : type, length, contentRange);
                if (head) {
                    socket.getOutputStream().flush();
                    return;
                }
                BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream());
                try (InputStream input = link.getInputStream()) {
                    // Búfer de 32 KB: relay del segmento con menos llamadas al stack.
                    byte[] chunk = new byte[32768];
                    int read;
                    while ((read = input.read(chunk)) != -1) out.write(chunk, 0, read);
                } catch (IOException clientAborted) {
                    // Hls.js/<video> cerró el socket al abortar un salto: liberar conexión
                    // y ancho de banda al instante (disconnect() corre en el finally externo).
                    return;
                }
                out.flush();
                // Segmento relayado completo: la conexión TLS del CDN vuelve al
                // pool Keep-Alive, sin handshake nuevo en el próximo .ts.
                keepAlive = true;
            } finally {
                // Keep-Alive: sin disconnect() cuando el cuerpo se leyó hasta EOF
                // y se cerró; errores y abortes cortan la conexión.
                if (link != null && !keepAlive) link.disconnect();
            }
        }

        private void applyHeaders(HttpURLConnection link, ProxySession session, String range) {
            // UA limpio (sin "; wv"): el que trae la sesión, el real del WebView
            // (webUserAgent) si viene vacío y, de último respaldo, el fijo de la bóveda.
            String agent = session.userAgent == null ? "" : session.userAgent.trim();
            if (agent.isEmpty()) agent = webUserAgent == null ? "" : webUserAgent.trim();
            if (agent.isEmpty()) agent = VAULT_USER_AGENT;
            link.setRequestProperty("User-Agent", agent);
            if (session.referer != null && !session.referer.isEmpty()) link.setRequestProperty("Referer", session.referer);
            // Origin solo si el WebView lo envió realmente (Vimeos/VidHide
            // rechazan un Origin inventado de novapelis.com).
            String origin = session.origin == null ? "" : session.origin.trim();
            if (!origin.isEmpty()) link.setRequestProperty("Origin", origin);
            // Cabeceras adicionales capturadas del request real (p. ej.
            // x-xvs-playback de Vimeos, tokens de reproducción).
            Map<String, String> extras = session.extraHeaders;
            if (extras != null) {
                for (Map.Entry<String, String> entry : extras.entrySet()) {
                    String key = entry.getKey() == null ? "" : entry.getKey().trim();
                    String value = entry.getValue() == null ? "" : entry.getValue().trim();
                    if (key.isEmpty() || value.isEmpty()) continue;
                    String lowerKey = key.toLowerCase(Locale.ROOT);
                    if (lowerKey.equals("host") || lowerKey.equals("connection") || lowerKey.equals("content-length")
                        || lowerKey.equals("transfer-encoding") || lowerKey.equals("accept-encoding")
                        || lowerKey.equals("range") || lowerKey.equals("user-agent") || lowerKey.equals("referer")
                        || lowerKey.equals("origin") || lowerKey.equals("cookie")) continue;
                    try { link.setRequestProperty(key, value); } catch (Exception ignored) {}
                }
            }
            String cookie = session.cookie == null ? "" : session.cookie;
            if (cookie.isEmpty()) cookie = cookieForUrl(session.targetUrl);
            if (!cookie.isEmpty()) link.setRequestProperty("Cookie", cookie);
            if (range != null && !range.isEmpty()) link.setRequestProperty("Range", range);
            link.setRequestProperty("Accept", "*/*");
        }

        private String queryParam(String path, String name) {
            int at = path.indexOf('?');
            if (at < 0) return "";
            for (String pair : path.substring(at + 1).split("&")) {
                int eq = pair.indexOf('=');
                String key = eq >= 0 ? pair.substring(0, eq) : pair;
                if (!name.equals(key)) continue;
                try {
                    return java.net.URLDecoder.decode(eq >= 0 ? pair.substring(eq + 1) : "", "UTF-8");
                } catch (Exception error) {
                    return "";
                }
            }
            return "";
        }

        private void respond(Socket socket, int status, String contentType,
                             byte[] body, String contentRange) throws IOException {
            writeHead(socket, status, contentType, body.length, contentRange);
            if (body.length > 0) socket.getOutputStream().write(body);
            socket.getOutputStream().flush();
        }

        private void writeHead(Socket socket, int status, String contentType,
                               long length, String contentRange) throws IOException {
            String reason;
            if (status == 200) reason = "OK";
            else if (status == 206) reason = "Partial Content";
            else if (status == 204) reason = "No Content";
            else if (status == 403) reason = "Forbidden";
            else if (status == 404) reason = "Not Found";
            else if (status == 416) reason = "Range Not Satisfiable";
            else reason = "Error";
            StringBuilder head = new StringBuilder("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
                .append("Content-Type: ").append(contentType).append("\r\n")
                .append(length >= 0 ? "Content-Length: " + length + "\r\n" : "")
                .append("Accept-Ranges: bytes\r\n")
                .append("Access-Control-Allow-Origin: *\r\n")
                .append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                .append("Access-Control-Allow-Headers: *\r\n")
                .append("Cache-Control: no-store\r\n")
                .append("Connection: close\r\n");
            if (contentRange != null) head.append("Content-Range: ").append(contentRange).append("\r\n");
            head.append("\r\n");
            socket.getOutputStream().write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        }
    }

    /** URL real de un embed: .m3u8 (/master,/playlist,/manifest) o .mp4, nunca segmentos ni anuncios. */
    private boolean isEmbedStreamUrl(String url) {
        String value = url == null ? "" : url.trim().toLowerCase(Locale.ROOT);
        if (!value.startsWith("http://") && !value.startsWith("https://")) return false;
        if (value.contains("eltiopelis") || value.contains("test-videos.co.uk") || value.contains("/v1/stream/")) return false;
        Uri uri;
        try { uri = Uri.parse(value); } catch (Exception error) { return false; }
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if (isAdHost(host)) return false;
        String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
        if (path.endsWith(".ts") || path.endsWith(".m4s") || path.endsWith(".aac")) return false;
        if (path.endsWith(".js") || path.endsWith(".css") || path.endsWith(".png")
            || path.endsWith(".jpg") || path.endsWith(".jpeg") || path.endsWith(".gif")
            || path.endsWith(".svg") || path.endsWith(".woff") || path.endsWith(".woff2")
            || path.endsWith(".vtt") || path.endsWith(".html")) return false;
        // Dood: MP4 final sin extensión, firmado con token + expiry en la query.
        if (value.contains("token=") && value.contains("expiry=")) return true;
        return path.endsWith(".m3u8") || path.endsWith(".mp4")
            || path.contains("/master") || path.contains("/playlist") || path.contains("/manifest")
            || path.contains("/hls/") || path.contains("/hls2/");
    }

    /**
     * Extractor silencioso de embeds (TV y móvil): WebView oculto de 1280x720,
     * invisible (alpha 0), sin foco y colocado detrás del WebView principal, que
     * carga el embed con su Referer, repite el auto-clic en los botones de play
     * cada 900 ms y captura el primer stream real (.m3u8 o .mp4) por red o por
     * hook JS. Al capturarlo (o a los 10 s) destruye el WebView y avisa al principal.
     */
    private final class EmbedStreamExtractor {
        private static final long TIMEOUT_MS = 15000L;
        private final String requestId;
        private String embedUrl;
        private String refererUrl;
        private final AtomicBoolean finished = new AtomicBoolean(false);
        private final Handler timeoutHandler = new Handler(Looper.getMainLooper());
        private volatile WebView probe;
        // Modo bloqueante (descargas): latch pendiente y resultado capturado.
        private CountDownLatch syncLatch;
        private volatile ExtractedStream syncResult;

        EmbedStreamExtractor(String requestId, String embedUrl, String refererUrl) {
            this.requestId = requestId == null ? "" : requestId;
            this.embedUrl = embedUrl == null ? "" : embedUrl.trim();
            this.refererUrl = refererUrl == null ? "" : refererUrl.trim();
        }

        void start() {
            timeoutHandler.postDelayed(this::fail, TIMEOUT_MS);
            launchProbe();
        }

        /**
         * Extracción bloqueante para la cascada de descargas: exactamente la misma
         * extracción silenciosa del reproductor (WebView 1280x720 invisible detrás
         * del WebView principal, sin X-Requested-With, sigilo anti-bot, hooks JS
         * y toque nativo), esperando con CountDownLatch hasta timeoutMs. Al capturar el stream por
         * shouldInterceptRequest o el hook JS, registra la sesión en LocalStreamProxy
         * con las cabeceras exactas del request, destruye el WebView y devuelve
         * { localProxyUrl, streamType, ... } sin avisos a JS. null = sin stream.
         */
        ExtractedStream extractSync(String embedUrl, String refererUrl, long timeoutMs) {
            this.embedUrl = embedUrl == null ? "" : embedUrl.trim();
            this.refererUrl = refererUrl == null ? "" : refererUrl.trim();
            final CountDownLatch latch = new CountDownLatch(1);
            syncLatch = latch;
            long timeout = Math.max(3000L, timeoutMs);
            timeoutHandler.postDelayed(this::fail, timeout);
            launchProbe();
            try {
                latch.await(timeout + 2000L, TimeUnit.MILLISECONDS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            if (syncResult == null && finished.compareAndSet(false, true)) {
                timeoutHandler.removeCallbacksAndMessages(null);
                runOnUiThread(this::destroyProbe);
            }
            return syncResult;
        }

        /** Crea el WebView oculto en el hilo UI; común a start() y extractSync(). */
        private void launchProbe() {
            runOnUiThread(() -> {
                if (finished.get()) return;
                try {
                    WebView hidden = new WebView(MainActivity.this);
                    probe = hidden;
                    hidden.addJavascriptInterface(new EmbedProbeBridge(requestId, this), "CinenovaEmbedProbe");
                    WebSettings settings = hidden.getSettings();
                    settings.setJavaScriptEnabled(true);
                    settings.setDomStorageEnabled(true);
                    // VidHide/Streamwish exigen DOM y base de datos activos.
                    settings.setDatabaseEnabled(true);
                    settings.setMediaPlaybackRequiresUserGesture(false);
                    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                    settings.setUserAgentString(VAULT_USER_AGENT);
                    settings.setSupportMultipleWindows(false);
                    settings.setJavaScriptCanOpenWindowsAutomatically(false);
                    // El WebView oculto tampoco envía "X-Requested-With" a embeds externos.
                    if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                        try {
                            WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, APP_LOCAL_ORIGINS);
                        } catch (Exception ignored) {}
                    }
                    CookieManager.getInstance().setAcceptThirdPartyCookies(hidden, true);
                    // Tamaño de reproductor real (1280×720), invisible y sin foco,
                    // colocado detrás del WebView principal (índice 0): los servidores
                    // ya no lo bloquean por dimensiones 1×1 y nunca roba el foco del
                    // D-Pad de TV.
                    hidden.setVisibility(View.INVISIBLE);
                    hidden.setAlpha(0f);
                    hidden.setFocusable(false);
                    hidden.setFocusableInTouchMode(false);
                    hidden.setClickable(false);
                    hidden.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
                    ViewGroup root = findViewById(android.R.id.content);
                    root.addView(hidden, 0, new FrameLayout.LayoutParams(1280, 720));
                    hidden.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                            // Solo http(s): ningún intent:// del embed sale de la app.
                            String scheme = request.getUrl().getScheme() == null
                                ? "" : request.getUrl().getScheme().toLowerCase(Locale.ROOT);
                            return !"http".equals(scheme) && !"https".equals(scheme);
                        }

                        @Override
                        public void onPageStarted(WebView view, String url, Bitmap favicon) {
                            // Anti-bot (VidHide/Streamwish): webdriver oculto antes de
                            // que corra cualquier script del embed.
                            try { view.evaluateJavascript(STEALTH_JS, null); } catch (Exception ignored) {}
                            try { view.evaluateJavascript(embedProbeJs(), null); } catch (Exception ignored) {}
                            super.onPageStarted(view, url, favicon);
                        }

                        @Override
                        public void onPageFinished(WebView view, String url) {
                            try { view.evaluateJavascript(STEALTH_JS, null); } catch (Exception ignored) {}
                            try { view.evaluateJavascript(embedProbeJs(), null); } catch (Exception ignored) {}
                            // Toque táctil real en el centro (640,360) a los 1200 ms:
                            // activa reproductores lazy (Vimeos/VidHide/StreamWish)
                            // que solo piden el .m3u8 tras un gesto de Play nativo.
                            scheduleNativeTap(view, 1200L);
                            // Reinyección cada 1500 ms hasta 12000 ms: los embeds
                            // recrean iframes/hook al navegar capas internas.
                            for (long delay = 1500L; delay <= 12000L; delay += 1500L) {
                                view.postDelayed(() -> {
                                    if (finished.get()) return;
                                    try { view.evaluateJavascript(embedProbeJs(), null); } catch (Exception ignored) {}
                                }, delay);
                            }
                        }

                        @Override
                        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                            Uri uri = request.getUrl();
                            String hostName = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
                            // Banner flotante de proveedores y redes publicitarias: 0 bytes.
                            if (uri.toString().toLowerCase(Locale.ROOT).contains("eltiopelis")
                                || shouldBlockAdRequest(uri, hostName)) {
                                return new WebResourceResponse("text/plain", "UTF-8",
                                    new ByteArrayInputStream(new byte[0]));
                            }
                            if (isEmbedStreamUrl(uri.toString())) {
                                // Cabeceras exactas del request, sin alterarlas: Referer
                                // real (o URL actual del WebView tras redirecciones), Origin
                                // solo si el WebView lo envió, UA tal cual y cookies del
                                // stream + referer combinadas.
                                String streamUrl = uri.toString();
                                String referer = exactReferer(view, requestHeader(request, "Referer"));
                                if (referer.trim().isEmpty()) referer = embedUrl;
                                Map<String, String> extraHeaders = new java.util.LinkedHashMap<>();
                                Map<String, String> requestHeaders = request.getRequestHeaders();
                                if (requestHeaders != null) {
                                    for (Map.Entry<String, String> entry : requestHeaders.entrySet()) {
                                        if (entry.getKey() != null && entry.getValue() != null) {
                                            String key = entry.getKey();
                                            String lowerKey = key.toLowerCase(Locale.ROOT);
                                            if (lowerKey.equals("host") || lowerKey.equals("connection")
                                                || lowerKey.equals("content-length") || lowerKey.equals("accept-encoding")) continue;
                                            extraHeaders.put(key, entry.getValue());
                                        }
                                    }
                                }
                                deliver(streamUrl, referer, requestHeader(request, "Origin"),
                                    extractorUserAgent(view), "", extraHeaders);
                            }
                            return super.shouldInterceptRequest(view, request);
                        }
                    });
                    if (refererUrl == null || refererUrl.trim().isEmpty()) {
                        hidden.loadUrl(embedUrl, Collections.singletonMap("Referer", "https://novapelis.com/"));
                    } else {
                        hidden.loadUrl(embedUrl, Collections.singletonMap("Referer", refererUrl.trim()));
                    }
                } catch (Exception error) {
                    fail();
                }
            });
        }

        /** Entrega diferida desde el hook JS, tras dar prioridad a la intercepción de red con cabeceras. */
        void queueDeliverFromJs(String streamUrl, String finalReferer) {
            if (finished.get() || !isEmbedStreamUrl(streamUrl)) return;
            final String url = streamUrl;
            final String referer = finalReferer;
            timeoutHandler.postDelayed(() -> {
                if (finished.get()) return;
                deliver(url, referer, "", "", cookieForUrl(url), null);
            }, 650L);
        }

        /**
         * Entrega el primer stream válido ya envuelto en el proxy local: el WebView
         * reproduce http://127.0.0.1:<puerto>/live/... sin errores de CORS/Referer.
         */
        void deliver(String streamUrl, String finalReferer, String origin, String userAgent, String cookie,
                     Map<String, String> extraHeaders) {
            if (!isEmbedStreamUrl(streamUrl) || !finished.compareAndSet(false, true)) return;
            timeoutHandler.removeCallbacksAndMessages(null);
            String lower = streamUrl.toLowerCase(Locale.ROOT);
            boolean tokenMp4 = lower.contains("token=") && lower.contains("expiry=") && !lower.contains(".m3u8");
            String type = (lower.contains(".mp4") && !lower.contains(".m3u8")) || tokenMp4 ? "mp4" : "m3u8";
            String referer = finalReferer == null || finalReferer.trim().isEmpty() ? embedUrl : finalReferer.trim();
            // UA exacto del WebView extractor (sin recortar) y cookies del stream +
            // referer combinadas: la sesión del proxy queda idéntica a la del player.
            WebView view = probe;
            String exactAgent = view == null ? userAgent : extractorUserAgent(view);
            String exactCookie = combinedCookies(streamUrl, referer);
            String localUrl = registerProxyStreamUrl(streamUrl, referer, origin, exactAgent, exactCookie, type, extraHeaders);
            CountDownLatch latch = syncLatch;
            if (latch != null) {
                // Modo síncrono (descargas): entrega el stream ya registrado en el
                // proxy local con las cabeceras exactas, sin avisos a JS.
                ExtractedStream extracted = new ExtractedStream();
                extracted.targetUrl = streamUrl;
                extracted.localProxyUrl = localUrl;
                extracted.referer = referer;
                extracted.origin = origin == null ? "" : origin.trim();
                extracted.userAgent = exactAgent;
                extracted.cookie = exactCookie;
                extracted.streamType = type;
                syncResult = extracted;
                Log.d("CinenovaEmbed", "Stream capturado para descarga (" + type + "): " + streamUrl);
                runOnUiThread(this::destroyProbe);
                latch.countDown();
                return;
            }
            String delivered = localUrl.isEmpty() ? streamUrl : localUrl;
            Log.d("CinenovaEmbed", "Stream real capturado (" + type + ") para " + requestId + ": " + streamUrl);
            runOnUiThread(this::destroyProbe);
            notifyEmbedJs("window.__onCinenovaEmbedResolved&&window.__onCinenovaEmbedResolved("
                + JSONObject.quote(requestId) + "," + JSONObject.quote(delivered) + ","
                + JSONObject.quote(type) + "," + JSONObject.quote(referer) + ")");
        }

        /** Timeout sin stream: destruye el WebView y avisa a JS (player) o libera el latch (descarga). */
        void fail() {
            if (!finished.compareAndSet(false, true)) return;
            timeoutHandler.removeCallbacksAndMessages(null);
            CountDownLatch latch = syncLatch;
            if (latch != null) {
                Log.d("CinenovaEmbed", "Timeout sin stream para descarga " + requestId);
                runOnUiThread(this::destroyProbe);
                latch.countDown();
                return;
            }
            Log.d("CinenovaEmbed", "Timeout sin stream para " + requestId);
            runOnUiThread(this::destroyProbe);
            notifyEmbedJs("window.__onCinenovaEmbedFailed&&window.__onCinenovaEmbedFailed("
                + JSONObject.quote(requestId) + ")");
        }

        /** Limpieza al salir del reproductor o cambiar de servidor: sin callback a JS. */
        void cancel() {
            finished.set(true);
            timeoutHandler.removeCallbacksAndMessages(null);
            runOnUiThread(this::destroyProbe);
        }

        private void destroyProbe() {
            WebView hidden = probe;
            probe = null;
            if (hidden == null) return;
            try { hidden.stopLoading(); } catch (Exception ignored) {}
            try { hidden.loadUrl("about:blank"); } catch (Exception ignored) {}
            try {
                ViewParent parent = hidden.getParent();
                if (parent instanceof ViewGroup) ((ViewGroup) parent).removeView(hidden);
            } catch (Exception ignored) {}
            try { hidden.destroy(); } catch (Exception ignored) {}
        }

        /**
         * Hook completo: fetch/XHR/media.src/source.src, Blobs #EXTM3U de
         * URL.createObjectURL, propiedades file/src/source de jwplayer/Artplayer/
         * Plyr/videojs, ocultado de overlays transparentes y clic automático en
         * los botones centrales de play (funciona en window y sub-iframes).
         */
        private String embedProbeJs() {
            return "(function(){"
                + "var REQ=" + JSONObject.quote(requestId) + ";"
                + "function api(win){try{return win.CinenovaEmbedProbe||(win.top&&win.top.CinenovaEmbedProbe)||window.CinenovaEmbedProbe;}catch(e){try{return window.CinenovaEmbedProbe;}catch(e2){return null;}}}"
                + "function here(win){try{return win.location.href;}catch(e){return '';}}"
                + "function looks(u){try{u=String(u||'').toLowerCase();if(u.indexOf('http://')!==0&&u.indexOf('https://')!==0)return false;if(u.indexOf('eltiopelis')>=0)return false;var p=u.split('#')[0].split('?')[0];if(p.slice(-3)==='.ts'||p.slice(-4)==='.m4s'||p.slice(-4)==='.aac')return false;if(u.indexOf('token=')>=0&&u.indexOf('expiry=')>=0)return true;return p.indexOf('.m3u8')>=0||p.indexOf('.mp4')>=0||p.indexOf('/master')>=0||p.indexOf('/playlist')>=0||p.indexOf('/manifest')>=0||p.indexOf('/hls/')>=0||p.indexOf('/hls2/')>=0;}catch(e){return false;}}"
                + "function report(win,u){try{u=String(u||'');if(!looks(u))return;var a=api(win);if(a)a.reportStream(REQ,u,here(win));}catch(e){}}"
                + "function mute(win){try{var proto=win.HTMLMediaElement&&win.HTMLMediaElement.prototype;if(proto&&!proto.__cnEmbedMuted){var op=proto.play;proto.play=function(){try{this.muted=true;this.volume=0;}catch(e){}return op.apply(this,arguments);};proto.__cnEmbedMuted=true;}var nodes=win.document.querySelectorAll('video,audio');for(var i=0;i<nodes.length;i++){try{nodes[i].muted=true;nodes[i].volume=0;}catch(e){}}}catch(e){}}"
                + "function overlays(win){try{var doc=win.document;if(!doc)return;var vw=(win.innerWidth||(doc.documentElement&&doc.documentElement.clientWidth)||360),vh=(win.innerHeight||(doc.documentElement&&doc.documentElement.clientHeight)||640);var all=doc.querySelectorAll('div,section,aside');for(var i=0;i<all.length;i++){try{var el=all[i];if(!el.style||el.__cnOverlayOk)continue;if(el.querySelector&&el.querySelector('video'))continue;var z=0;try{z=parseInt(win.getComputedStyle(el).zIndex,10)||0;}catch(e){}if(z<100)continue;var r=el.getBoundingClientRect();if(r.width>vw*0.7&&r.height>vh*0.7){el.style.setProperty('pointer-events','none','important');var op=1;try{op=parseFloat(win.getComputedStyle(el).opacity);}catch(e){}if(op<0.06)el.style.setProperty('visibility','hidden','important');el.__cnOverlayOk=true;}}catch(e){}}}catch(e){}}"
                + "function players(win){try{var doc=win.document;if(!doc)return;if(typeof win.jwplayer==='function'){var ids=doc.querySelectorAll('[id]');for(var i=0;i<ids.length;i++){try{var pl=win.jwplayer(ids[i].id);if(!pl)continue;var f='';try{var it=pl.getPlaylistItem();if(it)f=it.file||(it.sources&&it.sources[0]?it.sources[0].file:'');}catch(e){}if(!f){try{var q=pl.getPlaylist();if(q&&q.length)f=q[0].file||(q[0].sources&&q[0].sources[0]?q[0].sources[0].file:'');}catch(e){}}if(f)report(win,f);}catch(e){}}}try{if(win.Artplayer&&win.Artplayer.instances){var ks=Object.keys(win.Artplayer.instances);for(var k=0;k<ks.length;k++){try{var a=win.Artplayer.instances[ks[k]];if(a&&a.option&&a.option.url)report(win,a.option.url);}catch(e){}}}}catch(e){}try{if(win.Plyr&&win.Plyr.players){var ps=Object.keys(win.Plyr.players);for(var p=0;p<ps.length;p++){try{var y=win.Plyr.players[ps[p]];if(!y)continue;if(y.url)report(win,y.url);var sc=y.source&&y.source.sources;if(sc&&sc.length&&sc[0].src)report(win,sc[0].src);}catch(e){}}}}catch(e){}try{if(typeof win.videojs==='function'){var vs=doc.querySelectorAll('video-js,video');for(var v=0;v<vs.length;v++){try{var pj=win.videojs(vs[v]);if(pj&&pj.cache_&&pj.cache_.sources){for(var s=0;s<pj.cache_.sources.length;s++){if(pj.cache_.sources[s]&&pj.cache_.sources[s].src)report(win,pj.cache_.sources[s].src);}}}catch(e){}}}}catch(e){}}catch(e){}}"
                + "function clickPlay(win){try{var doc=win.document;if(!doc)return;if(typeof win.jwplayer==='function'){try{var jp=win.jwplayer();if(jp&&jp.play)jp.play();}catch(e){}}var vids=doc.querySelectorAll('video');for(var v=0;v<vids.length;v++){try{var pr=vids[v].play();if(pr&&pr.catch)pr.catch(function(){});}catch(e){}}var now=Date.now();var sels=['#pbtn','.pbtn','.vjs-big-play-button','.jw-icon-display','.plyr__control--overlaid','[class*=\"play\" i]','video'];for(var s=0;s<sels.length;s++){var found=doc.querySelectorAll(sels[s]);for(var b=0;b<found.length;b++){var btn=found[b];if(btn.__cnEmbedClick&&now-btn.__cnEmbedClick<900)continue;btn.__cnEmbedClick=now;try{btn.click();}catch(e){}}}}catch(e){}}"
                + "function hook(win){try{if(!win||!win.document)return;mute(win);clickPlay(win);overlays(win);players(win);try{var vv=win.document.querySelectorAll('video');for(var q=0;q<vv.length;q++){try{var cu=vv[q].currentSrc||vv[q].src;if(cu)report(win,cu);}catch(e){}}}catch(e){}if(win.__cnEmbedHook===win.document)return;win.__cnEmbedHook=win.document;"
                + "var of=win.fetch;if(typeof of==='function'){win.fetch=function(){var u=arguments[0];try{u=typeof u==='string'?u:(u&&u.url)||String(u);}catch(e){}report(win,u);return of.apply(this,arguments);};}"
                + "var X=win.XMLHttpRequest;if(X&&X.prototype&&!X.prototype.__cnEmbedOpen){var oo=X.prototype.open;X.prototype.open=function(m,u){try{report(win,u);}catch(e){}return oo.apply(this,arguments);};X.prototype.__cnEmbedOpen=true;}"
                + "var ME=win.HTMLMediaElement&&win.HTMLMediaElement.prototype;if(ME&&!ME.__cnEmbedSrc){try{var d=Object.getOwnPropertyDescriptor(ME,'src');if(d&&d.set){Object.defineProperty(ME,'src',{configurable:true,get:function(){return d.get.call(this);},set:function(v){try{report(win,v);}catch(e){}return d.set.call(this,v);}});}}catch(e){}ME.__cnEmbedSrc=true;}"
                + "var SE=win.HTMLSourceElement&&win.HTMLSourceElement.prototype;if(SE&&!SE.__cnEmbedSrc){try{var sd=Object.getOwnPropertyDescriptor(SE,'src');if(sd&&sd.set){Object.defineProperty(SE,'src',{configurable:true,get:function(){return sd.get.call(this);},set:function(v){try{report(win,v);}catch(e){}return sd.set.call(this,v);}});}}catch(e){}SE.__cnEmbedSrc=true;}"
                + "var U=win.URL||win.webkitURL;if(U&&typeof U.createObjectURL==='function'&&!U.__cnEmbedBlob){try{var ou=U.createObjectURL;U.createObjectURL=function(obj){try{if(obj&&typeof obj.text==='function'){obj.text().then(function(t){try{var s=String(t||'');if(s.indexOf('#EXTM3U')===0){var ls=s.split(/\\r?\\n/);for(var i=0;i<ls.length;i++){var ln=ls[i].trim();if(ln&&ln.indexOf('#')!==0&&ln.indexOf('http')===0)report(win,ln);}}catch(e){}}).catch(function(){});}}catch(e){}return ou.apply(this,arguments);};U.__cnEmbedBlob=true;}catch(e){}}"
                + "}catch(e){}}"
                + "function walk(win){try{hook(win);var frames=win.document.querySelectorAll('iframe,frame');for(var i=0;i<frames.length;i++){try{walk(frames[i].contentWindow);}catch(e){}}}catch(e){}}"
                + "if(!window.__cnEmbedTimer)window.__cnEmbedTimer=setInterval(function(){walk(window);},500);walk(window);return true;})()";
        }
    }

    /** Puente JS del WebView oculto: recibe las URLs vistas por fetch/XHR/media.src/source.src. */
    private final class EmbedProbeBridge {
        private final String requestId;
        private volatile EmbedStreamExtractor extractor;

        EmbedProbeBridge(String requestId, EmbedStreamExtractor extractor) {
            this.requestId = requestId == null ? "" : requestId;
            this.extractor = extractor;
        }

        @JavascriptInterface
        public void reportStream(String reportedId, String streamUrl, String pageUrl) {
            EmbedStreamExtractor current = extractor;
            if (current == null || !requestId.equals(reportedId)) return;
            String referer = pageUrl == null ? "" : pageUrl.trim();
            String url = streamUrl == null ? "" : streamUrl.trim();
            // Diferido: deja que shouldInterceptRequest entregue el mismo .m3u8 con
            // sus cabeceras reales (x-xvs-playback de Vimeos). Si no hay intercepción
            // de red (p. ej. Dood), se entrega igual a los 650 ms.
            current.queueDeliverFromJs(url, referer);
        }
    }

    /** Arranca el extractor silencioso; avisa del fallo por JS si los datos no son usables. */
    private void startEmbedExtraction(String requestId, String embedUrl, String refererUrl) {
        final String id = requestId == null ? "" : requestId.trim();
        String url = embedUrl == null ? "" : embedUrl.trim();
        String lowerUrl = url.toLowerCase(Locale.ROOT);
        if (!id.matches("[A-Za-z0-9_-]{1,64}")
            || (!lowerUrl.startsWith("http://") && !lowerUrl.startsWith("https://"))) {
            notifyEmbedJs("window.__onCinenovaEmbedFailed&&window.__onCinenovaEmbedFailed("
                + JSONObject.quote(id) + ")");
            return;
        }
        cancelEmbedExtraction("");
        activeEmbedRequestId = id;
        EmbedStreamExtractor extractor = new EmbedStreamExtractor(id, url, refererUrl);
        activeEmbedExtractor = extractor;
        extractor.start();
        Log.d("CinenovaEmbed", "Extracción silenciosa iniciada (" + id + "): " + url);
    }

    /** requestId vacío = cancela el activo; nunca llama de vuelta a JS. */
    private void cancelEmbedExtraction(String requestId) {
        String id = requestId == null ? "" : requestId.trim();
        if (!id.isEmpty() && !id.equals(activeEmbedRequestId)) return;
        activeEmbedRequestId = "";
        EmbedStreamExtractor extractor = activeEmbedExtractor;
        activeEmbedExtractor = null;
        if (extractor != null) extractor.cancel();
    }

    private void notifyEmbedJs(String script) {
        runOnUiThread(() -> {
            try {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().evaluateJavascript(script, null);
                }
            } catch (Exception ignored) {}
        });
    }

    /** Toque nativo DOWN+UP en el centro (640,360) del WebView oculto de
     *  1280x720: activa reproductores que exigen un gesto táctil real además
     *  del clic por JavaScript. */
    private static void scheduleNativeTap(WebView view, long delayMs) {
        view.postDelayed(() -> {
            try {
                long now = SystemClock.uptimeMillis();
                MotionEvent down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, 640f, 360f, 0);
                view.dispatchTouchEvent(down);
                down.recycle();
                MotionEvent up = MotionEvent.obtain(now, now, MotionEvent.ACTION_UP, 640f, 360f, 0);
                view.dispatchTouchEvent(up);
                up.recycle();
            } catch (Exception ignored) {
                // El WebView pudo destruirse entre la programación y el toque.
            }
        }, delayMs);
    }

    /** Referer exacto del request; si vino vacío, la URL actual del WebView tras
     *  redirecciones (nunca una URL anterior desactualizada). */
    private static String exactReferer(WebView view, String requestReferer) {
        String referer = requestReferer == null ? "" : requestReferer.trim();
        if (!referer.isEmpty()) return referer;
        try {
            String current = view == null ? "" : view.getUrl();
            return current == null ? "" : current.trim();
        } catch (Exception error) {
            return "";
        }
    }

    /** User-Agent exacto del WebView extractor, tal cual está configurado (sin
     *  modificarlo ni recortarlo). */
    private static String extractorUserAgent(WebView view) {
        try {
            String agent = view.getSettings().getUserAgentString();
            return agent == null ? "" : agent;
        } catch (Exception error) {
            return "";
        }
    }

    /** Cookies combinadas (sin duplicados) que el WebView guardó para la URL del
     *  stream y para su referer: exactamente las que acompañan la reproducción. */
    private String combinedCookies(String streamUrl, String refererUrl) {
        return DownloadTask.mergedCookies(cookieForUrl(streamUrl), cookieForUrl(refererUrl));
    }

    /** Sigilo anti-bot (VidHide/Streamwish): oculta navigator.webdriver antes de
     *  que corran los scripts eval(function(p,a,c,k,e,d)...) del embed. */
    private static final String STEALTH_JS = "(function(){try{"
        + "Object.defineProperty(navigator,'webdriver',{configurable:true,get:()=>undefined});"
        + "}catch(e){}return true;})()";

    private String requestHeader(WebResourceRequest request, String name) {
        Map<String, String> headers = request.getRequestHeaders();
        if (headers == null) return "";
        String direct = headers.get(name);
        if (direct != null) return direct;
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (name.equalsIgnoreCase(entry.getKey())) return entry.getValue() == null ? "" : entry.getValue();
        }
        return "";
    }

    /** Cookies que el WebView tiene guardadas para una URL (embeds/CDN con sesión). */
    private String cookieForUrl(String url) {
        if (url == null || url.isEmpty()) return "";
        try {
            String stored = CookieManager.getInstance().getCookie(url);
            return stored == null ? "" : stored;
        } catch (Exception error) {
            return "";
        }
    }

    /** Envuelve un stream (directo o capturado de un embed) en el proxy local. */
    private String registerProxyStreamUrl(String targetUrl, String referer, String origin,
                                          String userAgent, String cookie, String streamType) {
        return registerProxyStreamUrl(targetUrl, referer, origin, userAgent, cookie, streamType, null);
    }

    private String registerProxyStreamUrl(String targetUrl, String referer, String origin,
                                          String userAgent, String cookie, String streamType,
                                          Map<String, String> extraHeaders) {
        LocalStreamProxy proxy = streamProxy;
        if (proxy == null || !proxy.isRunning()) return "";
        return proxy.registerProxyStream(targetUrl, referer, origin, userAgent, cookie, streamType, extraHeaders);
    }

    /** Registra un stream en LocalStreamProxy con sus cabeceras exactas; "" si es
     *  objetivo del propio gateway (esos viajan directos con x-api-key) o el proxy
     *  no está disponible. */
    private String proxyUrlFor(StreamInfo info) {
        if (info == null) return "";
        String target = info.url == null ? "" : info.url.trim();
        if (!target.startsWith("http://") && !target.startsWith("https://")) return "";
        String host = hostOf(target);
        boolean gatewayTarget = isVideoGatewayHost(host)
            || (info.gatewayUrl != null && !info.gatewayUrl.isEmpty()
                && host.equals(hostOf(info.gatewayUrl)));
        if (gatewayTarget) {
            Log.d("CinenovaVault", "Objetivo del gateway: descarga directa con x-api-key → " + target);
            return "";
        }
        String cookie = DownloadTask.mergedCookies(info.cookie, cookieForUrl(target), cookieForUrl(info.referer));
        String local = registerProxyStreamUrl(target, info.referer, info.origin,
            info.userAgent, cookie, info.streamType);
        if (!local.isEmpty()) {
            Log.d("CinenovaVault", "Sesión del proxy local registrada para descarga: " + target);
        }
        return local;
    }

    private static final int LOCAL_PROXY_VERSION = 3;
    private static final String VAULT_USER_AGENT = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static final long VAULT_MIN_FREE_BYTES = 500_000_000L;
    private static final long VAULT_DAY_MS = 24L * 60 * 60 * 1000;
    private static final int VAULT_NONCE_LENGTH = 12;

    private static void deleteRecursive(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteRecursive(child);
        if (!file.delete()) file.delete();
    }

    private static String readText(File file) throws IOException {
        StringBuilder text = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
            new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) text.append(line).append('\n');
        }
        return text.toString();
    }

    private static void writeText(File file, String text) throws IOException {
        File parent = file.getParentFile();
        if (parent != null) parent.mkdirs();
        try (OutputStreamWriter writer = new OutputStreamWriter(
            new FileOutputStream(file, false), StandardCharsets.UTF_8)) {
            writer.write(text);
        }
    }

    /** Cifrado por bloques con contador: permite descifrar rangos arbitrarios sin reescribir el archivo. */
    private static final class VaultCipher {
        private final Cipher aes;
        private final SecureRandom random = new SecureRandom();

        VaultCipher(Context context) {
            try {
                aes = Cipher.getInstance("AES/ECB/NoPadding");
                aes.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(deriveKey(context), "AES"));
            } catch (Exception error) {
                throw new IllegalStateException("No se pudo inicializar la bóveda", error);
            }
        }

        private static byte[] deriveKey(Context context) {
            StringBuilder seed = new StringBuilder("cinenova-vault-v1|").append(context.getPackageName());
            try {
                PackageInfo info = context.getPackageManager().getPackageInfo(
                    context.getPackageName(), PackageManager.GET_SIGNATURES);
                Signature[] signatures = info.signatures;
                if (signatures != null) {
                    for (Signature signature : signatures) {
                        MessageDigest digest = MessageDigest.getInstance("SHA-256");
                        seed.append(android.util.Base64.encodeToString(
                            digest.digest(signature.toByteArray()), android.util.Base64.NO_WRAP));
                    }
                }
            } catch (Exception ignored) {
                // Sin firma disponible: se usa únicamente el paquete como semilla.
            }
            try {
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] hash = digest.digest(seed.toString().getBytes(StandardCharsets.UTF_8));
                byte[] key = new byte[16];
                System.arraycopy(hash, 0, key, 0, key.length);
                return key;
            } catch (Exception ignored) {
                return "0123456789abcdef".getBytes(StandardCharsets.UTF_8);
            }
        }

        byte[] newNonce() {
            byte[] nonce = new byte[VAULT_NONCE_LENGTH];
            random.nextBytes(nonce);
            return nonce;
        }

        synchronized void writeHeader(File file, byte[] nonce) throws IOException {
            try (FileOutputStream out = new FileOutputStream(file, false)) {
                out.write(nonce);
            }
        }

        synchronized byte[] readNonce(File file) throws IOException {
            byte[] nonce = new byte[VAULT_NONCE_LENGTH];
            try (FileInputStream in = new FileInputStream(file)) {
                if (in.read(nonce) != VAULT_NONCE_LENGTH) throw new IOException("Encabezado inválido");
            }
            return nonce;
        }

        synchronized void writeEncrypted(File file, byte[] plain) throws IOException {
            byte[] nonce = newNonce();
            byte[] encoded = new byte[plain.length];
            crypt(plain, plain.length, encoded, 0, nonce);
            // Escritura atómica: un segmento a medio escribir no se toma como "ya descargado" al reanudar.
            File temp = new File(file.getParentFile(), file.getName() + ".part");
            try (FileOutputStream out = new FileOutputStream(temp, false)) {
                out.write(nonce);
                out.write(encoded);
                out.getFD().sync();
            }
            if (!temp.renameTo(file)) {
                file.delete();
                if (!temp.renameTo(file)) throw new IOException("No se pudo guardar " + file.getName());
            }
        }

        synchronized byte[] readAll(File file) throws IOException {
            long size = file.length() - VAULT_NONCE_LENGTH;
            return size <= 0 ? new byte[0] : decryptRange(file, 0, (int) size);
        }

        synchronized byte[] decryptRange(File file, long offset, int length) throws IOException {
            if (length <= 0 || offset < 0) return new byte[0];
            byte[] nonce = readNonce(file);
            long available = file.length() - VAULT_NONCE_LENGTH - offset;
            if (available <= 0) return new byte[0];
            int count = (int) Math.min(length, available);
            byte[] source = new byte[count];
            try (RandomAccessFile randomAccess = new RandomAccessFile(file, "r")) {
                randomAccess.seek(VAULT_NONCE_LENGTH + offset);
                randomAccess.readFully(source);
            }
            byte[] plain = new byte[count];
            crypt(source, count, plain, offset, nonce);
            return plain;
        }

        synchronized void crypt(byte[] input, int length, byte[] output, long plaintextOffset, byte[] nonce) {
            long blockIndex = plaintextOffset / 16;
            int skip = (int) (plaintextOffset % 16);
            byte[] counter = new byte[16];
            System.arraycopy(nonce, 0, counter, 0, Math.min(nonce.length, 12));
            int written = 0;
            while (written < length) {
                putInt(counter, 12, (int) blockIndex);
                blockIndex++;
                byte[] stream;
                try {
                    stream = aes.doFinal(counter);
                } catch (Exception error) {
                    throw new IllegalStateException(error);
                }
                int take = Math.min(16 - skip, length - written);
                for (int index = 0; index < take; index += 1) {
                    output[written + index] = (byte) (input[written + index] ^ stream[skip + index]);
                }
                written += take;
                skip = 0;
            }
        }

        private static void putInt(byte[] target, int offset, int value) {
            target[offset] = (byte) (value >>> 24);
            target[offset + 1] = (byte) (value >>> 16);
            target[offset + 2] = (byte) (value >>> 8);
            target[offset + 3] = (byte) value;
        }
    }

    private static final class DownloadRecord {
        String itemId;
        int tmdbId;
        String mediaType;
        int season;
        int episode;
        String title;
        String posterPath;
        String status;
        int progress;
        long bytesDownloaded;
        long totalBytes;
        long downloadedAt;
        long expiresAt;
        String streamType;
        String errorReason;
        // Proveedor/servidor que logró bajar segmentos: prioridad al reanudar/reintentar.
        String provider;

        JSONObject toJson() {
            JSONObject data = new JSONObject();
            try {
                data.put("itemId", itemId);
                data.put("tmdbId", tmdbId);
                data.put("mediaType", mediaType);
                data.put("season", season);
                data.put("episode", episode);
                data.put("title", title);
                data.put("posterPath", posterPath);
                data.put("status", status);
                data.put("progress", progress);
                data.put("bytesDownloaded", bytesDownloaded);
                data.put("totalBytes", totalBytes);
                data.put("downloadedAt", downloadedAt);
                data.put("expiresAt", expiresAt);
                data.put("streamType", streamType);
                data.put("errorReason", errorReason == null ? "" : errorReason);
                data.put("provider", provider == null ? "" : provider);
            } catch (Exception ignored) {
                // JSONObject nunca falla con valores primitivos.
            }
            return data;
        }
    }

    private static final class StreamInfo {
        String url;
        String referer;
        String origin;
        String userAgent;
        String cookie;
        String streamType;
        String manifestText;
        String segmentUrl;
        boolean autoSegments;
        // Candidatos /v1/sources que ya resolvió el reproductor (prefetch de web/app.js).
        String prefetchedSources;
        // Credenciales del gateway que usa la descarga: se guardan en source.json
        // para que retry/resume reconsulten /v1/sources con la misma clave y origen.
        String gatewayUrl;
        String gatewayKey;
        String appOrigin;
        // URL local de la sesión ya registrada en LocalStreamProxy por la cascada
        // (extractSync o candidatos hls/mp4): volátil por ejecución, nunca se
        // persiste en source.json porque el puerto no sobrevive al proceso.
        String proxyUrl;
        // Proveedor/servidor que entregó este stream (etiqueta de la cascada):
        // se guarda en source.json para priorizarlo al reanudar o reintentar.
        String provider;

        JSONObject toJson() {
            JSONObject data = new JSONObject();
            try {
                data.put("url", url);
                data.put("referer", referer == null ? "" : referer);
                data.put("origin", origin == null ? "" : origin);
                data.put("userAgent", userAgent == null ? "" : userAgent);
                data.put("cookie", cookie == null ? "" : cookie);
                data.put("streamType", streamType);
                data.put("manifestText", manifestText == null ? "" : manifestText);
                data.put("segmentUrl", segmentUrl == null ? "" : segmentUrl);
                data.put("autoSegments", autoSegments);
                data.put("prefetchedSources", prefetchedSources == null ? "" : prefetchedSources);
                data.put("gatewayUrl", gatewayUrl == null ? "" : gatewayUrl);
                data.put("gatewayKey", gatewayKey == null ? "" : gatewayKey);
                data.put("appOrigin", appOrigin == null ? "" : appOrigin);
                data.put("provider", provider == null ? "" : provider);
            } catch (Exception ignored) {
                // No hay valores problemáticos.
            }
            return data;
        }

        static StreamInfo fromJson(JSONObject data) {
            StreamInfo info = new StreamInfo();
            info.url = data.optString("url", "");
            info.referer = data.optString("referer", "");
            info.origin = data.optString("origin", "");
            info.userAgent = data.optString("userAgent", "");
            info.cookie = data.optString("cookie", "");
            info.streamType = data.optString("streamType", "mp4");
            info.manifestText = data.optString("manifestText", "");
            info.segmentUrl = data.optString("segmentUrl", "");
            info.autoSegments = data.optBoolean("autoSegments", false);
            info.prefetchedSources = data.optString("prefetchedSources", "");
            info.gatewayUrl = data.optString("gatewayUrl", "");
            info.gatewayKey = data.optString("gatewayKey", "");
            info.appOrigin = data.optString("appOrigin", "");
            info.provider = data.optString("provider", "");
            return info;
        }
    }

    /** Stream capturado por EmbedStreamExtractor.extractSync, ya registrado en el
     *  proxy local: la descarga baja por localProxyUrl con la sesión del reproductor. */
    private static final class ExtractedStream {
        String targetUrl = "";
        String localProxyUrl = "";
        String referer = "";
        String origin = "";
        String userAgent = "";
        String cookie = "";
        String streamType = "m3u8";
    }

    /** WebView oculto que captura el primer stream real; nunca reenvía los spots del Gateway. */
    private final class StreamExtractor {
        private final String itemId;
        private final String fallbackUrl;
        private final String fallbackUrl2;
        private volatile WebView activeProbe;
        private volatile CountDownLatch activeLatch;
        private volatile boolean detected;
        private final AtomicBoolean captured = new AtomicBoolean(false);
        private final long timeoutMs;
        private final boolean liveMode;
        private final Object jsBridge;
        private volatile StreamInfo delivered;

        StreamExtractor(String itemId, String fallbackUrl, String fallbackUrl2) {
            this(itemId, fallbackUrl, fallbackUrl2, 36000L, false, null);
        }

        /** liveMode: solo manifiestos .m3u8/.mp4 (nunca segmentos .ts sueltos) y timeout corto. */
        StreamExtractor(String itemId, String fallbackUrl, String fallbackUrl2,
                        long timeoutMs, boolean liveMode, Object jsBridge) {
            this.itemId = itemId == null ? "" : itemId;
            this.fallbackUrl = fallbackUrl == null ? "" : fallbackUrl;
            this.fallbackUrl2 = fallbackUrl2 == null ? "" : fallbackUrl2;
            this.timeoutMs = Math.max(3000L, timeoutMs);
            this.liveMode = liveMode;
            this.jsBridge = jsBridge;
        }

        /** Entrega un stream detectado por el puente JS y destruye el WebView oculto de inmediato. */
        void deliver(StreamInfo info) {
            if (info == null || !captured.compareAndSet(false, true)) return;
            detected = true;
            delivered = info;
            destroyActiveProbe();
        }

        void markDetected() {
            detected = true;
            captured.set(true);
        }

        /** Puente JS: detecta manifests Blob, MP4 y HLS incluso en iframes del mismo origen. */
        private String detectionJs() {
            return "(function(){"
                + "var ITEM=" + JSONObject.quote(itemId) + ";"
                + "function text(v){return String(v||'').toLowerCase();}"
                + "function isM3u8(v){return String(v||'').trim().indexOf('#EXTM3U')===0;}"
                + "function isMediaType(v){v=text(v);return v.indexOf('mpegurl')>=0||v.indexOf('video/mp4')>=0;}"
                + "function skip(u){u=text(u);return !u||u.indexOf('blob:')===0||u.indexOf('data:')===0||u.indexOf('test-videos.co.uk')>=0||u.indexOf('/v1/stream/segment')>=0;}"
                + "function api(win){try{return win.CinenovaVault||(win.top&&win.top.CinenovaVault)||window.CinenovaVault;}catch(e){try{return window.CinenovaVault;}catch(e2){return null;}}}"
                + "function here(win){try{return win.location.href;}catch(e){return location.href;}}"
                + "function reportStream(win,u){try{var a=api(win);if(a&&!skip(u))a.reportDetectedStream(ITEM,String(u),here(win));}catch(e){}}"
                + "function reportManifest(win,t,u){try{var s=String(t||'');var b=String(u||here(win));if(!isM3u8(s)||skip(b))return;var a=api(win);if(a)a.reportDetectedManifest(ITEM,s,b,String((win.navigator&&win.navigator.userAgent)||navigator.userAgent||''));}catch(e){}}"
                + "function maybeText(win,u,ct,res){var lower=text(u),type=text(ct),len=0;try{len=Number(res.headers.get('content-length'))||0;}catch(e){}if(lower.indexOf('.mp4')>=0||lower.indexOf('.webm')>=0||type.indexOf('video/')>=0||type.indexOf('image/')>=0)return;if(lower.indexOf('.m3u8')>=0||lower.indexOf('playlist')>=0||lower.indexOf('master')>=0||lower.indexOf('manifest')>=0||lower.indexOf('index-')>=0||lower.indexOf('.txt')>=0||type.indexOf('text/plain')>=0||type.indexOf('octet-stream')>=0||!ct||(len>0&&len<1048576)){try{res.clone().text().then(function(body){if(isM3u8(body))reportManifest(win,body,u);}).catch(function(){});}catch(e){}}}"
                + "function silence(win){try{var doc=win.document;if(!doc)return;var proto=win.HTMLMediaElement&&win.HTMLMediaElement.prototype;if(proto&&!proto.__cnVaultMutedPlay){var originalPlay=proto.play;proto.play=function(){try{this.muted=true;this.volume=0;}catch(e){}return originalPlay.apply(this,arguments);};proto.__cnVaultMutedPlay=true;}var nodes=doc.querySelectorAll('video,audio');for(var i=0;i<nodes.length;i++){try{var el=nodes[i];el.muted=true;el.volume=0;el.removeAttribute('autoplay');el.style.visibility='hidden';}catch(e){}}}catch(e){}}"
                + "function autoPlay(win){try{var doc=win.document;if(!doc)return;var vids=doc.querySelectorAll('video');for(var v=0;v<vids.length;v++){try{var pr=vids[v].play();if(pr&&pr.catch)pr.catch(function(){});}catch(e){}}var sels=['#pbtn','.pbtn','.vjs-big-play-button','.jw-icon-display','.plyr__control--overlaid','[class*=\"play\" i]','[data-play]','button[aria-label*=\"Play\" i]'];for(var i=0;i<sels.length;i++){var buttons=doc.querySelectorAll(sels[i]);for(var j=0;j<buttons.length;j++){var button=buttons[j];if(button.__cnAutoClicked)continue;button.__cnAutoClicked=true;try{button.click();}catch(e){}}}}catch(e){}}"
                + "function overlays(win){try{var doc=win.document;if(!doc)return;var vw=(win.innerWidth||(doc.documentElement&&doc.documentElement.clientWidth)||360),vh=(win.innerHeight||(doc.documentElement&&doc.documentElement.clientHeight)||640);var all=doc.querySelectorAll('div,section,aside');for(var i=0;i<all.length;i++){try{var el=all[i];if(!el.style||el.__cnVaultOverlayOk)continue;if(el.querySelector&&el.querySelector('video'))continue;var z=0;try{z=parseInt(win.getComputedStyle(el).zIndex,10)||0;}catch(e){}if(z<100)continue;var r=el.getBoundingClientRect();if(r.width>vw*0.7&&r.height>vh*0.7){el.style.setProperty('pointer-events','none','important');var op=1;try{op=parseFloat(win.getComputedStyle(el).opacity);}catch(e){}if(op<0.06)el.style.setProperty('visibility','hidden','important');el.__cnVaultOverlayOk=true;}}catch(e){}}}catch(e){}}"
                + "function players(win){try{var doc=win.document;if(!doc)return;if(typeof win.jwplayer==='function'){var ids=doc.querySelectorAll('[id]');for(var i=0;i<ids.length;i++){try{var pl=win.jwplayer(ids[i].id);if(!pl)continue;var f='';try{var it=pl.getPlaylistItem();if(it)f=it.file||(it.sources&&it.sources[0]?it.sources[0].file:'');}catch(e){}if(!f){try{var q=pl.getPlaylist();if(q&&q.length)f=q[0].file||(q[0].sources&&q[0].sources[0]?q[0].sources[0].file:'');}catch(e){}}if(f)reportStream(win,f);}catch(e){}}}try{if(win.Artplayer&&win.Artplayer.instances){var ks=Object.keys(win.Artplayer.instances);for(var k=0;k<ks.length;k++){try{var a=win.Artplayer.instances[ks[k]];if(a&&a.option&&a.option.url)reportStream(win,a.option.url);}catch(e){}}}}catch(e){}try{if(win.Plyr&&win.Plyr.players){var ps=Object.keys(win.Plyr.players);for(var p=0;p<ps.length;p++){try{var y=win.Plyr.players[ps[p]];if(!y)continue;if(y.url)reportStream(win,y.url);var sc=y.source&&y.source.sources;if(sc&&sc.length&&sc[0].src)reportStream(win,sc[0].src);}catch(e){}}}}catch(e){}try{if(typeof win.videojs==='function'){var vs=doc.querySelectorAll('video-js,video');for(var v=0;v<vs.length;v++){try{var pj=win.videojs(vs[v]);if(pj&&pj.cache_&&pj.cache_.sources){for(var s=0;s<pj.cache_.sources.length;s++){if(pj.cache_.sources[s]&&pj.cache_.sources[s].src)reportStream(win,pj.cache_.sources[s].src);}}}catch(e){}}}}catch(e){}}catch(e){}}"
                + "function hookWindow(win){try{if(!win)return;if(win.__cnVaultHook&&win.__cnVaultDoc===win.document){silence(win);autoPlay(win);overlays(win);players(win);return;}win.__cnVaultHook=true;win.__cnVaultDoc=win.document;"
                + "var of=win.fetch;if(typeof of==='function'){win.fetch=function(){var args=arguments;var u=args[0];try{u=typeof u==='string'?u:(u&&u.url)||String(u);}catch(e){}var pending=of.apply(this,args);if(!pending||typeof pending.then!=='function')return pending;return pending.then(function(res){try{var ct=res.headers&&res.headers.get?res.headers.get('content-type'):'';if(isMediaType(ct))reportStream(win,u);else maybeText(win,u,ct,res);}catch(e){}return res;});};}"
                + "var OX=win.XMLHttpRequest;if(OX&&OX.prototype){var oo=OX.prototype.open,os=OX.prototype.send;OX.prototype.open=function(m,u){this.__cnUrl=u;return oo.apply(this,arguments);};OX.prototype.send=function(){var xhr=this;try{xhr.addEventListener('load',function(){try{var ct=xhr.getResponseHeader('content-type')||'';var u=xhr.responseURL||xhr.__cnUrl||'';if(isMediaType(ct)){reportStream(win,u);}else{var lower=text(u),type=text(ct);if(lower.indexOf('.mp4')<0&&lower.indexOf('.webm')<0&&type.indexOf('video/')<0&&type.indexOf('image/')<0&&(lower.indexOf('.m3u8')>=0||lower.indexOf('playlist')>=0||lower.indexOf('master')>=0||lower.indexOf('manifest')>=0||lower.indexOf('index-')>=0||lower.indexOf('.txt')>=0||type.indexOf('text/plain')>=0||type.indexOf('octet-stream')>=0||!ct)){var body='';try{if(xhr.responseType===''||xhr.responseType==='text')body=xhr.responseText||'';}catch(e){}if(isM3u8(body))reportManifest(win,body,u);}}}catch(e){}});}catch(e){}return os.apply(this,arguments);};}"
                + "var U=win.URL;if(U&&typeof U.createObjectURL==='function'){var ou=U.createObjectURL;U.createObjectURL=function(obj){try{if(obj&&typeof obj.text==='function'){obj.text().then(function(t){reportManifest(win,t,here(win));}).catch(function(){});}}catch(e){}return ou.apply(this,arguments);};}"
                + "silence(win);autoPlay(win);overlays(win);players(win);}catch(e){}}"
                + "function installAt(win){try{hookWindow(win);var doc=win.document;var frames=doc.querySelectorAll('iframe,frame');for(var i=0;i<frames.length;i++){try{installAt(frames[i].contentWindow);}catch(e){}}}catch(e){}}"
                + "if(!window.__cnVaultTimer)window.__cnVaultTimer=setInterval(function(){installAt(window);},500);installAt(window);return true;})()";
        }

        /** Un golpe por página: oculta overlays transparentes, clica los botones de
         *  play conocidos y reproduce el <video> (silenciado). */
        private static final String AUTOPLAY_JS = "(function(){"
            + "try{var vw=(window.innerWidth||360),vh=(window.innerHeight||640);var all=document.querySelectorAll('div,section,aside');"
            + "for(var i=0;i<all.length;i++){try{var el=all[i];if(!el.style||(el.querySelector&&el.querySelector('video')))continue;"
            + "var z=0;try{z=parseInt(getComputedStyle(el).zIndex,10)||0;}catch(e){}if(z<100)continue;var r=el.getBoundingClientRect();"
            + "if(r.width>vw*0.7&&r.height>vh*0.7){el.style.setProperty('pointer-events','none','important');"
            + "var op=1;try{op=parseFloat(getComputedStyle(el).opacity);}catch(e){}if(op<0.06)el.style.setProperty('visibility','hidden','important');}}catch(e){}}}catch(e){}"
            + "var sels=['#pbtn','.pbtn','.play-btn','[data-play]','.vjs-big-play-button','.jw-display-icon-container','.jw-icon-display','.plyr__control--overlaid','[class*=\"play\" i]'];"
            + "for(var i=0;i<sels.length;i++){try{var bs=document.querySelectorAll(sels[i]);for(var j=0;j<bs.length;j++){try{bs[j].click();}catch(e){}}}catch(e){}}"
            + "var v=document.querySelector('video');if(v){try{v.muted=true;var p=v.play();if(p&&p.catch)p.catch(function(){});}catch(e){}}"
            + "var mid=document.elementFromPoint((window.innerWidth||2)/2,(window.innerHeight||2)/2);"
            + "if(mid){try{mid.click();}catch(e){}}return true;})()";

        StreamInfo extract(String embedUrl) {
            return extract(embedUrl, "");
        }

        /** extract(url, refererUrl): carga el embed con el Referer que trae el candidato. */
        StreamInfo extract(String embedUrl, String refererUrl) {
            if (embedUrl == null || embedUrl.isEmpty()) return null;
            Log.d("CinenovaVault", "Extractor iniciado para " + itemId + ": " + embedUrl);
            final WebView[] probeHolder = new WebView[1];
            final boolean[] destroyed = new boolean[1];
            final StreamInfo[] found = new StreamInfo[1];
            final CountDownLatch latch = new CountDownLatch(1);
            activeLatch = latch;
            final Handler timeoutHandler = new Handler(Looper.getMainLooper());
            final Runnable timeoutRunnable = () -> {
                if (captured.get() || destroyed[0]) return;
                destroyed[0] = true;
                Log.d("CinenovaVault", "Timeout de " + (timeoutMs / 1000) + " s sin media para " + itemId);
                runOnUiThread(() -> destroyProbe(probeHolder[0]));
                latch.countDown();
            };
            timeoutHandler.postDelayed(timeoutRunnable, timeoutMs);
            runOnUiThread(() -> {
                try {
                    WebView probe = new WebView(MainActivity.this);
                    probeHolder[0] = probe;
                    activeProbe = probe;
                    Object probeBridge = jsBridge != null ? jsBridge : vault;
                    if (probeBridge != null) probe.addJavascriptInterface(probeBridge, "CinenovaVault");
                    WebSettings settings = probe.getSettings();
                    settings.setJavaScriptEnabled(true);
                    settings.setDomStorageEnabled(true);
                    // VidHide/Streamwish exigen DOM y base de datos activos.
                    settings.setDatabaseEnabled(true);
                    settings.setMediaPlaybackRequiresUserGesture(false);
                    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                    settings.setUserAgentString(VAULT_USER_AGENT);
                    settings.setSupportMultipleWindows(false);
                    settings.setJavaScriptCanOpenWindowsAutomatically(false);
                    // El WebView oculto tampoco debe enviar "X-Requested-With" a embeds externos.
                    if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                        try {
                            WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, APP_LOCAL_ORIGINS);
                        } catch (Exception ignored) {}
                    }
                    CookieManager.getInstance().setAcceptThirdPartyCookies(probe, true);
                    // Mismo tratamiento que el extractor del reproductor: tamaño móvil
                    // real (360×640) casi transparente y sin foco, para que los
                    // reproductores embebidos no oculten Play por tamaño 0x0/1x1.
                    probe.setVisibility(View.VISIBLE);
                    probe.setAlpha(0.01f);
                    probe.setFocusable(false);
                    probe.setClickable(false);
                    probe.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
                    ViewGroup root = findViewById(android.R.id.content);
                    root.addView(probe, new FrameLayout.LayoutParams(360, 640));
                    probe.postDelayed(() -> {
                        if (destroyed[0] || detected || fallbackUrl.isEmpty()) return;
                        Log.d("CinenovaVault", "Sin media a los 12 s; probando tukiplay: " + fallbackUrl);
                        try { probe.loadUrl(fallbackUrl); } catch (Exception error) {
                            Log.d("CinenovaVault", "Fallback tukiplay falló: " + error.getMessage());
                        }
                    }, 12000L);
                    probe.postDelayed(() -> {
                        if (destroyed[0] || detected || fallbackUrl2.isEmpty()) return;
                        Log.d("CinenovaVault", "Sin media a los 24 s; probando 2embed: " + fallbackUrl2);
                        try { probe.loadUrl(fallbackUrl2); } catch (Exception error) {
                            Log.d("CinenovaVault", "Fallback 2embed falló: " + error.getMessage());
                        }
                    }, 24000L);
                    final Runnable autoplay = () -> {
                        if (destroyed[0]) return;
                        try { probe.evaluateJavascript(AUTOPLAY_JS, null); } catch (Exception ignored) {}
                        // Toque nativo real en (180,320): algunos embeds exigen 1-2
                        // clics previos más un gesto táctil para activar el reproductor.
                        try {
                            long now = SystemClock.uptimeMillis();
                            MotionEvent down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, 180f, 320f, 0);
                            probe.dispatchTouchEvent(down);
                            down.recycle();
                            MotionEvent up = MotionEvent.obtain(now, now, MotionEvent.ACTION_UP, 180f, 320f, 0);
                            probe.dispatchTouchEvent(up);
                            up.recycle();
                        } catch (Exception ignored) {}
                    };
                    probe.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                            return shouldBlockNavigation(request);
                        }

                        @Override
                        public void onPageStarted(WebView view, String url, Bitmap favicon) {
                            Log.d("CinenovaVault", "Extractor cargando: " + url);
                            // Anti-bot (VidHide/Streamwish): webdriver oculto antes de
                            // que corran los scripts del embed.
                            try { view.evaluateJavascript(STEALTH_JS, null); } catch (Exception ignored) {}
                            try { view.evaluateJavascript(detectionJs(), null); } catch (Exception ignored) {}
                            super.onPageStarted(view, url, favicon);
                        }

                        @Override
                        public void onPageFinished(WebView view, String url) {
                            Log.d("CinenovaVault", "Extractor listo: " + url);
                            try { view.evaluateJavascript(STEALTH_JS, null); } catch (Exception ignored) {}
                            try { view.evaluateJavascript(detectionJs(), null); } catch (Exception ignored) {}
                            // 3 toques nativos (180,320) a los 1000/2600/4800 ms.
                            view.postDelayed(autoplay, 1000L);
                            view.postDelayed(autoplay, 2600L);
                            view.postDelayed(autoplay, 4800L);
                            // Reinyección de hooks cada 1500 ms hasta 12000 ms.
                            for (long delay = 1500L; delay <= 12000L; delay += 1500L) {
                                view.postDelayed(() -> {
                                    if (destroyed[0] || detected) return;
                                    try { view.evaluateJavascript(detectionJs(), null); } catch (Exception ignored) {}
                                }, delay);
                            }
                        }

                        @Override
                        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                            Uri uri = request.getUrl();
                            String hostName = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
                            if (shouldBlockAdRequest(uri, hostName)) {
                                return new WebResourceResponse("text/plain", "UTF-8",
                                    new ByteArrayInputStream(new byte[0]));
                            }
                            Map<String, String> headers = request.getRequestHeaders();
                            if (isRealStream(uri, headers)) {
                                capture(view, uri, headers, destroyed, found, latch);
                                return super.shouldInterceptRequest(view, request);
                            }
                            if (!liveMode && isVideoSegment(uri, headers)) {
                                captureSegment(view, uri, headers, destroyed, found, latch);
                                return super.shouldInterceptRequest(view, request);
                            }
                            WebResourceResponse response = super.shouldInterceptRequest(view, request);
                            if (response != null && isVideoMime(response.getMimeType())) {
                                capture(view, uri, headers, destroyed, found, latch);
                            }
                            return response;
                        }
                    });
                    if (refererUrl == null || refererUrl.trim().isEmpty()) probe.loadUrl(embedUrl);
                    else probe.loadUrl(embedUrl, Collections.singletonMap("Referer", refererUrl.trim()));
                } catch (Exception ignored) {
                    latch.countDown();
                }
            });
            try {
                if (!latch.await(timeoutMs + 2000L, TimeUnit.MILLISECONDS)) {
                    Log.d("CinenovaVault", "Timeout de respaldo de extracción para " + itemId);
                    runOnUiThread(() -> destroyProbe(probeHolder[0]));
                    return null;
                }
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                runOnUiThread(() -> destroyProbe(probeHolder[0]));
                return null;
            } finally {
                activeLatch = null;
            }
            return found[0] != null ? found[0] : delivered;
        }

        void destroyActiveProbe() {
            WebView probe = activeProbe;
            activeProbe = null;
            if (probe != null) runOnUiThread(() -> destroyProbe(probe));
            CountDownLatch latch = activeLatch;
            if (latch != null) latch.countDown();
        }

        private void capture(WebView view, Uri uri, Map<String, String> headers,
                             boolean[] destroyed, StreamInfo[] found, CountDownLatch latch) {
            if (destroyed[0] || !captured.compareAndSet(false, true)) return;
            detected = true;
            Log.d("CinenovaVault", "Stream HTTP detectado: " + uri);
            StreamInfo info = new StreamInfo();
            info.url = uri.toString();
            // Cabeceras exactas sin alterar: Referer del request (o URL actual del
            // WebView tras redirecciones), Origin solo si se envió, UA tal cual del
            // WebView y cookies del request + CookieManager (stream y referer).
            info.referer = exactReferer(view, header(headers, "Referer"));
            info.origin = header(headers, "Origin");
            info.userAgent = extractorUserAgent(view);
            info.cookie = DownloadTask.mergedCookies(header(headers, "Cookie"),
                cookieForUrl(info.url), cookieForUrl(info.referer));
            String url = info.url.toLowerCase(Locale.ROOT);
            info.streamType = url.contains(".mp4") && !url.contains(".m3u8") ? "mp4" : "m3u8";
            found[0] = info;
            destroyed[0] = true;
            latch.countDown();
            runOnUiThread(() -> destroyProbe(view));
        }

        private boolean isExcludedMediaUrl(String url) {
            return url.contains("test-videos.co.uk") || url.contains("/v1/stream/")
                || url.contains("doubleclick") || url.contains("googlesyndication")
                || url.endsWith(".js") || url.endsWith(".css") || url.endsWith(".png")
                || url.endsWith(".jpg") || url.endsWith(".jpeg") || url.endsWith(".woff")
                || url.endsWith(".woff2") || url.endsWith(".vtt") || url.endsWith(".html");
        }

        private boolean isVideoSegment(Uri uri, Map<String, String> headers) {
            String url = uri.toString().toLowerCase(Locale.ROOT);
            if (isExcludedMediaUrl(url)) return false;
            boolean namedSegment = url.contains(".ts") || url.contains(".m4s") || url.contains(".aac")
                || url.contains("/seg-") || url.contains("/chunk-") || url.contains("/frag-");
            if (namedSegment) return true;
            String accept = header(headers, "Accept").toLowerCase(Locale.ROOT);
            return accept.contains("video/") || accept.contains("application/octet-stream");
        }

        private void captureSegment(WebView view, Uri uri, Map<String, String> headers,
                                    boolean[] destroyed, StreamInfo[] found, CountDownLatch latch) {
            if (destroyed[0] || captured.get()) return;
            if (!probeSegment(uri.toString(), headers)) return;
            if (!captured.compareAndSet(false, true)) return;
            detected = true;
            Log.d("CinenovaVault", "Auto-HLS: primer segmento válido " + uri);
            StreamInfo info = new StreamInfo();
            info.url = uri.toString();
            info.segmentUrl = uri.toString();
            info.autoSegments = true;
            // Mismas cabeceras exactas que capture(): nada inventado ni recortado.
            info.referer = exactReferer(view, header(headers, "Referer"));
            info.origin = header(headers, "Origin");
            info.userAgent = extractorUserAgent(view);
            info.cookie = DownloadTask.mergedCookies(header(headers, "Cookie"),
                cookieForUrl(info.url), cookieForUrl(info.referer));
            info.streamType = "m3u8";
            found[0] = info;
            destroyed[0] = true;
            latch.countDown();
            runOnUiThread(() -> destroyProbe(view));
        }

        private boolean probeSegment(String url, Map<String, String> headers) {
            HttpURLConnection link = null;
            try {
                link = (HttpURLConnection) new URL(url).openConnection();
                link.setConnectTimeout(8000);
                link.setReadTimeout(8000);
                link.setInstanceFollowRedirects(true);
                String referer = header(headers, "Referer");
                String agent = header(headers, "User-Agent");
                String cookie = header(headers, "Cookie");
                if (!referer.isEmpty()) link.setRequestProperty("Referer", referer);
                if (!agent.isEmpty()) link.setRequestProperty("User-Agent", agent);
                else link.setRequestProperty("User-Agent", VAULT_USER_AGENT);
                if (!cookie.isEmpty()) link.setRequestProperty("Cookie", cookie);
                link.setRequestProperty("Range", "bytes=0-1");
                link.setRequestProperty("Accept", "*/*");
                int code = link.getResponseCode();
                if (code != 200 && code != 206) return false;
                String type = link.getContentType() == null ? "" : link.getContentType().toLowerCase(Locale.ROOT);
                boolean media = type.contains("video/") || type.contains("octet-stream")
                    || type.contains("mpegurl") || type.isEmpty();
                long total = link.getContentLengthLong();
                String contentRange = link.getHeaderField("Content-Range");
                if (contentRange != null && contentRange.contains("/")) {
                    try { total = Long.parseLong(contentRange.substring(contentRange.lastIndexOf('/') + 1)); } catch (Exception ignored) {}
                }
                return media && total > 100 * 1024;
            } catch (Exception ignored) {
                return false;
            } finally {
                if (link != null) link.disconnect();
            }
        }

        private boolean isRealStream(Uri uri, Map<String, String> headers) {
            String url = uri.toString().toLowerCase(Locale.ROOT);
            if (isExcludedMediaUrl(url)) return false;
            if (liveMode) {
                String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
                if (path.endsWith(".ts") || path.endsWith(".m4s") || path.endsWith(".aac")) return false;
                String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
                if (isAdHost(host)) return false;
                return url.contains(".m3u8") || url.contains(".mp4")
                    || isVideoMime(header(headers, "Accept"));
            }
            boolean indexManifest = url.contains("index-")
                && !url.endsWith(".html");
            boolean media = url.contains(".m3u8") || url.contains(".mp4") || url.contains(".mkv")
                || url.contains(".webm") || url.contains("/master") || url.contains("/manifest")
                || url.contains("/playlist") || url.contains("/hls/") || url.contains("master.txt") || indexManifest;
            if (!media) {
                String accept = header(headers, "Accept").toLowerCase(Locale.ROOT);
                media = isVideoMime(accept);
            }
            return media;
        }

        private boolean isVideoMime(String value) {
            String mime = value == null ? "" : value.toLowerCase(Locale.ROOT);
            return mime.contains("application/vnd.apple.mpegurl")
                || mime.contains("application/x-mpegurl")
                || mime.contains("video/mp4");
        }

        private String header(Map<String, String> headers, String name) {
            if (headers == null) return "";
            String direct = headers.get(name);
            if (direct != null) return direct;
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if (name.equalsIgnoreCase(entry.getKey())) {
                    return entry.getValue() == null ? "" : entry.getValue();
                }
            }
            return "";
        }

        private void destroyProbe(WebView probe) {
            if (probe == null) return;
            if (activeProbe == probe) activeProbe = null;
            try { probe.stopLoading(); } catch (Exception ignored) {}
            try { probe.loadUrl("about:blank"); } catch (Exception ignored) {}
            try {
                ViewParent parent = probe.getParent();
                if (parent instanceof ViewGroup) ((ViewGroup) parent).removeView(probe);
            } catch (Exception ignored) {}
            try { probe.destroy(); } catch (Exception ignored) {}
        }
    }

    /** Servidor loopback: descifra al vuelo y soporta Range para buscar dentro del video. */
    private final class LocalVaultServer implements Runnable {
        private final File vaultDir;
        private final VaultCipher cipher;
        private final CinenovaVault vault;
        private final String token = UUID.randomUUID().toString().replace("-", "");
        private final ExecutorService pool = Executors.newCachedThreadPool();
        private ServerSocket serverSocket;
        private volatile boolean running;
        private final Map<String, StreamInfo> liveSessions = new java.util.concurrent.ConcurrentHashMap<>();

        LocalVaultServer(File vaultDir, VaultCipher cipher, CinenovaVault vault) {
            this.vaultDir = vaultDir;
            this.cipher = cipher;
            this.vault = vault;
        }

        void start() {
            try {
                serverSocket = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
                running = true;
                Thread thread = new Thread(this, "cinenova-vault-http");
                thread.setDaemon(true);
                thread.start();
            } catch (IOException ignored) {
                running = false;
            }
        }

        String urlFor(String itemId) {
            if (serverSocket == null) return "";
            return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/" + token + "/" + itemId + "/stream";
        }

        boolean isRunning() {
            return running && serverSocket != null;
        }

        /** Registra un stream en vivo y devuelve su URL local (proxy con Referer/Origin/UA del embed). */
        String registerLive(StreamInfo info) {
            if (serverSocket == null || info == null) return "";
            String sessionId = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            liveSessions.clear(); // una sola reproducción en vivo a la vez
            liveSessions.put(sessionId, info);
            boolean manifestOnly = info.manifestText != null && !info.manifestText.isEmpty();
            if (manifestOnly) return liveBase(sessionId) + "/index.m3u8";
            return liveProxyUrl(sessionId, info.url);
        }

        private String liveBase(String sessionId) {
            return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/" + token + "/live/" + sessionId;
        }

        private String liveProxyUrl(String sessionId, String absoluteUrl) {
            String lower = absoluteUrl.toLowerCase(Locale.ROOT);
            String name = lower.contains(".m3u8") ? "index.m3u8" : lower.contains(".mp4") ? "media.mp4" : "media";
            try {
                return liveBase(sessionId) + "/" + name + "?u=" + java.net.URLEncoder.encode(absoluteUrl, "UTF-8");
            } catch (Exception error) {
                return "";
            }
        }

        void stop() {
            running = false;
            try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
            pool.shutdownNow();
        }

        @Override
        public void run() {
            while (running) {
                try {
                    final Socket socket = serverSocket.accept();
                    pool.execute(() -> handle(socket));
                } catch (IOException error) {
                    if (!running) break;
                }
            }
        }

        private void handle(Socket socket) {
            try {
                socket.setSoTimeout(10000);
                BufferedReader reader = new BufferedReader(
                    new InputStreamReader(socket.getInputStream(), StandardCharsets.ISO_8859_1));
                String requestLine = reader.readLine();
                if (requestLine == null) return;
                if (requestLine.startsWith("OPTIONS ")) {
                    respond(socket, 204, "text/plain", new byte[0], null);
                    return;
                }
                String range = null;
                String line;
                while ((line = reader.readLine()) != null && !line.isEmpty()) {
                    if (line.toLowerCase(Locale.ROOT).startsWith("range:")) {
                        range = line.substring(6).trim();
                    }
                }
                String[] words = requestLine.split(" ");
                String path = words.length > 1 ? words[1] : "";
                String[] parts = path.split("/");
                boolean head = requestLine.startsWith("HEAD ");
                if (parts.length < 4 || !token.equals(parts[1])) {
                    respond(socket, 404, "text/plain", new byte[0], null);
                    return;
                }
                if ("live".equals(parts[2])) {
                    serveLive(socket, path, parts[3], range, head);
                    return;
                }
                String itemId = parts[2];
                if (!itemId.matches("[A-Za-z0-9_-]+")) {
                    respond(socket, 403, "text/plain", new byte[0], null);
                    return;
                }
                File itemDir = new File(vaultDir, itemId);
                String tail = parts[3];
                if ("stream".equals(tail) && parts.length == 4) {
                    serveMain(socket, itemId, itemDir, range, head);
                } else if ("seg".equals(tail) && parts.length == 5 && parts[4].matches("seg_[0-9]+\\.ts")) {
                    serveEncrypted(socket, new File(itemDir, parts[4] + ".cnv"), "video/mp2t", range, head);
                } else if ("key".equals(tail) && parts.length == 4) {
                    serveEncrypted(socket, new File(itemDir, "key.bin.cnv"), "application/octet-stream", range, head);
                } else if ("map".equals(tail) && parts.length == 4) {
                    serveEncrypted(socket, new File(itemDir, "map.bin.cnv"), "application/octet-stream", range, head);
                } else {
                    respond(socket, 404, "text/plain", new byte[0], null);
                }
            } catch (Exception ignored) {
                try { respond(socket, 500, "text/plain", new byte[0], null); } catch (Exception inner) {}
            } finally {
                try { socket.getOutputStream().flush(); } catch (IOException ignored) {}
                try { socket.shutdownOutput(); } catch (IOException ignored) {}
                try { socket.close(); } catch (IOException ignored) {}
            }
        }

        private String queryParam(String path, String name) {
            int at = path.indexOf('?');
            if (at < 0) return "";
            for (String pair : path.substring(at + 1).split("&")) {
                int eq = pair.indexOf('=');
                String key = eq >= 0 ? pair.substring(0, eq) : pair;
                if (!name.equals(key)) continue;
                try {
                    return java.net.URLDecoder.decode(eq >= 0 ? pair.substring(eq + 1) : "", "UTF-8");
                } catch (Exception error) {
                    return "";
                }
            }
            return "";
        }

        private String resolveLive(String base, String reference) {
            try { return new URL(new URL(base), reference).toString(); } catch (Exception error) { return reference; }
        }

        private String rewriteLiveManifest(String manifest, String baseUrl, String sessionId) {
            StringBuilder out = new StringBuilder();
            Pattern uriAttr = Pattern.compile("URI=\"([^\"]+)\"");
            for (String raw : manifest.replace("\uFEFF", "").split("\\r?\\n")) {
                String line = raw.trim();
                if (line.isEmpty()) {
                    out.append('\n');
                } else if (line.startsWith("#")) {
                    Matcher matcher = uriAttr.matcher(line);
                    StringBuffer rewritten = new StringBuffer();
                    while (matcher.find()) {
                        String proxied = liveProxyUrl(sessionId, resolveLive(baseUrl, matcher.group(1)));
                        matcher.appendReplacement(rewritten, Matcher.quoteReplacement("URI=\"" + proxied + "\""));
                    }
                    matcher.appendTail(rewritten);
                    out.append(rewritten).append('\n');
                } else {
                    out.append(liveProxyUrl(sessionId, resolveLive(baseUrl, line))).append('\n');
                }
            }
            return out.toString();
        }

        /** Proxy del stream en vivo: reenvía Referer/Origin/UA/Cookie y reescribe los manifiestos HLS. */
        private void serveLive(Socket socket, String path, String rawSession, String range, boolean head) throws IOException {
            int queryAt = rawSession.indexOf('?');
            String sessionId = queryAt >= 0 ? rawSession.substring(0, queryAt) : rawSession;
            StreamInfo info = liveSessions.get(sessionId);
            if (info == null) {
                respond(socket, 404, "text/plain", new byte[0], null);
                return;
            }
            String target = queryParam(path, "u");
            if (target.isEmpty()) {
                if (info.manifestText != null && !info.manifestText.isEmpty()) {
                    byte[] body = rewriteLiveManifest(info.manifestText, info.url, sessionId).getBytes(StandardCharsets.UTF_8);
                    writeHead(socket, 200, "application/vnd.apple.mpegurl", body.length, null);
                    if (!head) socket.getOutputStream().write(body);
                    socket.getOutputStream().flush();
                    return;
                }
                target = info.url == null ? "" : info.url;
            }
            String lowerTarget = target.toLowerCase(Locale.ROOT);
            if (!lowerTarget.startsWith("http://") && !lowerTarget.startsWith("https://")) {
                respond(socket, 403, "text/plain", new byte[0], null);
                return;
            }
            HttpURLConnection link = null;
            try {
                link = (HttpURLConnection) new URL(target).openConnection();
                link.setConnectTimeout(15000);
                link.setReadTimeout(20000);
                link.setInstanceFollowRedirects(true);
                link.setRequestMethod(head ? "HEAD" : "GET");
                link.setRequestProperty("User-Agent",
                    info.userAgent == null || info.userAgent.isEmpty() ? VAULT_USER_AGENT : info.userAgent);
                if (info.referer != null && !info.referer.isEmpty()) link.setRequestProperty("Referer", info.referer);
                if (info.origin != null && !info.origin.isEmpty()) link.setRequestProperty("Origin", info.origin);
                String cookie = info.cookie == null ? "" : info.cookie;
                if (cookie.isEmpty()) {
                    try {
                        String stored = CookieManager.getInstance().getCookie(target);
                        if (stored != null) cookie = stored;
                    } catch (Exception ignored) {}
                }
                if (!cookie.isEmpty()) link.setRequestProperty("Cookie", cookie);
                if (range != null && !range.isEmpty()) link.setRequestProperty("Range", range);
                link.setRequestProperty("Accept", "*/*");
                int code = link.getResponseCode();
                if (code >= 400) {
                    respond(socket, code, "text/plain", new byte[0], null);
                    return;
                }
                String type = link.getContentType() == null ? "" : link.getContentType();
                String lowerType = type.toLowerCase(Locale.ROOT);
                long length = link.getContentLengthLong();
                int status = code == 206 ? 206 : 200;
                String contentRange = link.getHeaderField("Content-Range");
                boolean maybeManifest = lowerType.contains("mpegurl") || lowerTarget.contains(".m3u8")
                    || (length >= 0 && length < 4L * 1024 * 1024
                        && (lowerType.startsWith("text/") || lowerType.contains("octet-stream") || lowerType.isEmpty())
                        && !lowerTarget.contains(".ts") && !lowerTarget.contains(".mp4"));
                if (maybeManifest && !head) {
                    java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
                    try (InputStream input = link.getInputStream()) {
                        byte[] chunk = new byte[16384];
                        int read;
                        while ((read = input.read(chunk)) != -1) {
                            buffer.write(chunk, 0, read);
                            if (buffer.size() > 8 * 1024 * 1024) break;
                        }
                    }
                    byte[] bytes = buffer.toByteArray();
                    String text = new String(bytes, StandardCharsets.UTF_8).replace("\uFEFF", "");
                    if (text.trim().startsWith("#EXTM3U")) {
                        String base = link.getURL() == null ? target : link.getURL().toString();
                        byte[] body = rewriteLiveManifest(text, base, sessionId).getBytes(StandardCharsets.UTF_8);
                        writeHead(socket, 200, "application/vnd.apple.mpegurl", body.length, null);
                        socket.getOutputStream().write(body);
                    } else {
                        writeHead(socket, status, type.isEmpty() ? "application/octet-stream" : type, bytes.length, contentRange);
                        socket.getOutputStream().write(bytes);
                    }
                    socket.getOutputStream().flush();
                    return;
                }
                writeHead(socket, status, type.isEmpty() ? "application/octet-stream" : type, length, contentRange);
                if (head) {
                    socket.getOutputStream().flush();
                    return;
                }
                BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream());
                try (InputStream input = link.getInputStream()) {
                    byte[] chunk = new byte[65536];
                    int read;
                    while ((read = input.read(chunk)) != -1) out.write(chunk, 0, read);
                }
                out.flush();
            } finally {
                if (link != null) link.disconnect();
            }
        }

        private void serveMain(Socket socket, String itemId, File itemDir,
                               String range, boolean head) throws IOException {
            DownloadRecord record = vault.findRecord(itemId);
            if (record == null || !"ready".equals(record.status)
                || System.currentTimeMillis() >= record.expiresAt) {
                respond(socket, 403, "text/plain", new byte[0], null);
                return;
            }
            if ("m3u8".equals(record.streamType)) {
                File playlistFile = new File(itemDir, "index.m3u8.cnv");
                if (!playlistFile.exists()) {
                    respond(socket, 404, "text/plain", new byte[0], null);
                    return;
                }
                String streamBase = urlFor(itemId);
                // El playlist vive en .../<item>/stream; sus relativas (key/seg/map)
                // deben colgar de .../<item>/, no de .../<item>/stream/.
                String base = streamBase.endsWith("/stream")
                    ? streamBase.substring(0, streamBase.length() - "/stream".length())
                    : streamBase;
                StringBuilder playlist = new StringBuilder();
                for (String raw : new String(cipher.readAll(playlistFile), StandardCharsets.UTF_8).split("\\r?\\n")) {
                    String entry = raw.trim();
                    if (entry.isEmpty()) continue;
                    if (entry.startsWith("#EXT-X-KEY")) {
                        playlist.append(entry.replaceAll("URI=\"[^\"]*\"",
                            "URI=\"" + Matcher.quoteReplacement(base + "/key") + "\"")).append('\n');
                    } else if (entry.startsWith("#")) {
                        playlist.append(entry).append('\n');
                    } else {
                        String cleanName = entry;
                        int slash = cleanName.lastIndexOf('/');
                        if (slash >= 0) cleanName = cleanName.substring(slash + 1);
                        int query = cleanName.indexOf('?');
                        if (query >= 0) cleanName = cleanName.substring(0, query);
                        int fragment = cleanName.indexOf('#');
                        if (fragment >= 0) cleanName = cleanName.substring(0, fragment);
                        if (cleanName.matches("seg_[0-9]+\\.ts")) {
                            playlist.append(base).append("/seg/").append(cleanName).append('\n');
                        }
                    }
                }
                byte[] body = head ? new byte[0] : playlist.toString().getBytes(StandardCharsets.UTF_8);
                respond(socket, 200, "application/vnd.apple.mpegurl", body, null);
                return;
            }
            serveEncrypted(socket, new File(itemDir, "media.cnv"), "video/mp4", range, head);
        }

        private void serveEncrypted(Socket socket, File file, String contentType,
                                    String range, boolean head) throws IOException {
            if (!file.exists()) {
                respond(socket, 404, "text/plain", new byte[0], null);
                return;
            }
            long total = file.length() - VAULT_NONCE_LENGTH;
            if (total <= 0) {
                respond(socket, 404, "text/plain", new byte[0], null);
                return;
            }
            long start = 0;
            long end = total - 1;
            boolean partial = false;
            if (range != null && range.toLowerCase(Locale.ROOT).startsWith("bytes=")) {
                String spec = range.substring(6).trim();
                int dash = spec.indexOf('-');
                if (dash >= 0) {
                    try {
                        if (dash > 0) start = Long.parseLong(spec.substring(0, dash).trim());
                        if (dash + 1 < spec.length()) end = Long.parseLong(spec.substring(dash + 1).trim());
                        partial = true;
                    } catch (NumberFormatException ignored) {
                        partial = false;
                    }
                }
            }
            if (start < 0 || start >= total) {
                respond(socket, 416, "text/plain", new byte[0], "bytes */" + total);
                return;
            }
            if (end < start || end >= total) end = total - 1;
            long length = end - start + 1;
            writeHead(socket, partial ? 206 : 200, contentType, length,
                partial ? "bytes " + start + "-" + end + "/" + total : null);
            if (head) return;
            // Sin try-with-resources: cerrar el stream cerraría el socket antes de shutdownOutput().
            BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream());
            {
                long position = start;
                while (position <= end) {
                    int chunk = (int) Math.min(262144L, end - position + 1);
                    byte[] plain = cipher.decryptRange(file, position, chunk);
                    if (plain.length == 0) break;
                    out.write(plain);
                    position += plain.length;
                }
                out.flush();
            }
        }

        private void respond(Socket socket, int status, String contentType,
                             byte[] body, String contentRange) throws IOException {
            writeHead(socket, status, contentType, body.length, contentRange);
            if (body.length > 0) socket.getOutputStream().write(body);
            socket.getOutputStream().flush();
        }

        private void writeHead(Socket socket, int status, String contentType,
                               long length, String contentRange) throws IOException {
            String reason;
            if (status == 200) reason = "OK";
            else if (status == 206) reason = "Partial Content";
            else if (status == 403) reason = "Forbidden";
            else if (status == 204) reason = "No Content";
            else if (status == 404) reason = "Not Found";
            else if (status == 416) reason = "Range Not Satisfiable";
            else reason = "Error";
            StringBuilder head = new StringBuilder("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
                .append("Content-Type: ").append(contentType).append("\r\n")
                .append(length >= 0 ? "Content-Length: " + length + "\r\n" : "")
                .append("Accept-Ranges: bytes\r\n")
                .append("Access-Control-Allow-Origin: *\r\n")
                .append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                .append("Access-Control-Allow-Headers: Range\r\n")
                .append("Cache-Control: no-store\r\n")
                .append("Connection: close\r\n");
            if (contentRange != null) head.append("Content-Range: ").append(contentRange).append("\r\n");
            head.append("\r\n");
            socket.getOutputStream().write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        }
    }

    /** Bóveda privada, índice persistente y control de descargas expuesto al WebView. */
    private final class CinenovaVault {
        private final File vaultDir = new File(getFilesDir(), "vault");
        private final File indexFile = new File(vaultDir, "index.json");
        private final VaultCipher cipher = new VaultCipher(MainActivity.this);
        private final ExecutorService executor = Executors.newCachedThreadPool();
        private final Map<String, DownloadTask> tasks = new HashMap<>();
        private final Set<String> startedItems = new HashSet<>();
        private final PowerManager.WakeLock wakeLock;
        private JSONObject index = new JSONObject();
        private LocalVaultServer server;
        private long lastProgressEmit;

        CinenovaVault() {
            // Keep-Alive del stack HTTP: las descargas reutilizan la conexión
            // TLS con el CDN entre segmentos, sin handshake nuevo por cada .ts.
            System.setProperty("http.keepAlive", "true");
            System.setProperty("http.maxConnections", "8");
            PowerManager manager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wakeLock = manager == null ? null
                : manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cinenova:vault");
            if (wakeLock != null) wakeLock.setReferenceCounted(false);
            if (!vaultDir.exists()) vaultDir.mkdirs();
            loadIndex();
            server = new LocalVaultServer(vaultDir, cipher, this);
            server.start();
        }

        private synchronized void loadIndex() {
            index = new JSONObject();
            try {
                if (indexFile.exists()) index = new JSONObject(readText(indexFile));
            } catch (Exception ignored) {
                index = new JSONObject();
            }
            items();
        }

        private synchronized JSONArray items() {
            JSONArray array = index.optJSONArray("items");
            if (array == null) {
                array = new JSONArray();
                try { index.put("items", array); } catch (Exception ignored) {}
            }
            return array;
        }

        private synchronized void saveIndex() {
            try { writeText(indexFile, index.toString()); } catch (IOException ignored) {}
        }

        private synchronized List<DownloadRecord> records() {
            JSONArray array = items();
            List<DownloadRecord> result = new ArrayList<>();
            for (int position = 0; position < array.length(); position += 1) {
                JSONObject data = array.optJSONObject(position);
                if (data != null) result.add(recordFrom(data));
            }
            return result;
        }

        private DownloadRecord recordFrom(JSONObject data) {
            DownloadRecord record = new DownloadRecord();
            record.itemId = data.optString("itemId", "");
            record.tmdbId = data.optInt("tmdbId", 0);
            record.mediaType = data.optString("mediaType", "movie");
            record.season = data.optInt("season", 0);
            record.episode = data.optInt("episode", 0);
            record.title = data.optString("title", "");
            record.posterPath = data.optString("posterPath", "");
            record.status = data.optString("status", "paused");
            record.progress = data.optInt("progress", 0);
            record.bytesDownloaded = data.optLong("bytesDownloaded", 0);
            record.totalBytes = data.optLong("totalBytes", 0);
            record.downloadedAt = data.optLong("downloadedAt", 0);
            record.expiresAt = data.optLong("expiresAt", 0);
            record.streamType = data.optString("streamType", "mp4");
            record.errorReason = data.optString("errorReason", "");
            record.provider = data.optString("provider", "");
            return record;
        }

        synchronized DownloadRecord findRecord(String itemId) {
            for (DownloadRecord record : records()) {
                if (record.itemId.equals(itemId)) return record;
            }
            return null;
        }

        synchronized void syncRecord(DownloadRecord record) {
            JSONArray array = items();
            for (int position = 0; position < array.length(); position += 1) {
                JSONObject data = array.optJSONObject(position);
                if (data != null && record.itemId.equals(data.optString("itemId"))) {
                    try { array.put(position, record.toJson()); } catch (Exception ignored) {}
                    saveIndex();
                    return;
                }
            }
        }

        void reconcileOnStartup() {
            JSONArray array = items();
            JSONArray kept = new JSONArray();
            Set<String> ids = new HashSet<>();
            for (int position = 0; position < array.length(); position += 1) {
                JSONObject data = array.optJSONObject(position);
                if (data == null) continue;
                DownloadRecord record = recordFrom(data);
                if (record.itemId.isEmpty()) continue;
                if ("downloading".equals(record.status)) record.status = "paused";
                if (!hasPhysicalFiles(record, new File(vaultDir, record.itemId))) continue;
                kept.put(record.toJson());
                ids.add(record.itemId);
            }
            try { index.put("items", kept); } catch (Exception ignored) {}
            File[] children = vaultDir.listFiles();
            if (children != null) {
                for (File child : children) {
                    if (child.isDirectory() && !ids.contains(child.getName())) deleteRecursive(child);
                }
            }
            saveIndex();
        }

        private boolean hasPhysicalFiles(DownloadRecord record, File directory) {
            if ("m3u8".equals(record.streamType)) {
                if (!new File(directory, "index.m3u8.cnv").exists()) return false;
                File[] files = directory.listFiles();
                if (files == null) return false;
                for (File file : files) {
                    if (file.getName().endsWith(".ts.cnv")) return true;
                }
                return false;
            }
            return new File(directory, "media.cnv").exists()
                || new File(directory, "media.cnv.part").exists();
        }

        @JavascriptInterface
        public boolean isMobileDownloadsSupported() {
            return !detectTelevisionDevice();
        }

        @JavascriptInterface
        public String getStorageInfo() {
            JSONObject data = new JSONObject();
            try {
                StatFs stats = new StatFs(getFilesDir().getPath());
                data.put("freeBytes", stats.getAvailableBytes());
                data.put("vaultUsedBytes", vaultUsedBytes(vaultDir));
            } catch (Exception ignored) {}
            return data.toString();
        }

        private long vaultUsedBytes(File directory) {
            long total = 0;
            File[] files = directory.listFiles();
            if (files != null) {
                for (File file : files) {
                    total += file.isDirectory() ? vaultUsedBytes(file) : file.length();
                }
            }
            return total;
        }

        @JavascriptInterface
        public String listDownloads() {
            JSONArray array = items();
            boolean changed = false;
            long now = System.currentTimeMillis();
            for (int position = 0; position < array.length(); position += 1) {
                JSONObject data = array.optJSONObject(position);
                if (data == null) continue;
                DownloadRecord record = recordFrom(data);
                if ("ready".equals(record.status) && record.expiresAt <= now) {
                    record.status = "expired";
                    try { array.put(position, record.toJson()); } catch (Exception ignored) {}
                    changed = true;
                }
            }
            if (changed) saveIndex();
            return array.toString();
        }

        /** Recibe el stream detectado por el WebView oculto y arranca la descarga con Referer. */
        @JavascriptInterface
        public void reportDetectedStream(String itemId, String streamUrl, String pageUrl) {
            if (itemId == null || itemId.isEmpty()) return;
            String url = streamUrl == null ? "" : streamUrl.trim();
            String lower = url.toLowerCase(Locale.ROOT);
            if (lower.startsWith("blob:") || lower.startsWith("data:")
                || lower.contains("test-videos.co.uk") || lower.contains("/v1/stream/segment")) return;
            if (!lower.startsWith("http://") && !lower.startsWith("https://")) return;
            DownloadRecord record = findRecord(itemId);
            if (record == null) return;
            StreamInfo info = new StreamInfo();
            info.url = url;
            info.referer = pageUrl == null ? "" : pageUrl;
            // Sin Origin inventado: la sesión del proxy usa solo lo que el WebView envió.
            info.origin = "";
            info.userAgent = vaultUserAgent();
            info.streamType = lower.contains(".mp4") && !lower.contains(".m3u8") && !lower.contains("mpegurl")
                ? "mp4" : "m3u8";
            Log.d("CinenovaVault", "Stream reportado por JS (" + info.streamType + "): " + url);
            beginDetectedDownload(record, info);
        }

        /** Recibe un manifiesto HLS creado en memoria y lo descarga sin depender de una URL .m3u8. */
        @JavascriptInterface
        public void reportDetectedManifest(String itemId, String manifestContent, String baseUrl, String userAgent) {
            if (itemId == null || itemId.isEmpty() || manifestContent == null) return;
            String manifest = manifestContent.replace("\uFEFF", "").trim();
            if (manifest.indexOf("#EXTM3U") < 0) return;
            String lower = manifest.toLowerCase(Locale.ROOT);
            if (lower.contains("test-videos.co.uk") || lower.contains("/v1/stream/segment") || lower.contains("doubleclick")) return;
            String page = baseUrl == null ? "" : baseUrl.trim();
            String lowerPage = page.toLowerCase(Locale.ROOT);
            if (!lowerPage.startsWith("http://") && !lowerPage.startsWith("https://")) return;
            DownloadRecord record = findRecord(itemId);
            if (record == null) return;
            Log.d("CinenovaVault", "Manifiesto Blob detectado (" + manifestContent.length() + " bytes)");
            StreamInfo info = new StreamInfo();
            info.url = page;
            info.referer = page;
            // Sin Origin inventado a partir del referer.
            info.origin = "";
            String agent = userAgent == null ? "" : userAgent.trim();
            info.userAgent = agent.isEmpty() ? vaultUserAgent() : agent;
            info.streamType = "m3u8";
            info.manifestText = manifest;
            beginDetectedDownload(record, info);
        }

        private boolean beginDetectedDownload(DownloadRecord record, StreamInfo info) {
            if (record == null || info == null || info.url == null || info.url.isEmpty()) return false;
            if (!"downloading".equals(record.status) && !"paused".equals(record.status)) return false;
            synchronized (this) {
                if (!startedItems.add(record.itemId)) return false;
            }
            // source.json conserva el gateway/clave/origen para retry y resume.
            ensureGatewayContext(info, gatewayOrigin(), gatewayApiKey(), "https://novapelis.com");
            // UA real del WebView: el reportado por el extractor suele ser el fijo desactualizado.
            info.userAgent = downloadUserAgent(info.userAgent);
            try {
                writeText(new File(new File(vaultDir, record.itemId), "source.json"), info.toJson().toString());
            } catch (IOException error) {
                synchronized (this) { startedItems.remove(record.itemId); }
                markError(record, "source_write_failed");
                return false;
            }
            record.status = "downloading";
            record.errorReason = "";
            syncRecord(record);
            emitProgress(record, "downloading", "downloading");
            DownloadTask task = new DownloadTask(record, info, this);
            // Un solo worker activo por itemId: se cancela cualquier tarea previa.
            DownloadTask runningBefore;
            synchronized (tasks) { runningBefore = tasks.put(record.itemId, task); }
            if (runningBefore != null) runningBefore.cancel();
            acquireWake();
            executor.execute(task);
            return true;
        }

        private String originOf(String pageUrl) {
            if (pageUrl == null || pageUrl.isEmpty()) return "";
            try {
                Uri uri = Uri.parse(pageUrl);
                String scheme = uri.getScheme();
                String host = uri.getHost();
                if (scheme == null || host == null) return "";
                int port = uri.getPort();
                return scheme + "://" + host + (port > 0 ? ":" + port : "");
            } catch (Exception ignored) {
                return "";
            }
        }

        /**
         * Extrae un embed con la misma clase del reproductor (EmbedStreamExtractor)
         * en modo bloqueante: 12 s con los hooks, sigilo anti-bot y toques nativos
         * del player, y el stream vuelve ya registrado en LocalStreamProxy con las
         * cabeceras exactas capturadas. Sustituye al viejo StreamExtractor de la
         * bóveda. null = sin enlace.
         */
        private StreamInfo extractEmbedStream(String itemId, GatewayCandidate candidate) {
            if (candidate == null || candidate.url == null || candidate.url.trim().isEmpty()) return null;
            String syncId = itemId == null || itemId.trim().isEmpty()
                ? "dl" + UUID.randomUUID().toString().replace("-", "").substring(0, 12)
                : itemId.trim();
            EmbedStreamExtractor extractor = new EmbedStreamExtractor(syncId, candidate.url, candidate.referer);
            ExtractedStream extracted = extractor.extractSync(candidate.url, candidate.referer, 12000L);
            if (extracted == null || extracted.targetUrl.trim().isEmpty()) {
                Log.d("CinenovaVault", "Embed sin stream utilizable: " + candidate.url);
                return null;
            }
            StreamInfo info = new StreamInfo();
            info.url = extracted.targetUrl.trim();
            info.referer = extracted.referer;
            info.origin = extracted.origin;
            info.userAgent = extracted.userAgent;
            info.cookie = extracted.cookie;
            info.streamType = extracted.streamType;
            // Sesión ya registrada con las cabeceras exactas: la descarga baja por ahí.
            info.proxyUrl = extracted.localProxyUrl;
            return info;
        }

        /** source.json guarda también las credenciales del gateway que usa la descarga. */
        private static void ensureGatewayContext(StreamInfo info, String gatewayUrl,
                                                 String gatewayKey, String appOrigin) {
            if (info == null) return;
            if (info.gatewayUrl == null || info.gatewayUrl.isEmpty()) info.gatewayUrl = gatewayUrl == null ? "" : gatewayUrl;
            if (info.gatewayKey == null || info.gatewayKey.isEmpty()) info.gatewayKey = gatewayKey == null ? "" : gatewayKey;
            if (info.appOrigin == null || info.appOrigin.isEmpty()) info.appOrigin = appOrigin == null ? "" : appOrigin;
        }

        /** StreamInfo de un candidato directo (hls/mp4) con todas sus cabeceras. */
        private StreamInfo directInfoOf(GatewayCandidate candidate) {
            if (candidate == null || candidate.url == null || candidate.url.isEmpty()) return null;
            StreamInfo info = new StreamInfo();
            info.url = candidate.url;
            info.referer = candidate.referer == null ? "" : candidate.referer;
            info.origin = candidate.origin == null ? "" : candidate.origin;
            info.userAgent = downloadUserAgent(candidate.userAgent);
            info.cookie = candidate.cookie == null ? "" : candidate.cookie;
            info.streamType = "mp4".equals(candidate.kind) ? "mp4" : "m3u8";
            return info;
        }

        /** true cuando la descarga se pausó o se borró: la cascada debe detenerse. */
        private boolean cascadeStopped(String itemId) {
            DownloadRecord current = findRecord(itemId);
            return current == null || "paused".equals(current.status);
        }

        /** URL del proxy local: caduca al reiniciar el proceso (el puerto muere). */
        private static boolean isLocalProxyUrl(String url) {
            String value = url == null ? "" : url.trim().toLowerCase(Locale.ROOT);
            return value.startsWith("http://127.0.0.1/") || value.startsWith("http://localhost/");
        }

        /** true cuando el stream fresco no puede continuar los segmentos ya
         *  guardados (otro proveedor u otro tipo de stream): empezar de cero. */
        private static boolean incompatibleResume(StreamInfo stored, StreamInfo fresh) {
            if (stored == null || fresh == null) return false;
            if ("mp4".equals(fresh.streamType) && !"mp4".equals(stored.streamType)) return true;
            String storedProvider = stored.provider == null ? "" : stored.provider.trim();
            String freshProvider = fresh.provider == null ? "" : fresh.provider.trim();
            return !storedProvider.isEmpty() && !freshProvider.isEmpty()
                && !storedProvider.equalsIgnoreCase(freshProvider);
        }

        /** Borra los segmentos y auxiliares ya descargados: se cambia de
         *  proveedor/tipo y los .ts.cnv previos son incompatibles (resolución y
         *  códec distintos). El avance se reinicia a cero. */
        private static void clearVaultSegments(DownloadRecord record, File directory) {
            File[] files = directory.listFiles();
            if (files != null) {
                for (File file : files) {
                    String name = file.getName();
                    if ((name.startsWith("seg_") && (name.endsWith(".ts.cnv") || name.endsWith(".ts.cnv.tmp")))
                        || name.equals("map.bin.cnv") || name.equals("key.bin.cnv")
                        || name.equals("index.m3u8.cnv")) {
                        try { file.delete(); } catch (Exception ignored) {}
                    }
                }
            }
            if (record != null) {
                record.bytesDownloaded = 0;
                record.totalBytes = 0;
                record.progress = 0;
            }
        }

        /** Proveedor fijado cuando ya hay avance real (>=3 segmentos válidos
         *  en disco o >=1 MB bajados): a partir de ahí la descarga nunca
         *  cambia de servidor ni borra los segmentos, y las renovaciones solo
         *  aceptan enlaces de ese mismo proveedor. Vacío = sin bloquear aún. */
        String lockedProviderOf(DownloadRecord record) {
            if (record == null) return "";
            String provider = record.provider == null ? "" : record.provider.trim();
            if (provider.isEmpty()) return "";
            if (record.bytesDownloaded >= 1_000_000L) return provider;
            File[] files = new File(vaultDir, record.itemId).listFiles();
            int segments = 0;
            if (files != null) {
                for (File file : files) {
                    String name = file.getName();
                    if (name.startsWith("seg_") && name.endsWith(".ts.cnv")
                            && file.length() > VAULT_NONCE_LENGTH + 512) {
                        segments += 1;
                    }
                }
            }
            return segments >= 3 ? provider : "";
        }

        /** Reescanea los seg_*.ts.cnv presentes en disco antes de emitir
         *  cualquier estado: bytesDownloaded/totalBytes/progress nunca caen
         *  a 0 ni retroceden al reanudar, reintentar o renovar el enlace. */
        private void preserveDiskProgress(DownloadRecord record) {
            if (record == null) return;
            File[] files = new File(vaultDir, record.itemId).listFiles();
            if (files == null) return;
            long existingBytes = 0;
            for (File file : files) {
                String name = file.getName();
                if (name.startsWith("seg_") && name.endsWith(".ts.cnv")
                        && file.length() > VAULT_NONCE_LENGTH + 512) {
                    existingBytes += file.length() - VAULT_NONCE_LENGTH;
                }
            }
            if (existingBytes > record.bytesDownloaded) record.bytesDownloaded = existingBytes;
            if (record.totalBytes < record.bytesDownloaded) record.totalBytes = record.bytesDownloaded;
        }

        /**
         * Renovación automática del enlace: consulta de nuevo /v1/sources y
         * devuelve un StreamInfo fresco priorizando el mismo servidor/proveedor
         * que funcionaba y luego el resto de candidatos LAT. Con
         * requiredProvider (proveedor bloqueado) solo se acepta ese servidor.
         * null = sin enlace.
         */
        private StreamInfo renewStreamLink(DownloadRecord record, StreamInfo expired, String requiredProvider) {
            if (record == null || expired == null) return null;
            String required = requiredProvider == null ? "" : requiredProvider.trim();
            String base = normalizeHttpUrl(expired.gatewayUrl);
            if (base.isEmpty()) base = gatewayOrigin();
            String key = expired.gatewayKey == null ? "" : expired.gatewayKey.trim();
            if (key.isEmpty()) key = gatewayApiKey();
            String app = normalizeHttpUrl(expired.appOrigin);
            if (app.isEmpty()) app = "https://novapelis.com";
            GatewaySources sources = resolveGatewaySources(String.valueOf(record.tmdbId),
                "tv".equals(record.mediaType), record.season, record.episode, 5000, 6000, base, key, app);
            final String expiredHost = hostOf(expired.url == null ? "" : expired.url);
            final String expiredProvider = expired.provider == null ? "" : expired.provider.trim();
            List<GatewayCandidate> candidates = new ArrayList<>(sources.ordered);
            // Mismo proveedor primero (segmentos compatibles); después mismo host,
            // LAT y streams directos antes que embeds.
            candidates.sort((left, right) ->
                Integer.compare(renewPriority(right, expiredHost, expiredProvider),
                    renewPriority(left, expiredHost, expiredProvider)));
            for (GatewayCandidate candidate : candidates) {
                if (cascadeStopped(record.itemId)) return null;
                if (candidate == null || candidate.url == null || candidate.url.isEmpty()) continue;
                // Proveedor bloqueado: solo se acepta un enlace fresco del mismo
                // servidor que ya entregó segmentos (nunca se cambia de CDN).
                if (!required.isEmpty()
                        && !required.equalsIgnoreCase(candidate.label == null ? "" : candidate.label)) {
                    continue;
                }
                StreamInfo fresh = "embed".equals(candidate.kind)
                    ? extractEmbedStream(record.itemId, candidate)
                    : directInfoOf(candidate);
                if (fresh == null || fresh.url == null || fresh.url.isEmpty()) continue;
                ensureGatewayContext(fresh, base, key, app);
                // hls/mp4 directos: misma sesión del LocalStreamProxy que el reproductor.
                if (!"embed".equals(candidate.kind) && (fresh.proxyUrl == null || fresh.proxyUrl.isEmpty())) {
                    fresh.proxyUrl = proxyUrlFor(fresh);
                }
                fresh.userAgent = downloadUserAgent(fresh.userAgent);
                // Proveedor que entregó el enlace fresco: prioridad en la renovación.
                fresh.provider = candidate.label == null ? "" : candidate.label;
                // La renovación conserva los candidatos del reproductor en source.json.
                fresh.prefetchedSources = expired.prefetchedSources == null ? "" : expired.prefetchedSources;
                return fresh;
            }
            return null;
        }

        /** Prioridad de renovación: mismo proveedor (8, segmentos compatibles) >
         *  mismo host (4) > LAT (2) > directo (1). */
        private int renewPriority(GatewayCandidate candidate, String expiredHost, String expiredProvider) {
            if (candidate == null || candidate.url == null || candidate.url.isEmpty()) return 0;
            int score = 0;
            if (expiredProvider != null && !expiredProvider.isEmpty()
                && expiredProvider.equalsIgnoreCase(candidate.label == null ? "" : candidate.label)) score += 8;
            if (expiredHost != null && !expiredHost.isEmpty()
                && expiredHost.equals(hostOf(candidate.url))) score += 4;
            if (candidate.lat) score += 2;
            if (!"embed".equals(candidate.kind)) score += 1;
            return score;
        }

        /** Detalle por servidor para el resumen "Falló: Vimeos: HTTP 403, Vidara: timeout". */
        private static void logFailure(List<String> failureLog, String label, String reason) {
            if (failureLog == null) return;
            String detail = reason == null ? "" : reason.trim();
            if (detail.isEmpty()) detail = "sin enlace";
            // El detalle ya trae el proveedor ("HTTP 403 · Vimeos (segmento)"): no se repite.
            if (!detail.toLowerCase(Locale.ROOT).contains(label.toLowerCase(Locale.ROOT))) {
                detail = label + ": " + detail;
            }
            if (!failureLog.contains(detail)) failureLog.add(detail);
        }

        /**
         * Intenta un candidato (directo o embed) con reintentos automáticos en
         * el MISMO servidor antes de pasar al siguiente: hasta 3 intentos de
         * extracción/validación del primer segmento con espera creciente.
         * DownloadTask repite además la descarga completa 3 veces en el mismo
         * servidor; recién cuando ambos agotan intentos la cascada cambia.
         */
        private static boolean waitCandidateRetry(long millis) {
            try {
                Thread.sleep(millis);
                return true;
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return false;
            }
        }

        private boolean tryCandidate(DownloadRecord record, GatewayCandidate candidate,
                                     String gatewayUrl, String gatewayKey, String appOrigin,
                                     String prefetchedJson, List<String> failureLog) {
            if (candidate == null || candidate.url == null || candidate.url.isEmpty()) return false;
            String label = candidate.label == null || candidate.label.isEmpty() ? "servidor" : candidate.label;
            final int maxAttempts = 3;
            String lastFailure = "sin enlace";
            for (int attempt = 1; attempt <= maxAttempts; attempt += 1) {
                if (cascadeStopped(record.itemId)) return false;
                if (attempt > 1) {
                    Log.d("CinenovaVault", "Reintento " + (attempt - 1) + "/" + (maxAttempts - 1)
                        + " en el mismo servidor (" + label + ") para " + record.itemId);
                    if (!waitCandidateRetry(attempt == 2 ? 1500L : 3000L)) return false;
                }
                StreamInfo info = "embed".equals(candidate.kind)
                    ? extractEmbedStream(record.itemId, candidate)
                    : directInfoOf(candidate);
                if (info == null || info.url == null || info.url.isEmpty()) {
                    lastFailure = "sin enlace";
                    Log.d("CinenovaVault", "Candidato sin stream utilizable (" + label + "): " + candidate.url);
                    continue;
                }
                // source.json reutiliza gateway/clave/origen y los candidatos del reproductor.
                ensureGatewayContext(info, gatewayUrl, gatewayKey, appOrigin);
                // hls/mp4 directos: misma sesión del LocalStreamProxy que el reproductor.
                if (!"embed".equals(candidate.kind) && (info.proxyUrl == null || info.proxyUrl.isEmpty())) {
                    info.proxyUrl = proxyUrlFor(info);
                }
                info.prefetchedSources = prefetchedJson == null ? "" : prefetchedJson;
                info.userAgent = downloadUserAgent(info.userAgent);
                // Proveedor que entregó el enlace: prioridad al reanudar o reintentar.
                info.provider = label;
                // La extracción tarda: si el usuario pausó o borró mientras tanto, no se descarga.
                if (cascadeStopped(record.itemId)) return false;
                // Validación del primer segmento: no basta con obtener una URL .m3u8.
                String probeFailure = new DownloadTask(record, info, this).probeStream(label);
                if (probeFailure != null) {
                    lastFailure = probeFailure;
                    Log.d("CinenovaVault", "Candidato descartado en la validación (" + label
                        + ", intento " + attempt + "/" + maxAttempts + "): " + probeFailure);
                    continue;
                }
                // El DownloadTask ya reintenta 3 veces la descarga completa en el
                // mismo servidor; si aun así falla, se pasa al siguiente candidato.
                if (runCandidateDownload(record, info)) return true;
                DownloadRecord current = findRecord(record.itemId);
                String reason = current == null || current.errorReason == null ? "" : current.errorReason;
                lastFailure = reason.isEmpty() ? "sin enlace válido" : reason;
                Log.d("CinenovaVault", "Candidato falló tras reintentos (" + label + "), se pasa al siguiente");
                break;
            }
            logFailure(failureLog, label, lastFailure);
            Log.d("CinenovaVault", "Candidato agotado (" + label + "): " + lastFailure);
            return false;
        }

        /**
         * Ejecuta la descarga de un candidato de forma síncrona (con reanudación y
         * reintentos propios del DownloadTask). true solo si el título quedó "ready".
         */
        private boolean runCandidateDownload(DownloadRecord record, StreamInfo info) {
            if (record == null || info == null || info.url == null || info.url.isEmpty()) return false;
            synchronized (this) { startedItems.add(record.itemId); }
            String previousProvider = record.provider == null ? "" : record.provider.trim();
            String nextProvider = info.provider == null ? "" : info.provider.trim();
            // Si el servidor actual agotó sus reintentos y la cascada cambia de
            // proveedor, los segmentos del anterior son incompatibles: se limpian
            // y la nueva descarga arranca estable desde cero en el nuevo servidor.
            boolean providerChanged = !previousProvider.isEmpty() && !nextProvider.isEmpty()
                    && !previousProvider.equalsIgnoreCase(nextProvider);
            if (providerChanged || ("mp4".equals(info.streamType) && !"mp4".equals(record.streamType))) {
                clearVaultSegments(record, new File(vaultDir, record.itemId));
            }
            // source.json renueva las credenciales si venían vacías (descargas viejas).
            ensureGatewayContext(info, gatewayOrigin(), gatewayApiKey(), "https://novapelis.com");
            try {
                writeText(new File(new File(vaultDir, record.itemId), "source.json"), info.toJson().toString());
            } catch (IOException error) {
                markError(record, "source_write_failed");
                return false;
            }
            record.provider = nextProvider;
            record.status = "downloading";
            record.errorReason = "";
            preserveDiskProgress(record);
            syncRecord(record);
            emitProgress(record, "downloading", "downloading");
            DownloadTask task = new DownloadTask(record, info, this);
            // Un solo worker activo por itemId: se cancela cualquier tarea previa.
            DownloadTask runningBefore;
            synchronized (tasks) { runningBefore = tasks.put(record.itemId, task); }
            if (runningBefore != null) runningBefore.cancel();
            acquireWake();
            try {
                task.run();
            } finally {
                synchronized (tasks) {
                    if (tasks.get(record.itemId) == task) tasks.remove(record.itemId);
                }
                releaseWakeIfIdle();
            }
            DownloadRecord current = findRecord(record.itemId);
            return current != null && "ready".equals(current.status);
        }

        /**
         * Cascada de candidatos: primero los que ya resolvió el reproductor
         * (prefetch de web/app.js) y luego la consulta fresca a /v1/sources
         * (LAT primero, hasta 6 por lista) pasando automáticamente al siguiente
         * ante HTTP 401/403/404/410, timeout, HTML o primer segmento inválido.
         * true solo si quedó "ready"; si todo falla, marca el detalle del último intento.
         */
        private boolean runSourceCascade(DownloadRecord record, String explicitFilemoon,
                                          String gatewayUrl, String gatewayKey, String appOrigin,
                                          String prefetchedJson) {
            String itemId = record.itemId;
            String base = normalizeHttpUrl(gatewayUrl);
            if (base.isEmpty()) base = gatewayOrigin();
            String key = gatewayKey == null ? "" : gatewayKey.trim();
            if (key.isEmpty()) key = gatewayApiKey();
            String app = normalizeHttpUrl(appOrigin);
            if (app.isEmpty()) app = "https://novapelis.com";
            List<String> failures = new ArrayList<>();
            // Candidatos exactos del reproductor: misma lista que usa el player.
            if (prefetchedJson != null && !prefetchedJson.trim().isEmpty()) {
                try {
                    GatewaySources prefetched = parseGatewaySources(
                        new JSONArray(prefetchedJson.trim()), base, app);
                    if (!prefetched.ordered.isEmpty()
                        && runCandidateList(record, prefetched, explicitFilemoon, base, key, app,
                            prefetchedJson, failures)) {
                        return true;
                    }
                } catch (Exception error) {
                    Log.d("CinenovaGateway", "Prefetch no usable: " + error.getMessage());
                }
            }
            // Consulta fresca a /v1/sources: respaldo/renovación de la cascada.
            GatewaySources sources = resolveGatewaySources(String.valueOf(record.tmdbId),
                "tv".equals(record.mediaType), record.season, record.episode, 5000, 6000, base, key, app);
            if (runCandidateList(record, sources, explicitFilemoon, base, key, app, "", failures)) return true;
            if (cascadeStopped(itemId)) return false;
            DownloadRecord current = findRecord(itemId);
            if (current == null) return false;
            StringBuilder summary = new StringBuilder();
            for (String failure : failures) {
                if (summary.length() > 0) summary.append(", ");
                summary.append(failure);
            }
            String detail = failures.isEmpty()
                ? "No se encontró un enlace descargable en los servidores"
                : "Falló: " + summary;
            if (detail.length() > 300) detail = detail.substring(0, 297) + "...";
            Log.d("CinenovaVault", "Cascada agotada para " + itemId + ": " + detail);
            markError(current, detail);
            return false;
        }

        /** Recorre los candidatos (LAT primero, máx. 6) hasta que uno entregue video real. */
        private boolean runCandidateList(DownloadRecord record, GatewaySources sources,
                                          String explicitFilemoon, String gatewayUrl, String gatewayKey,
                                          String appOrigin, String prefetchedJson, List<String> failureLog) {
            List<GatewayCandidate> candidates = new ArrayList<>(sources.ordered);
            String filemoon = explicitFilemoon == null ? "" : explicitFilemoon.trim();
            if (filemoon.isEmpty() && sources.filemoon != null) filemoon = sources.filemoon;
            if (isFilemoonUrl(filemoon)) candidates.add(embedGatewayCandidate(filemoon));
            String prefetched = prefetchedJson == null ? "" : prefetchedJson;
            Set<String> seen = new HashSet<>();
            int tried = 0;
            for (GatewayCandidate candidate : candidates) {
                if (cascadeStopped(record.itemId)) return false;
                if (!seen.add(candidate.url)) continue;
                if (tried >= 6) break;
                tried += 1;
                if (tryCandidate(record, candidate, gatewayUrl, gatewayKey, appOrigin, prefetched, failureLog)) {
                    return true;
                }
            }
            return false;
        }

        @JavascriptInterface
        public String startDownload(String metadataJson, String embedUrl) {
            try {
                if (!isMobileDownloadsSupported()) return result(false, "not_supported");
                JSONObject metadata = new JSONObject(metadataJson == null ? "{}" : metadataJson);
                final int tmdbId = metadata.optInt("tmdbId", 0);
                final String mediaType = "tv".equals(metadata.optString("mediaType", "movie")) ? "tv" : "movie";
                final int season = metadata.optInt("season", 0);
                final int episode = metadata.optInt("episode", 0);
                final String title = metadata.optString("title", "");
                final String posterPath = metadata.optString("posterPath", "");
                // Credenciales activas del gateway que usa web/app.js: viajan en el
                // payload (pueden diferir de app-config.json) y se guardan en source.json.
                final String gatewayUrl = normalizeHttpUrl(metadata.optString("gatewayUrl", ""));
                final String gatewayKey = metadata.optString("gatewayKey", "").trim();
                final String appOrigin = normalizeHttpUrl(metadata.optString("appOrigin", ""));
                // User-Agent real del WebView que envía web/app.js para esta descarga.
                final String payloadUserAgent = metadata.optString("userAgent", "").trim();
                if (!payloadUserAgent.isEmpty()) mobileDownloadUserAgent = payloadUserAgent;
                // Candidatos que ya resolvió el reproductor: la bóveda usa la misma
                // lista; la consulta fresca a /v1/sources queda como respaldo/renovación.
                String prefetchedRaw = "";
                JSONArray prefetchedSources = metadata.optJSONArray("prefetchedSources");
                if (prefetchedSources != null && prefetchedSources.length() > 0) {
                    prefetchedRaw = prefetchedSources.toString();
                }
                final String prefetchedJson = prefetchedRaw;
                if (tmdbId <= 0) return result(false, "invalid_metadata");
                StatFs stats = new StatFs(getFilesDir().getPath());
                if (stats.getAvailableBytes() < VAULT_MIN_FREE_BYTES) {
                    return result(false, "insufficient_storage");
                }
                synchronized (this) {
                    for (DownloadRecord existing : records()) {
                        if (existing.tmdbId == tmdbId && mediaType.equals(existing.mediaType)
                            && existing.season == season && existing.episode == episode) {
                            return result(false, "duplicate");
                        }
                    }
                }
                final String itemId = UUID.randomUUID().toString().replace("-", "");
                DownloadRecord record = new DownloadRecord();
                record.itemId = itemId;
                record.tmdbId = tmdbId;
                record.mediaType = mediaType;
                record.season = season;
                record.episode = episode;
                record.title = title;
                record.posterPath = posterPath;
                record.status = "downloading";
                record.progress = 0;
                record.bytesDownloaded = 0;
                record.totalBytes = 0;
                record.downloadedAt = 0;
                record.expiresAt = 0;
                record.streamType = "mp4";
                record.errorReason = "";
                synchronized (this) {
                    items().put(record.toJson());
                    saveIndex();
                }
                emitProgress(record, "downloading", "extracting");
                final DownloadRecord pending = record;
                String requestedFilemoon = metadata.optString("filemoonUrl", "").trim();
                if (!isFilemoonUrl(requestedFilemoon)) {
                    requestedFilemoon = isFilemoonUrl(embedUrl) ? embedUrl.trim() : "";
                }
                final String explicitFilemoon = requestedFilemoon;
                executor.execute(() -> {
                    // Cascada completa (LAT primero, hasta 6 candidatos): primero el
                    // prefetch del reproductor y luego /v1/sources fresco de respaldo.
                    if (runSourceCascade(pending, explicitFilemoon,
                        gatewayUrl, gatewayKey, appOrigin, prefetchedJson)) return;
                    DownloadRecord current = findRecord(itemId);
                    if (current == null || "paused".equals(current.status) || "error".equals(current.status)) return;
                    markError(current, "No se encontró un enlace descargable en los servidores");
                });
                JSONObject accepted = new JSONObject();
                try {
                    accepted.put("ok", true);
                    accepted.put("itemId", itemId);
                } catch (Exception ignored) {}
                return accepted.toString();
            } catch (Exception error) {
                return result(false, "invalid_metadata");
            }
        }

        @JavascriptInterface
        public String pauseDownload(String itemId) {
            DownloadTask task;
            synchronized (tasks) { task = tasks.get(itemId); }
            if (task != null) task.cancel();
            DownloadRecord record = findRecord(itemId);
            if (record == null) return result(false, "not_found");
            if ("downloading".equals(record.status)) {
                record.status = "paused";
                syncRecord(record);
                emitProgress(record, "paused");
            }
            releaseWakeIfIdle();
            return result(true, null);
        }

        @JavascriptInterface
        public String resumeDownload(String itemId, String gatewayContextJson) {
            DownloadRecord record = findRecord(itemId);
            if (record == null || (!"paused".equals(record.status) && !"error".equals(record.status))) {
                return result(false, "invalid_state");
            }
            // Credenciales activas que manda web/app.js prevalecen sobre source.json.
            JSONObject context = new JSONObject();
            try {
                context = new JSONObject(gatewayContextJson == null ? "{}" : gatewayContextJson);
            } catch (Exception ignored) {
                // Contexto ausente o inválido: se conservan las de source.json.
            }
            try {
                StreamInfo info = StreamInfo.fromJson(new JSONObject(readText(
                    new File(new File(vaultDir, itemId), "source.json"))));
                String contextUrl = normalizeHttpUrl(context.optString("gatewayUrl", ""));
                if (!contextUrl.isEmpty()) info.gatewayUrl = contextUrl;
                String contextKey = context.optString("gatewayKey", "").trim();
                if (!contextKey.isEmpty()) info.gatewayKey = contextKey;
                String contextApp = normalizeHttpUrl(context.optString("appOrigin", ""));
                if (!contextApp.isEmpty()) info.appOrigin = contextApp;
                String contextAgent = context.optString("userAgent", "").trim();
                if (!contextAgent.isEmpty()) mobileDownloadUserAgent = contextAgent;
                // Descargas viejas traían el UA fijo desactualizado: se normaliza al real.
                info.userAgent = downloadUserAgent(info.userAgent);
                // Nunca se reutiliza la sesión 127.0.0.1 guardada (el puerto muere con
                // el proceso): sesión nueva de /v1/sources priorizando el proveedor
                // que bajó los .ts.cnv ya en disco, conservándolos intactos. Con el
                // proveedor bloqueado solo se acepta ese mismo servidor.
                String locked = lockedProviderOf(record);
                StreamInfo fresh = renewStreamLink(record, info, locked);
                if (fresh != null) {
                    if (incompatibleResume(info, fresh) && record.bytesDownloaded < 1_000_000L) {
                        clearVaultSegments(record, new File(vaultDir, itemId));
                    }
                    info = fresh;
                    try {
                        writeText(new File(new File(vaultDir, itemId), "source.json"), info.toJson().toString());
                    } catch (IOException ignored) {
                        // source.json no es crítico: la sesión ya quedó registrada.
                    }
                } else if (isLocalProxyUrl(info.url)) {
                    return result(false, "source_unavailable");
                }
                // Con proveedor bloqueado el registro conserva su servidor: los
                // segmentos en disco siguen siendo válidos para ese CDN.
                if (locked.isEmpty()) record.provider = info.provider == null ? "" : info.provider;
                record.status = "downloading";
                record.errorReason = "";
                preserveDiskProgress(record);
                syncRecord(record);
                emitProgress(record, "downloading");
                DownloadTask task = new DownloadTask(record, info, this);
                // Un solo worker activo por itemId: se cancela cualquier tarea previa.
                DownloadTask runningBefore;
                synchronized (tasks) { runningBefore = tasks.put(itemId, task); }
                if (runningBefore != null) runningBefore.cancel();
                acquireWake();
                executor.execute(task);
                return result(true, null);
            } catch (Exception ignored) {
                return result(false, "source_unavailable");
            }
        }

        /**
         * Reintentar: conserva los .ts.cnv válidos ya en disco y pide siempre una
         * sesión nueva de /v1/sources priorizando el mismo proveedor que bajó los
         * segmentos (nunca reutiliza la URL guardada, menos aún una 127.0.0.1).
         * Con el proveedor bloqueado solo se acepta ese servidor; sin bloqueo y
         * <1 MB, un proveedor distinto limpia los segmentos incompatibles.
         */
        @JavascriptInterface
        public String retryDownload(String itemId, String gatewayContextJson) {
            DownloadRecord record = findRecord(itemId);
            if (record == null) return result(false, "not_found");
            if (!"error".equals(record.status) && !"paused".equals(record.status)) {
                return result(false, "invalid_state");
            }
            // Credenciales activas que manda web/app.js: URL del gateway + x-api-key real.
            JSONObject context = new JSONObject();
            try {
                context = new JSONObject(gatewayContextJson == null ? "{}" : gatewayContextJson);
            } catch (Exception ignored) {
                // Contexto ausente o inválido: se usan las de source.json/config local.
            }
            String contextAgent = context.optString("userAgent", "").trim();
            if (!contextAgent.isEmpty()) mobileDownloadUserAgent = contextAgent;
            final File sourceFile = new File(new File(vaultDir, itemId), "source.json");
            DownloadTask task;
            synchronized (tasks) { task = tasks.remove(itemId); }
            if (task != null) {
                task.cancel();
                task.awaitCleanup();
            }
            synchronized (this) { startedItems.remove(itemId); }
            // El progreso parte de los segmentos que ya hay en disco: nunca
            // cae a 0 % al reintentar (por ejemplo, tras un token vencido al 70 %).
            preserveDiskProgress(record);
            record.status = "downloading";
            record.errorReason = "";
            syncRecord(record);
            emitProgress(record, "downloading", "extracting");
            final DownloadRecord pending = record;
            // Credenciales del contexto activo primero; source.json completa vacíos.
            final String[] storedGateway = {
                normalizeHttpUrl(context.optString("gatewayUrl", "")),
                context.optString("gatewayKey", "").trim(),
                normalizeHttpUrl(context.optString("appOrigin", ""))
            };
            // source.json conserva los candidatos del reproductor para la cascada.
            final String[] storedPrefetched = {""};
            executor.execute(() -> {
                if (cascadeStopped(itemId)) return;
                if (sourceFile.exists()) {
                    try {
                        StreamInfo stored = StreamInfo.fromJson(new JSONObject(readText(sourceFile)));
                        if (storedGateway[0].isEmpty()) storedGateway[0] = stored.gatewayUrl == null ? "" : stored.gatewayUrl;
                        if (storedGateway[1].isEmpty()) storedGateway[1] = stored.gatewayKey == null ? "" : stored.gatewayKey;
                        if (storedGateway[2].isEmpty()) storedGateway[2] = stored.appOrigin == null ? "" : stored.appOrigin;
                        storedPrefetched[0] = stored.prefetchedSources == null ? "" : stored.prefetchedSources;
                        stored.userAgent = downloadUserAgent(stored.userAgent);
                        if (cascadeStopped(itemId)) return;
                        // Nunca se reutiliza la URL guardada (menos aún una sesión
                        // 127.0.0.1 caducada): sesión nueva de /v1/sources con el
                        // mismo proveedor primero (bloqueado si ya bajó 3 segmentos
                        // o 1 MB), conservando los .ts.cnv en disco.
                        StreamInfo fresh = renewStreamLink(pending, stored, lockedProviderOf(pending));
                        if (fresh != null) {
                            if (runCandidateDownload(pending, fresh)) return;
                            Log.d("CinenovaVault", "Reintento renovado falló; se resuelve de nuevo");
                        } else if (!isLocalProxyUrl(stored.url)) {
                            if (runCandidateDownload(pending, stored)) return;
                            Log.d("CinenovaVault", "Reintento con source.json falló; se resuelve de nuevo");
                        } else {
                            Log.d("CinenovaVault", "source.json solo trae sesión local caducada");
                        }
                    } catch (Exception error) {
                        Log.d("CinenovaVault", "source.json no usable: " + error.getMessage());
                        try { sourceFile.delete(); } catch (Exception ignored) {}
                    }
                }
                if (runSourceCascade(pending, "", storedGateway[0], storedGateway[1],
                    storedGateway[2], storedPrefetched[0])) return;
                DownloadRecord current = findRecord(itemId);
                if (current == null || "paused".equals(current.status) || "error".equals(current.status)) return;
                markError(current, "No se encontró un enlace descargable en los servidores");
            });
            return result(true, null);
        }

        @JavascriptInterface
        public String deleteDownload(String itemId) {
            if (itemId == null || itemId.isEmpty()) return result(false, "not_found");
            DownloadTask task;
            synchronized (tasks) { task = tasks.get(itemId); }
            if (task != null) {
                task.cancel();
                task.awaitCleanup();
                synchronized (tasks) { tasks.remove(itemId); }
            }
            deleteRecursive(new File(vaultDir, itemId));
            synchronized (this) {
                JSONArray array = items();
                for (int position = array.length() - 1; position >= 0; position -= 1) {
                    JSONObject data = array.optJSONObject(position);
                    if (data != null && itemId.equals(data.optString("itemId"))) array.remove(position);
                }
                startedItems.remove(itemId);
                saveIndex();
            }
            releaseWakeIfIdle();
            JSONObject detail = new JSONObject();
            try { detail.put("itemId", itemId); } catch (Exception ignored) {}
            dispatch("cinenova-download-deleted", detail);
            return result(true, null);
        }

        @JavascriptInterface
        public String deleteExpiredDownloads() {
            listDownloads();
            int removed = 0;
            for (DownloadRecord record : records()) {
                if ("expired".equals(record.status)) {
                    deleteDownload(record.itemId);
                    removed += 1;
                }
            }
            JSONObject data = new JSONObject();
            try { data.put("ok", true); data.put("removed", removed); } catch (Exception ignored) {}
            return data.toString();
        }

        @JavascriptInterface
        public String deleteAllDownloads() {
            List<String> ids = new ArrayList<>();
            for (DownloadRecord record : records()) ids.add(record.itemId);
            for (String itemId : ids) deleteDownload(itemId);
            return deleteExpiredDownloads();
        }

        @JavascriptInterface
        public String renewDownload(String itemId) {
            DownloadRecord record = findRecord(itemId);
            if (record == null) return result(false, "not_found");
            record.expiresAt = System.currentTimeMillis() + VAULT_DAY_MS;
            if ("expired".equals(record.status)) record.status = "ready";
            syncRecord(record);
            emitProgress(record, record.status);
            return result(true, null);
        }

        @JavascriptInterface
        public void extractLiveStream(String itemId, String tmdbId, String mediaType, int season, int episode) {
            if (liveBridge != null) liveBridge.extractLiveStream(itemId, tmdbId, mediaType, season, episode);
        }

        /** Extractor silencioso de embeds (TV y móvil): el JS pasa el embed y recibe el stream real. */
        @JavascriptInterface
        public void extractEmbedStream(String requestId, String embedUrl, String refererUrl) {
            MainActivity.this.startEmbedExtraction(requestId, embedUrl, refererUrl);
        }

        /** Envuelve un stream directo (hls/mp4) en el proxy local: sin CORS ni Referer en el WebView. */
        @JavascriptInterface
        public String createLocalStreamUrl(String targetUrl, String referer, String origin,
                                           String userAgent, String cookie, String streamType) {
            return MainActivity.this.registerProxyStreamUrl(targetUrl, referer, origin, userAgent, cookie, streamType);
        }

        /**
         * Igual que createLocalStreamUrl pero con cabeceras extra del CDN
         * (p. ej. x-xvs-playback de Vimeos/VideoApp). Permite reproducir el HLS
         * ya extraído por el gateway directo del CDN en el dispositivo, sin
         * retransmitir video por el VPS.
         */
        @JavascriptInterface
        public String createLocalStreamUrlWithHeaders(String targetUrl, String referer, String origin,
                                                      String userAgent, String cookie, String streamType,
                                                      String headersJson) {
            java.util.Map<String, String> extra = null;
            try {
                JSONObject obj = new JSONObject(headersJson == null || headersJson.trim().isEmpty() ? "{}" : headersJson);
                if (obj.length() > 0) {
                    extra = new java.util.LinkedHashMap<>();
                    java.util.Iterator<String> keys = obj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        if (key == null || key.trim().isEmpty()) continue;
                        String value = obj.optString(key, "");
                        if (!value.isEmpty()) extra.put(key, value);
                    }
                    if (extra.isEmpty()) extra = null;
                }
            } catch (Exception ignored) {
                extra = null;
            }
            return MainActivity.this.registerProxyStreamUrl(
                targetUrl, referer, origin, userAgent, cookie, streamType, extra);
        }

        /** v3: proxy v2 + captura local de Dood (MP4 tokenizado sin extensión). */
        @JavascriptInterface
        public int localProxyVersion() {
            return LOCAL_PROXY_VERSION;
        }

        /** Reproductor unificado (celular): fuerza landscape al abrir y restaura al cerrar. */
        @JavascriptInterface
        public void setPlayerOrientation(boolean landscape) {
            runOnUiThread(() -> MainActivity.this.setRequestedOrientation(landscape
                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED));
        }

        @JavascriptInterface
        public void cancelEmbedExtract(String requestId) {
            MainActivity.this.cancelEmbedExtraction(requestId);
        }

        @JavascriptInterface
        public void cancelLiveExtract(String itemId) {
            if (liveBridge != null) liveBridge.cancelLiveExtract(itemId);
        }

        @JavascriptInterface
        public String getPlaybackUrl(String itemId) {
            DownloadRecord record = findRecord(itemId);
            if (record == null || !"ready".equals(record.status)
                || System.currentTimeMillis() >= record.expiresAt) {
                return "";
            }
            return server == null ? "" : server.urlFor(itemId);
        }

        void markError(DownloadRecord record, String reason) {
            record.status = "error";
            record.errorReason = reason;
            syncRecord(record);
            emitProgress(record, "error");
        }

        /** Progreso solo del worker activo del itemId: ninguna tarea vieja
         *  (cancelada o sustituida) puede pisar el progreso en pantalla. */
        void emitProgress(DownloadTask task, DownloadRecord record, String status, String stage) {
            synchronized (tasks) {
                if (tasks.get(record.itemId) != task) return;
            }
            emitProgress(record, status, stage);
        }

        private void emitProgress(DownloadRecord record, String status) {
            emitProgress(record, status, status);
        }

        private void emitProgress(DownloadRecord record, String status, String stage) {
            long now = System.currentTimeMillis();
            if ("downloading".equals(status) && "downloading".equals(stage) && now - lastProgressEmit < 500) return;
            lastProgressEmit = now;
            JSONObject detail = new JSONObject();
            try {
                detail.put("itemId", record.itemId);
                detail.put("tmdbId", record.tmdbId);
                detail.put("mediaType", record.mediaType);
                detail.put("season", record.season);
                detail.put("episode", record.episode);
                detail.put("title", record.title);
                detail.put("status", status);
                detail.put("stage", stage == null || stage.isEmpty() ? status : stage);
                detail.put("progress", Math.max(0, Math.min(100, record.progress)));
                detail.put("bytesDownloaded", record.bytesDownloaded);
                detail.put("totalBytes", record.totalBytes);
                detail.put("streamType", record.streamType);
                detail.put("errorReason", record.errorReason == null ? "" : record.errorReason);
                detail.put("expiresAt", record.expiresAt);
            } catch (Exception ignored) {}
            dispatch("cinenova-download-progress", detail);
        }

        private void dispatch(String type, JSONObject detail) {
            final String script = "window.dispatchEvent(new CustomEvent(" + JSONObject.quote(type)
                + ",{detail:" + JSONObject.quote(detail.toString()) + "}));";
            runOnUiThread(() -> {
                try {
                    if (bridge != null) bridge.getWebView().evaluateJavascript(script, null);
                } catch (Exception ignored) {}
            });
        }

        private String result(boolean ok, String reason) {
            JSONObject data = new JSONObject();
            try {
                data.put("ok", ok);
                if (reason != null) data.put("reason", reason);
            } catch (Exception ignored) {}
            return data.toString();
        }

        private void acquireWake() {
            if (wakeLock == null) return;
            // Una descarga HLS larga puede superar 10 min: el wake lock anterior
            // vencía a los 10 min y, con pantalla apagada, cortaba la descarga.
            try { wakeLock.acquire(6 * 60 * 60 * 1000L); } catch (Exception ignored) {}
        }

        private void releaseWakeIfIdle() {
            synchronized (tasks) { if (!tasks.isEmpty()) return; }
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        }

        void shutdown() {
            List<DownloadTask> current;
            synchronized (tasks) { current = new ArrayList<>(tasks.values()); }
            for (DownloadTask task : current) task.cancel();
            if (server != null) server.stop();
            executor.shutdownNow();
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        }
    }

    /** Estado compartido del lote de segmentos de DownloadTask.downloadSegments. */
    private static final class SegmentBatch {
        final File directory;
        final int totalSegments;
        final AtomicLong newBytes = new AtomicLong(0);
        final AtomicInteger completed;
        final AtomicInteger skippedTail = new AtomicInteger(0);
        final AtomicBoolean linkExpired = new AtomicBoolean(false);
        /** Motivo de la renovación (token vencido, anti-leech o colgado de 25 s). */
        final AtomicReference<String> renewReason = new AtomicReference<>(null);
        /** Freno automático: 0 = 0 ms entre segmentos; 1 = pausa de 120 ms tras
         *  un segmento vacío (0 bytes) o un HTTP 429/503 en este lote. */
        final AtomicInteger throttleLevel = new AtomicInteger(0);
        /** Segmentos distintos que devolvieron 401/403/410: con >=2 se renueva
         *  el token; un fallo aislado no cuenta (no fue un token vencido). */
        final List<String> expiredSegments = new CopyOnWriteArrayList<>();
        final AtomicReference<IOException> batchFailure = new AtomicReference<>(null);

        SegmentBatch(File directory, int existingCount, int totalSegments) {
            this.directory = directory;
            this.completed = new AtomicInteger(existingCount);
            this.totalSegments = totalSegments;
        }
    }

    /** Segmento en vuelo de la ventana deslizante de downloadSegments. */
    private static final class SegmentSlot {
        final String name;
        final String url;
        /** 1 = primer intento; 2 = reintento tras colgarse más de 25 s. */
        int attempts = 1;
        Future<?> future;

        SegmentSlot(String[] segment) {
            this.name = segment[0];
            this.url = segment[1];
        }
    }

    /** HTTP 401/403/410 a mitad de descarga: el token temporal del enlace venció. */
    private static final class LinkExpiredException extends IOException {
        LinkExpiredException(String message) { super(message); }
    }

    /** Descarga en segundo plano con reanudación por Range y cifrado al vuelo. */
    private final class DownloadTask implements Runnable {
        /** Renovaciones en caliente por descarga completa (token vencido a
         *  mitad de película): siempre del mismo proveedor bloqueado. */
        private static final int MAX_LINK_RENEWALS = 10;
        /** Intentos por renovación para conseguir enlace fresco del mismo
         *  proveedor bloqueado, esperando 2000 ms entre intentos. */
        private static final int MAX_PROVIDER_LINK_ATTEMPTS = 5;
        private final DownloadRecord record;
        private final StreamInfo info;
        private final CinenovaVault owner;
        private final CountDownLatch finished = new CountDownLatch(1);
        private int linkRenewals = 0;
        // URL local del proxy (http://127.0.0.1:<puerto>/live/<id>/...) con la misma
        // sesión y cabeceras exactas que usa el reproductor; null = sin registrar,
        // "" = descarga directa (objetivo del gateway o proxy no disponible).
        private String proxyBase;
        volatile boolean cancelled;
        volatile HttpURLConnection connection;
        volatile InputStream inputStream;
        // Conexiones vivas de los 3 hilos de segmentos: cancel() y el watchdog
        // de 25 s (abortActiveLinks) las cortan de inmediato al pausar, borrar
        // o abortar el lote.
        private final List<HttpURLConnection> activeLinks = new CopyOnWriteArrayList<>();

        DownloadTask(DownloadRecord record, StreamInfo info, CinenovaVault owner) {
            this.record = record;
            this.info = info;
            this.owner = owner;
        }

        void cancel() {
            cancelled = true;
            closeInput();
        }

        void awaitCleanup() {
            try { finished.await(3, TimeUnit.SECONDS); } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
        }

        @Override
        public void run() {
            try {
                int fullRetries = 0;
                while (!cancelled) {
                    try {
                        downloadOnce();
                        return;
                    } catch (Exception error) {
                        if (cancelled) return;
                        String reason = error.getMessage();
                        if (reason == null || reason.isEmpty()) reason = "Error de descarga";
                        // HTTP 401/403/410: enlace bloqueado o expirado; la cascada pasa
                        // al siguiente candidato en lugar de martillar la misma URL.
                        if (!isPermanentHttpFailure(reason) && fullRetries < 3) {
                            fullRetries += 1;
                            long wait = fullRetries == 1 ? 5000L : fullRetries == 2 ? 15000L : 30000L;
                            Log.d("CinenovaVault", "Reintento completo " + fullRetries + " para " + record.itemId + ": " + reason);
                            record.status = "downloading";
                            record.errorReason = "";
                            owner.syncRecord(record);
                            owner.emitProgress(this, record, "downloading", "downloading");
                            if (!waitRetry(wait)) return;
                            continue;
                        }
                        Log.d("CinenovaVault", "Descarga fallida " + record.itemId + ": " + reason);
                        // Error con los seg_*.ts.cnv intactos en disco y el progreso
                        // actual: Reintentar continúa exactamente desde donde iba.
                        record.status = "error";
                        record.errorReason = reason;
                        owner.syncRecord(record);
                        owner.emitProgress(this, record, "error", "error");
                        return;
                    }
                }
            } finally {
                closeInput();
                // Cancelada (pausa/borrado): el estado final ya lo escribió quien canceló;
                // este sync no debe revivir "downloading" sobre un registro en pausa.
                if (!cancelled) owner.syncRecord(record);
                finished.countDown();
                synchronized (owner.tasks) {
                    if (owner.tasks.get(record.itemId) == this) owner.tasks.remove(record.itemId);
                }
                owner.releaseWakeIfIdle();
            }
        }

        private void downloadOnce() throws Exception {
            File directory = new File(owner.vaultDir, record.itemId);
            if (!directory.exists()) directory.mkdirs();
            Log.d("CinenovaVault", "Iniciando descarga " + info.streamType + " para " + record.itemId);
            record.status = "downloading";
            record.errorReason = "";
            // El punto de partida siempre es lo que ya hay en disco: el porcentaje
            // nunca cae a 0 % ni retrocede al reanudar, reintentar o renovar.
            if ("m3u8".equals(info.streamType)) {
                owner.preserveDiskProgress(record);
            } else {
                File part = new File(directory, "media.cnv.part");
                if (part.exists() && part.length() > VAULT_NONCE_LENGTH) {
                    record.bytesDownloaded = Math.max(record.bytesDownloaded,
                        part.length() - VAULT_NONCE_LENGTH);
                    record.totalBytes = Math.max(record.totalBytes, record.bytesDownloaded);
                }
            }
            owner.syncRecord(record);
            owner.emitProgress(this, record, "downloading", "downloading");
            if ("m3u8".equals(info.streamType)) {
                downloadHls(directory);
            } else {
                downloadMp4(directory);
                record.streamType = "mp4";
            }
            if (cancelled) return;
            record.status = "ready";
            record.progress = 100;
            record.bytesDownloaded = Math.max(record.bytesDownloaded, record.totalBytes);
            record.downloadedAt = System.currentTimeMillis();
            record.expiresAt = record.downloadedAt + VAULT_DAY_MS;
            record.errorReason = "";
            owner.syncRecord(record);
            owner.emitProgress(this, record, "ready", "ready");
        }

        private boolean waitRetry(long millis) {
            try {
                Thread.sleep(millis);
                return !cancelled;
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return false;
            }
        }

        /**
         * Base de descarga por LocalStreamProxy: la sesión que registró la cascada
         * (extractSync para embeds, proxyUrlFor para hls/mp4 directos) con las mismas
         * cabeceras exactas del reproductor y el manifiesto ya reescrito (variantes,
         * EXT-X-KEY, EXT-X-MAP y segmentos /seg?u=...) sin duplicar Origin. Sin sesión
         * registrada (resume de source.json) se registra al vuelo, y los objetivos
         * del propio gateway (que exigen x-api-key en cada conexión) van directos.
         */
        private String downloadBaseUrl() {
            String local = localBase();
            return local.isEmpty() ? info.url : local;
        }

        /** URL local de la sesión activa: la registrada por la cascada o una nueva. */
        private String localBase() {
            String registered = info.proxyUrl == null ? "" : info.proxyUrl.trim();
            return !registered.isEmpty() ? registered : proxyBase();
        }

        /** Registra en LocalStreamProxy la sesión del stream con sus cabeceras
         *  exactas (respaldo cuando la cascada no la trajo ya registrada). */
        private String proxyBase() {
            if (proxyBase != null) return proxyBase;
            proxyBase = proxyUrlFor(info);
            return proxyBase;
        }

        /** Envuelve una URL absoluta del CDN en la sesión local (/seg?u=...) para
         *  que el proxy la pida con las cabeceras y cookies reales del WebView. */
        private String viaProxy(String absoluteUrl) {
            String local = localBase();
            LocalStreamProxy proxy = streamProxy;
            if (local.isEmpty() || absoluteUrl == null || absoluteUrl.isEmpty()) return absoluteUrl;
            String wrapped = proxy == null ? "" : proxy.proxiedUrlFor(local, absoluteUrl);
            return wrapped.isEmpty() ? absoluteUrl : wrapped;
        }

        /** Resuelve una referencia del manifiesto y la envuelve en el proxy local
         *  solo cuando el manifiesto no venía ya reescrito por LocalStreamProxy. */
        private String manifestMediaUrl(String baseUrl, String reference, boolean embedded) {
            String absolute = resolve(baseUrl, reference);
            return embedded ? viaProxy(absolute) : absolute;
        }

        private HttpURLConnection openConnection(String url) throws IOException {
            return openConnection(url, null);
        }

        /**
         * Cabeceras reales de Chrome móvil (nunca Dalvik) + redirecciones manuales
         * 301/302/303/307/308 (hasta 6 saltos) conservando User-Agent y Referer en
         * cada salto y guardando todo Set-Cookie recibido para los siguientes.
         * Muchos CDNs HLS aceptan Referer pero rechazan Origin en descargas directas:
         * ante 403 en un GET de video (.m3u8/.ts/.m4s/.mp4) se reintenta la misma
         * URL sin la cabecera Origin, conservando Referer, User-Agent y Cookie.
         */
        private HttpURLConnection openConnection(String targetUrl, String range) throws IOException {
            HttpURLConnection link = openConnectionOnce(targetUrl, range, true);
            int code = link.getResponseCode();
            if (code == 403 && info.origin != null && !info.origin.isEmpty() && isVideoMediaUrl(targetUrl)) {
                try { link.disconnect(); } catch (Exception ignored) {}
                if (connection == link) connection = null;
                Log.d("CinenovaVault", "HTTP 403 con Origin: reintento sin Origin → " + targetUrl);
                link = openConnectionOnce(targetUrl, range, false);
            }
            return link;
        }

        /** URL de CDN de video (.m3u8/.ts/.m4s/.mp4) para la tolerancia de Origin. */
        private static boolean isVideoMediaUrl(String url) {
            String path = url == null ? "" : url.toLowerCase(Locale.ROOT);
            int queryAt = path.indexOf('?');
            if (queryAt >= 0) path = path.substring(0, queryAt);
            return path.contains(".m3u8") || path.contains(".ts")
                || path.contains(".m4s") || path.contains(".mp4");
        }

        private HttpURLConnection openConnectionOnce(String targetUrl, String range, boolean withOrigin)
                throws IOException {
            String current = targetUrl;
            for (int hop = 0; hop < 6; hop += 1) {
                HttpURLConnection link = (HttpURLConnection) new URL(current).openConnection();
                // Timeouts amplios para redes móviles lentas pero sin colgar
                // para siempre una descarga.
                link.setConnectTimeout(15000);
                link.setReadTimeout(25000);
                link.setInstanceFollowRedirects(false);
                link.setRequestProperty("User-Agent", info.userAgent == null || info.userAgent.isEmpty()
                    ? vaultUserAgent() : info.userAgent);
                link.setRequestProperty("Accept", "*/*");
                link.setRequestProperty("Accept-Language", "es-419,es;q=0.9,en;q=0.8");
                // El respaldo /p/hls del gateway exige la clave activa de la descarga.
                String host = hostOf(current);
                boolean gatewayTarget = isVideoGatewayHost(host)
                    || (info.gatewayUrl != null && !info.gatewayUrl.isEmpty() && host.equals(hostOf(info.gatewayUrl)));
                if (gatewayTarget) {
                    String key = info.gatewayKey == null ? "" : info.gatewayKey.trim();
                    if (key.isEmpty()) key = gatewayApiKey();
                    if (!key.isEmpty()) link.setRequestProperty("x-api-key", key);
                }
                String referer = info.referer == null ? "" : info.referer.trim();
                if (referer.isEmpty()) referer = liveOriginOf(current);
                if (!referer.isEmpty()) link.setRequestProperty("Referer", referer);
                if (withOrigin && info.origin != null && !info.origin.isEmpty()) {
                    link.setRequestProperty("Origin", info.origin);
                }
                String cookie = mergedCookies(info.cookie, cookieForUrl(current));
                if (!cookie.isEmpty()) link.setRequestProperty("Cookie", cookie);
                if (range != null && !range.isEmpty()) link.setRequestProperty("Range", range);
                // La conexión solo se registra en el campo compartido desde los
                // caminos de un hilo (mp4/manifiesto); los hilos de segmentos
                // usan activeLinks para no pisarse entre sí.
                int code = link.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String location = link.getHeaderField("Location");
                    harvestCookies(link);
                    link.disconnect();
                    if (connection == link) connection = null;
                    if (location == null || location.isEmpty()) {
                        throw new IOException("HTTP " + code + " sin Location");
                    }
                    String next = resolve(current, location);
                    Log.d("CinenovaVault", "Redirección " + code + " hacia " + next);
                    current = next;
                    continue;
                }
                return link;
            }
            throw new IOException("Demasiadas redirecciones");
        }

        /** HTTP 401/403/410: la URL está bloqueada o expirada; reintentarla no ayuda. */
        private static boolean isPermanentHttpFailure(String reason) {
            return reason != null && (reason.contains("HTTP 401") || reason.contains("HTTP 403")
                || reason.contains("HTTP 410"));
        }

        /** Estado HTTP de error: 401/403/410 marca el token vencido (renovable a mitad de bajada). */
        private static IOException httpFailure(int code) {
            if (code == 401 || code == 403 || code == 410) {
                return new LinkExpiredException("HTTP " + code + " (token vencido)");
            }
            return new IOException("HTTP " + code);
        }

        /** Combina la cookie de sesión con las que el WebView guardó para la URL. */
        private static String mergedCookies(String... parts) {
            Map<String, String> jar = new LinkedHashMap<>();
            for (String part : parts) {
                if (part == null || part.isEmpty()) continue;
                for (String piece : part.split(";")) {
                    String pair = piece.trim();
                    int at = pair.indexOf('=');
                    if (at <= 0) continue;
                    jar.put(pair.substring(0, at).trim(), pair.substring(at + 1).trim());
                }
            }
            if (jar.isEmpty()) return "";
            StringBuilder out = new StringBuilder();
            for (Map.Entry<String, String> entry : jar.entrySet()) {
                if (out.length() > 0) out.append("; ");
                out.append(entry.getKey()).append('=').append(entry.getValue());
            }
            return out.toString();
        }

        /** Guarda los Set-Cookie de la respuesta en la sesión y en el CookieManager. */
        private void harvestCookies(HttpURLConnection link) {
            try {
                Map<String, List<String>> fields = link.getHeaderFields();
                if (fields == null) return;
                for (Map.Entry<String, List<String>> entry : fields.entrySet()) {
                    String name = entry.getKey();
                    if (name == null || !"Set-Cookie".equalsIgnoreCase(name)) continue;
                    for (String value : entry.getValue()) {
                        if (value == null || value.isEmpty()) continue;
                        String pair = value.split(";", 2)[0].trim();
                        if (pair.indexOf('=') <= 0) continue;
                        info.cookie = mergedCookies(info.cookie, pair);
                        try {
                            CookieManager.getInstance().setCookie(link.getURL().toString(), pair);
                        } catch (Exception ignored) {
                            // CookieManager no disponible en este hilo: basta la sesión.
                        }
                    }
                }
            } catch (Exception ignored) {
                // Sin cabeceras de respuesta: la sesión existente sigue intacta.
            }
        }

        /**
         * MP4 con renovación del enlace: si el token temporal vence a mitad de la
         * bajada (HTTP 401/403/410 con bytes ya descargados), se pide un enlace
         * fresco a /v1/sources y se continúa con Range desde el mismo offset.
         */
        private void downloadMp4(File directory) throws IOException {
            while (!cancelled) {
                try {
                    downloadMp4Attempt(directory);
                    return;
                } catch (LinkExpiredException error) {
                    if (cancelled) return;
                    if (record.bytesDownloaded <= 0 || !renewLink()) throw error;
                }
            }
        }

        private void downloadMp4Attempt(File directory) throws IOException {
            File part = new File(directory, "media.cnv.part");
            byte[] nonce;
            long offset;
            if (part.exists() && part.length() > VAULT_NONCE_LENGTH) {
                nonce = owner.cipher.readNonce(part);
                offset = part.length() - VAULT_NONCE_LENGTH;
            } else {
                nonce = owner.cipher.newNonce();
                owner.cipher.writeHeader(part, nonce);
                offset = 0;
            }
            // Por el proxy local: el CDN recibe exactamente las cabeceras del reproductor.
            HttpURLConnection link = openConnection(downloadBaseUrl(), "bytes=" + offset + "-");
            connection = link;
            int code = link.getResponseCode();
            if (code < 200 || code >= 300) throw httpFailure(code);
            String contentType = link.getContentType() == null ? "" : link.getContentType().toLowerCase(Locale.ROOT);
            if (contentType.contains("text/html")) {
                // Página de error en vez de video: la cascada pasa al siguiente candidato.
                throw new IOException("HTTP " + code + " con página HTML");
            }
            long declared = link.getContentLengthLong();
            if (code == 200 && offset > 0) {
                offset = 0;
                owner.cipher.writeHeader(part, nonce);
            }
            // Total declarado por el servidor (o el ya registrado si no declara):
            // totalBytes queda siempre >= bytesDownloaded, sin "26 MB / 23 MB".
            record.totalBytes = declared >= 0
                ? Math.max(offset + declared, record.bytesDownloaded)
                : Math.max(record.totalBytes, record.bytesDownloaded);
            InputStream stream = link.getInputStream();
            inputStream = stream;
            RandomAccessFile output = new RandomAccessFile(part, "rw");
            try {
                output.seek(VAULT_NONCE_LENGTH + offset);
                byte[] buffer = new byte[65536];
                byte[] encoded = new byte[65536];
                long position = offset;
                long last = System.currentTimeMillis();
                int read;
                while (!cancelled && (read = stream.read(buffer)) != -1) {
                    owner.cipher.crypt(buffer, read, encoded, position, nonce);
                    output.write(encoded, 0, read);
                    position += read;
                    // Progreso estrictamente monótono; 1 MB bajado fija el proveedor.
                    record.bytesDownloaded = Math.max(record.bytesDownloaded, position);
                    if (record.totalBytes < position) record.totalBytes = position;
                    record.progress = record.totalBytes > 0
                        ? Math.max(record.progress, (int) Math.min(99, position * 100 / record.totalBytes))
                        : record.progress;
                    long now = System.currentTimeMillis();
                    if (now - last >= 500) {
                        lockProviderIfNeeded(0);
                        owner.syncRecord(record);
                        owner.emitProgress(this, record, "downloading", "downloading");
                        last = now;
                    }
                }
                // El proxy cierra el socket si el CDN aborta: un EOF temprano no es
                // fin de archivo; se lanza para reanudar con Range desde este punto.
                if (!cancelled && declared > 0 && position - offset < declared) {
                    throw new IOException("unexpected end of stream (" + position + "/" + declared + ")");
                }
            } finally {
                output.close();
            }
            if (cancelled) return;
            File finalFile = new File(directory, "media.cnv");
            if (finalFile.exists() && !finalFile.delete()) throw new IOException("No se pudo reemplazar el archivo");
            if (!part.renameTo(finalFile)) throw new IOException("No se pudo finalizar el archivo");
        }

        /**
         * HLS con reanudación real por segmento y renovación en caliente: los
         * segmentos ya guardados no se vuelven a pedir por red, y si el token
         * vence a mitad de película (HTTP 401/403/410) se renueva la sesión del
         * mismo proveedor (hasta 4 veces, sin marcar error al usuario) y se
         * sigue bajando exactamente desde los .ts.cnv que faltan.
         */
        private void downloadHls(File directory) throws IOException {
            while (!cancelled) {
                try {
                    // Cada intento parte de los segmentos guardados en disco: el
                    // progreso registrado nunca se resetea a 0 ni retrocede.
                    owner.preserveDiskProgress(record);
                    if (info.autoSegments) {
                        downloadAutoHls(directory);
                    } else {
                        downloadHlsAttempt(directory);
                    }
                    return;
                } catch (LinkExpiredException error) {
                    if (cancelled) return;
                    // Sin bytes previos no hay nada que conservar: la cascada
                    // pasa al siguiente candidato en lugar de martillar.
                    if (record.bytesDownloaded <= 0 || !renewLink()) throw error;
                }
            }
        }

        /**
         * Renovación del enlace vencido: hasta 5 intentos esperando 2000 ms
         * entre ellos, aceptando únicamente un enlace del mismo proveedor
         * (el bloqueado cuando ya bajó 3 segmentos válidos o 1 MB). Nunca
         * cambia de servidor ni borra lo descargado; si el proveedor no
         * responde, la tarea se detiene en error con los .ts.cnv intactos.
         * Actualiza source.json con el enlace fresco y sigue por los
         * segmentos que faltan.
         */
        private boolean renewLink() {
            if (linkRenewals >= MAX_LINK_RENEWALS) {
                Log.d("CinenovaVault", "Renovaciones agotadas para " + record.itemId);
                return false;
            }
            if (cascadeStoppedForTask()) return false;
            String required = owner.lockedProviderOf(record);
            if (required.isEmpty()) required = info.provider == null ? "" : info.provider.trim();
            for (int attempt = 1; attempt <= MAX_PROVIDER_LINK_ATTEMPTS; attempt += 1) {
                if (cancelled || cascadeStoppedForTask()) return false;
                if (attempt > 1 && !waitRetry(2000L)) return false;
                StreamInfo fresh = owner.renewStreamLink(record, info, required);
                if (fresh == null || fresh.url == null || fresh.url.isEmpty()) continue;
                // El nuevo enlace debe servir el mismo tipo de stream que se bajaba.
                if (fresh.streamType != null && info.streamType != null
                        && !fresh.streamType.equals(info.streamType)) {
                    Log.d("CinenovaVault", "Renovación de otro tipo (" + fresh.streamType + "); se rechaza");
                    continue;
                }
                linkRenewals += 1;
                info.url = fresh.url;
                info.referer = fresh.referer;
                info.origin = fresh.origin;
                info.userAgent = fresh.userAgent;
                info.cookie = fresh.cookie;
                // El proveedor viaja con el enlace: prioridad si el token vuelve a vencer.
                info.provider = fresh.provider == null ? "" : fresh.provider;
                info.manifestText = fresh.manifestText == null ? "" : fresh.manifestText;
                info.segmentUrl = fresh.segmentUrl == null ? "" : fresh.segmentUrl;
                info.autoSegments = fresh.autoSegments;
                info.proxyUrl = fresh.proxyUrl == null ? "" : fresh.proxyUrl;
                // El enlace cambió: la sesión del proxy se registra de nuevo con las
                // cabeceras exactas frescas (no se reutiliza la sesión anterior).
                proxyBase = null;
                try {
                    writeText(new File(new File(owner.vaultDir, record.itemId), "source.json"),
                        info.toJson().toString());
                } catch (IOException error) {
                    Log.d("CinenovaVault", "source.json no se pudo renovar: " + error.getMessage());
                }
                Log.d("CinenovaVault", "Enlace renovado (" + linkRenewals + "/" + MAX_LINK_RENEWALS
                    + ", intento " + attempt + ") para " + record.itemId
                    + " (" + required + "): " + info.url);
                owner.syncRecord(record);
                owner.emitProgress(this, record, "downloading", "downloading");
                return true;
            }
            Log.d("CinenovaVault", "El proveedor " + required + " no respondió tras "
                + MAX_PROVIDER_LINK_ATTEMPTS + " intentos para " + record.itemId);
            return false;
        }

        /** true si el usuario pausó o borró la descarga mientras se renovaba el enlace. */
        private boolean cascadeStoppedForTask() {
            DownloadRecord current = owner.findRecord(record.itemId);
            return current == null || "paused".equals(current.status);
        }

        private void downloadHlsAttempt(File directory) throws IOException {
            boolean embedded = info.manifestText != null && !info.manifestText.isEmpty();
            // Playlist HTTP por el proxy local: el manifiesto llega ya reescrito
            // (variantes, llaves, mapas y segmentos apuntan a /seg?u=...) y el CDN
            // recibe exactamente las cabeceras y cookies que usó el reproductor.
            String playlist = embedded ? info.manifestText : fetchText(downloadBaseUrl());
            String baseUrl = embedded ? info.url : downloadBaseUrl();
            Log.d("CinenovaVault", "Descargando HLS (" + (embedded ? "manifiesto Blob" : "playlist HTTP") + "): " + info.url);
            owner.emitProgress(this, record, "downloading", "downloading");
            if (playlist.contains("#EXT-X-STREAM-INF")) {
                String variant = bestHlsVariant(playlist, baseUrl);
                if (variant != null && !variant.equals(baseUrl)) {
                    if (embedded) {
                        // El manifiesto Blob trae URLs del CDN: se envuelven en el
                        // proxy y el resto ya viene reescrito por LocalStreamProxy.
                        variant = viaProxy(variant);
                        embedded = false;
                    }
                    baseUrl = variant;
                    playlist = fetchText(variant);
                    Log.d("CinenovaVault", "Variante HLS elegida: " + variant);
                }
            }
            String[] lines = playlist.split("\\r?\\n");
            // Plan de descarga en una sola pasada: llave/mapa se piden al vuelo
            // (son diminutos) y los segmentos se clasifican entre los ya guardados
            // en disco (no se vuelven a pedir) y los pendientes (hilos adaptativos).
            List<String> localLines = new ArrayList<>();
            List<String[]> pending = new ArrayList<>();
            int index = 0;
            int totalSegments = 0;
            int doneSegments = 0;
            long existingBytes = 0;
            for (String raw : lines) {
                String line = raw.trim();
                if (line.isEmpty()) continue;
                if (line.startsWith("#EXT-X-KEY")) {
                    if (line.toUpperCase(Locale.ROOT).contains("METHOD=AES-128")) {
                        String uri = attribute(line, "URI");
                        if (uri != null && !uri.isEmpty()) {
                            byte[] key = fetchBytesWithRetries(manifestMediaUrl(baseUrl, uri, embedded));
                            if (key.length > 0) owner.cipher.writeEncrypted(new File(directory, "key.bin.cnv"), key);
                        }
                    }
                    localLines.add(line.replaceAll("URI=\"[^\"]*\"", "URI=\"key\""));
                } else if (line.startsWith("#EXT-X-MAP")) {
                    // Segmento de inicialización fMP4: mismas cabeceras que el manifiesto.
                    String uri = attribute(line, "URI");
                    if (uri != null && !uri.isEmpty()) {
                        byte[] map = fetchBytesWithRetries(manifestMediaUrl(baseUrl, uri, embedded));
                        if (map.length > 0) owner.cipher.writeEncrypted(new File(directory, "map.bin.cnv"), map);
                    }
                    localLines.add(line.replaceAll("URI=\"[^\"]*\"", "URI=\"map\""));
                } else if (!line.startsWith("#")) {
                    totalSegments += 1;
                    String name = String.format(Locale.ROOT, "seg_%05d.ts", index++);
                    File existing = new File(directory, name + ".cnv");
                    // Segmento completo ya guardado (>512 B tras el nonce): no se
                    // vuelve a pedir por red; pausar/reintentar/renovar retoma aquí.
                    if (existing.exists() && existing.length() > VAULT_NONCE_LENGTH + 512) {
                        existingBytes += existing.length() - VAULT_NONCE_LENGTH;
                        doneSegments += 1;
                        localLines.add(name);
                        continue;
                    }
                    pending.add(new String[]{name, manifestMediaUrl(baseUrl, line, embedded)});
                    localLines.add(name);
                } else {
                    localLines.add(line);
                }
            }
            if (totalSegments == 0) throw new IOException("Playlist HLS sin segmentos");
            // Reconteo monótono: bytes reales en disco, total estimado por
            // segmentos completados y porcentaje que nunca retrocede.
            updateMonotonicProgress(existingBytes, 0L, doneSegments, totalSegments);
            // Descarga a máxima velocidad (3 hilos y 0 ms de pausa; freno
            // automático de 120 ms solo si el CDN corta segmentos), .tmp +
            // rename atómico; devuelve los segmentos finales que hubo que omitir.
            int skippedTail = 0;
            if (!pending.isEmpty() && !cancelled) {
                skippedTail = downloadSegments(directory, pending,
                    existingBytes, doneSegments, totalSegments);
            }
            if (cancelled) return;
            if (skippedTail > 0) {
                // >=97% completado y solo los últimos 1-2 segmentos vacíos en
                // origen: se quitan del índice local y la descarga queda lista.
                for (int drop = 0; drop < skippedTail; drop += 1) {
                    for (int i = localLines.size() - 1; i >= 0; i -= 1) {
                        if (!localLines.get(i).startsWith("#")) {
                            localLines.remove(i);
                            break;
                        }
                    }
                }
                record.progress = 100;
            }
            // Todos los segmentos en disco: índice local cifrado y peso real.
            StringBuilder localPlaylist = new StringBuilder();
            for (String line : localLines) localPlaylist.append(line).append('\n');
            owner.cipher.writeEncrypted(new File(directory, "index.m3u8.cnv"),
                localPlaylist.toString().getBytes(StandardCharsets.UTF_8));
            record.streamType = "m3u8";
            // Terminada la descarga el peso real es lo bajado (no el estimado).
            record.totalBytes = record.bytesDownloaded;
        }

        /**
         * Descarga de segmentos a máxima velocidad por defecto: 3 hilos y 0 ms
         * de pausa para todos los proveedores. El freno automático
         * (throttleLevel) activa una pausa corta de 120 ms entre segmentos solo
         * si el CDN entrega un segmento vacío (0 bytes/HTML) o responde HTTP
         * 429/503 en este lote, sin frenar las descargas que van rápidas.
         * Cada segmento se espera con un límite estricto de 25 s
         * (future.get): si lo supera se cancela el futuro (cancel(true)), se
         * cortan los sockets abiertos (abortActiveLinks) y se reintenta una
         * vez; a la segunda colgada se dispara LinkExpiredException y
         * renewLink() renueva la sesión fresca del mismo proveedor bloqueado
         * sin perder los .ts.cnv ya guardados. Protecciones intactas: un
         * segmento vacío se reintenta hasta 3 veces esperando 4000 ms; si el
         * CDN sigue cortando se esperan 8000 ms y se renueva; con >=2 fallos
         * 401/403/410 también se renueva; y con >=97% completado los últimos
         * 1-2 vacíos en origen se omiten y la descarga se cierra como lista.
         */
        private int downloadSegments(File directory, List<String[]> pending,
                                     long existingBytes, int existingCount, int totalSegments)
                throws IOException {
            // Descarga rápida por defecto: 3 hilos concurrentes y 0 ms de pausa
            // para todos los proveedores (máxima velocidad de red). El freno
            // automático de 120 ms (throttleLevel) solo se activa si el CDN
            // entrega un segmento vacío o responde HTTP 429/503 en este lote.
            final int threads = 3;
            Log.d("CinenovaVault", "Segmentos de " + record.itemId + " (" + info.provider
                + "): " + threads + " hilos, pausa adaptativa 0/120 ms");
            final ExecutorService pool = Executors.newFixedThreadPool(threads);
            final SegmentBatch batch = new SegmentBatch(directory, existingCount, totalSegments);
            // Ventana deslizante de hasta `threads` segmentos en vuelo: cada
            // futuro se espera con future.get en porciones de 500 ms (90 s
            // estrictos en total) para redes móviles lentas sin colgar la descarga.
            final Deque<SegmentSlot> window = new ArrayDeque<>();
            int cursor = 0;
            long last = System.currentTimeMillis();
            try {
                while ((cursor < pending.size() || !window.isEmpty())
                        && !cancelled && !batch.linkExpired.get() && batch.batchFailure.get() == null) {
                    updateMonotonicProgress(existingBytes, batch.newBytes.get(),
                        batch.completed.get(), totalSegments);
                    long now = System.currentTimeMillis();
                    if (!cancelled && now - last >= 500) {
                        owner.syncRecord(record);
                        owner.emitProgress(this, record, "downloading", "downloading");
                        last = now;
                    }
                    while (window.size() < threads && cursor < pending.size()) {
                        SegmentSlot slot = new SegmentSlot(pending.get(cursor));
                        slot.future = pool.submit(() -> runSegmentJob(batch, slot));
                        window.add(slot);
                        cursor += 1;
                    }
                    SegmentSlot head = window.peek();
                    boolean completed = false;
                    for (int slices = 0; slices < 180; slices += 1) {
                        try {
                            head.future.get(500L, TimeUnit.MILLISECONDS);
                            completed = true;
                            break;
                        } catch (TimeoutException sliceTimeout) {
                            // 180 porciones de 500 ms = 90 s estrictos por segmento.
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                            cancelled = true;
                            break;
                        } catch (ExecutionException execution) {
                            Throwable cause = execution.getCause() == null ? execution : execution.getCause();
                            IOException failure = cause instanceof IOException ? (IOException) cause
                                : new IOException(cause.getMessage() == null ? "Error de segmento" : cause.getMessage());
                            if (batch.batchFailure.compareAndSet(null, failure)) {
                                Log.d("CinenovaVault", "Segmento fallido (" + head.name + "): " + failure.getMessage());
                            }
                            break;
                        }
                        if (cancelled || batch.linkExpired.get() || batch.batchFailure.get() != null) break;
                        updateMonotonicProgress(existingBytes, batch.newBytes.get(),
                            batch.completed.get(), totalSegments);
                        now = System.currentTimeMillis();
                        if (now - last >= 500) {
                            owner.syncRecord(record);
                            owner.emitProgress(this, record, "downloading", "downloading");
                            last = now;
                        }
                    }
                    window.poll();
                    if (completed || cancelled) continue;
                    if (batch.linkExpired.get() || batch.batchFailure.get() != null) break;
                    // El segmento superó los 90 s: se cancela el futuro, se cortan
                    // los sockets abiertos en ese instante y se reintenta una vez;
                    // a la segunda, LinkExpiredException renueva la sesión fresca
                    // del mismo proveedor bloqueado sin perder los .ts.cnv.
                    head.future.cancel(true);
                    abortActiveLinks();
                    if (head.attempts >= 2) {
                        batch.renewReason.compareAndSet(null,
                            "Segmento colgado más de 90 s (" + head.name + ")");
                        batch.linkExpired.set(true);
                        Log.d("CinenovaVault", "Segmento colgado dos veces (" + head.name
                            + "); se renueva la sesión del mismo proveedor");
                        break;
                    }
                    head.attempts += 1;
                    Log.d("CinenovaVault", "Segmento colgado >90 s (" + head.name
                        + "); sockets abortados, reintento " + head.attempts);
                    head.future = pool.submit(() -> runSegmentJob(batch, head));
                    window.push(head);
                }
            } finally {
                // Interrumpe los workers restantes y corta cualquier socket de
                // segmento aún en vuelo: ningún hilo queda bloqueado para siempre.
                pool.shutdownNow();
                if (!window.isEmpty()) abortActiveLinks();
            }
            if (cancelled) return batch.skippedTail.get();
            // Contabilización final exacta antes de generar el índice local.
            updateMonotonicProgress(existingBytes, batch.newBytes.get(), batch.completed.get(), totalSegments);
            if (batch.linkExpired.get()) throw new LinkExpiredException(batch.renewReason.get());
            // Un único 401/403/410 aislado no renueva el token: el lote se reintenta
            // desde los segmentos en disco y ese segmento suelto se vuelve a pedir.
            if (!batch.expiredSegments.isEmpty()) {
                throw new IOException("Segmento aislado rechazado (" + batch.expiredSegments.get(0) + ")");
            }
            IOException failure = batch.batchFailure.get();
            if (failure != null) throw failure;
            return batch.skippedTail.get();
        }

        /** Worker de un segmento del lote: los fallos se registran en
         *  batch.batchFailure salvo cuando el watchdog ya reintenta el slot. */
        private void runSegmentJob(SegmentBatch batch, SegmentSlot slot) {
            // Generación del intento: si el watchdog cancela este futuro y
            // reenvía el segmento, el fallo del intento viejo se ignora.
            final int generation = slot.attempts;
            final String name = slot.name;
            final String url = slot.url;
            if (cancelled || batch.linkExpired.get() || batch.batchFailure.get() != null) return;
            try {
                byte[] bytes = null;
                boolean valid = false;
                boolean isolatedExpired = false;
                // Segmento vacío (0 B, <188 B) o HTML: el CDN cortó la
                // descarga; se reintenta hasta 3 veces esperando 4000 ms.
                for (int attempt = 0; attempt < 4 && !valid && !isolatedExpired; attempt += 1) {
                    if (cancelled || batch.linkExpired.get()) return;
                    if (attempt > 0 && !waitRetry(4000L)) throw new IOException("Descarga cancelada");
                    try {
                        bytes = fetchSegment(url);
                    } catch (LinkExpiredException error) {
                        // Token vencido: solo renueva si fallan >=2 distintos.
                        if (!batch.expiredSegments.contains(name)) batch.expiredSegments.add(name);
                        if (batch.expiredSegments.size() >= 2) {
                            batch.renewReason.compareAndSet(null, "HTTP 403 (token vencido)");
                            batch.linkExpired.set(true);
                        }
                        isolatedExpired = true;
                        break;
                    } catch (IOException error) {
                        // HTTP 429/503: el CDN está saturado; se activa el freno
                        // corto de 120 ms entre segmentos de este lote.
                        String detail = error.getMessage() == null ? "" : error.getMessage();
                        if (detail.contains("HTTP 429") || detail.contains("HTTP 503")) {
                            batch.throttleLevel.compareAndSet(0, 1);
                        }
                        throw error;
                    }
                    valid = bytes.length >= 188 && bytes[0] != '<';
                    if (!valid) {
                        // Segmento vacío (0 bytes) o cortado: freno estabilizador.
                        batch.throttleLevel.compareAndSet(0, 1);
                        Log.d("CinenovaVault", "Segmento vacío o con HTML (" + bytes.length
                            + " B, intento " + (attempt + 1) + "/4): " + url);
                    }
                }
                // 401/403/410 aislado: se reevalúa al final sin abortar el lote.
                if (isolatedExpired || batch.linkExpired.get()) return;
                if (!valid) {
                    int index = Integer.parseInt(name.substring(4, name.length() - 3));
                    // Final de la lista con >=97% completado: los últimos
                    // 1-2 segmentos están vacíos en origen y se omiten.
                    if (batch.completed.get() * 100L >= 97L * batch.totalSegments
                            && index >= batch.totalSegments - 2) {
                        Log.d("CinenovaVault", "Segmento final vacío en origen; se omite (" + name + ")");
                        batch.skippedTail.incrementAndGet();
                        return;
                    }
                    // Límite temporal del CDN: 8000 ms y renovación automática
                    // del enlace del mismo proveedor (los .ts.cnv no se tocan).
                    if (!waitRetry(8000L)) throw new IOException("Descarga cancelada");
                    batch.renewReason.compareAndSet(null, "Segmento vacío o truncado (anti-leech)");
                    batch.linkExpired.set(true);
                    return;
                }
                // .tmp + rename: sin archivos truncados al pausar o cortar.
                File tmp = new File(batch.directory, name + ".cnv.tmp");
                owner.cipher.writeEncrypted(tmp, bytes);
                File target = new File(batch.directory, name + ".cnv");
                if (target.exists()) target.delete();
                if (!tmp.renameTo(target)) throw new IOException("No se pudo finalizar " + name);
                batch.newBytes.addAndGet(bytes.length);
                batch.completed.incrementAndGet();
                // 3 segmentos válidos o 1 MB bajado: proveedor fijado (bloqueo).
                lockProviderIfNeeded(batch.completed.get());
                // Freno automático: 120 ms solo si este lote ya vio un segmento
                // vacío o un HTTP 429/503; 0 ms mientras todo va rápido.
                if (batch.throttleLevel.get() > 0 && !waitRetry(120L)) {
                    throw new IOException("Descarga cancelada");
                }
            } catch (IOException error) {
                // El watchdog ya canceló y reintentó este slot: el fallo del
                // intento viejo no cuenta como error del lote.
                if (slot.attempts != generation) return;
                if (batch.batchFailure.compareAndSet(null, error)) {
                    Log.d("CinenovaVault", "Segmento fallido (" + name + "): " + error.getMessage());
                }
            }
        }

        /**
         * GET de un segmento con reintentos propios (hasta 5 intentos, esperas
         * de 700/1500/3000/5000 ms ante errores de red, SocketTimeoutException
         * o HTTP 429/500/502/503/504), sin tocar la conexión compartida del
         * mp4/manifiesto: cada hilo registra su conexión en activeLinks para
         * que cancel() la corte de inmediato. El token vencido (401/403/410)
         * sube al instante sin gastar reintentos.
         */
        private byte[] fetchSegment(String url) throws IOException {
            IOException last = null;
            for (int attempt = 0; attempt < 5; attempt += 1) {
                if (attempt > 0) {
                    long wait = attempt == 1 ? 700L : attempt == 2 ? 1500L
                        : attempt == 3 ? 3000L : 5000L;
                    if (!waitRetry(wait)) throw new IOException("Descarga cancelada");
                }
                if (cancelled) throw new IOException("Descarga cancelada");
                HttpURLConnection link = null;
                // Keep-Alive: true solo con el cuerpo leído hasta EOF; los errores
                // cortan la conexión para no reutilizar un socket en mal estado.
                boolean keepAlive = false;
                try {
                    link = openConnection(url);
                    activeLinks.add(link);
                    int code = link.getResponseCode();
                    if (code == 401 || code == 403 || code == 410) throw httpFailure(code);
                    // Solo 200/206: cualquier otra respuesta se desconecta
                    // (keepAlive sigue false) para no dejar sockets colgados.
                    if (code != 200 && code != 206) throw new IOException("HTTP " + code);
                    try (InputStream stream = link.getInputStream()) {
                        java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
                        // Búfer de 32 KB: menos vueltas de lectura por fragmento.
                        byte[] buffer = new byte[32768];
                        int read;
                        while (!cancelled && (read = stream.read(buffer)) != -1) output.write(buffer, 0, read);
                        if (cancelled) throw new IOException("Descarga cancelada");
                        long expected = link.getContentLengthLong();
                        if (expected > 0 && output.size() < expected) {
                            throw new IOException("unexpected end of stream (" + output.size() + "/" + expected + ")");
                        }
                        keepAlive = true;
                        return output.toByteArray();
                    }
                } catch (IOException error) {
                    last = error;
                    // Siempre disconnect() en el catch: sin EOF limpio el socket
                    // quedaría colgado en el pool Keep-Alive del sistema.
                    if (link != null) try { link.disconnect(); } catch (Exception ignored) {}
                    if (error instanceof LinkExpiredException) throw error;
                } finally {
                    if (link != null) {
                        activeLinks.remove(link);
                        // 200 OK con cuerpo completo: sin disconnect() para que
                        // Android reutilice la conexión TLS con el CDN.
                        if (!keepAlive) try { link.disconnect(); } catch (Exception ignored) {}
                    }
                }
            }
            throw last == null ? new IOException("Error de segmento") : last;
        }

        private void downloadAutoHls(File directory) throws IOException {
            String first = info.segmentUrl == null || info.segmentUrl.isEmpty() ? info.url : info.segmentUrl;
            int queryAt = first.indexOf('?');
            String query = queryAt >= 0 ? first.substring(queryAt) : "";
            String base = queryAt >= 0 ? first.substring(0, queryAt) : first;
            Matcher matcher = Pattern.compile("^(.*?)(\\d+)([^\\d]*)$").matcher(base);
            if (!matcher.find()) throw new IOException("Segmento HLS sin numeración");
            String prefix = matcher.group(1);
            String digits = matcher.group(2);
            String suffix = matcher.group(3);
            int start = Integer.parseInt(digits);
            int width = digits.length();
            List<String> lines = new ArrayList<>();
            lines.add("#EXTM3U");
            lines.add("#EXT-X-VERSION:3");
            lines.add("#EXT-X-TARGETDURATION:10");
            lines.add("#EXT-X-MEDIA-SEQUENCE:0");
            int index = 0;
            long autoBytes = 0;
            long last = System.currentTimeMillis();
            for (int number = start; number < start + 3000; number += 1) {
                if (cancelled) return;
                String formatted = String.format(Locale.ROOT, "%0" + width + "d", number);
                // Cada segmento se pide por el proxy local con las cabeceras exactas.
                String url = viaProxy(prefix + formatted + suffix + query);
                String name = String.format(Locale.ROOT, "seg_%05d.ts", index++);
                File existing = new File(directory, name + ".cnv");
                if (existing.exists() && existing.length() > VAULT_NONCE_LENGTH + 512) {
                    lines.add("#EXTINF:1.0,");
                    lines.add(name);
                    // Se recontabiliza desde el disco con un acumulador propio:
                    // nunca se suma dos veces lo ya descargado ni cae a 0.
                    autoBytes += existing.length() - VAULT_NONCE_LENGTH;
                    record.bytesDownloaded = Math.max(record.bytesDownloaded, autoBytes);
                    record.totalBytes = Math.max(record.totalBytes, record.bytesDownloaded);
                    continue;
                }
                byte[] segment = fetchBytesOptional(url);
                if (segment == null || segment.length == 0) break;
                if (segment.length <= 512 || segment[0] == '<') {
                    Log.d("CinenovaVault", "Segmento auto-HLS inválido (" + segment.length + " B): " + url);
                    break;
                }
                owner.cipher.writeEncrypted(existing, segment);
                lines.add("#EXTINF:1.0,");
                lines.add(name);
                autoBytes += segment.length;
                record.bytesDownloaded = Math.max(record.bytesDownloaded, autoBytes);
                record.totalBytes = Math.max(record.totalBytes, record.bytesDownloaded);
                record.progress = Math.max(record.progress, Math.min(99, index));
                // 3 segmentos válidos o 1 MB bajado: proveedor fijado (bloqueo).
                lockProviderIfNeeded(index);
                long now = System.currentTimeMillis();
                if (now - last >= 500) {
                    owner.syncRecord(record);
                    owner.emitProgress(this, record, "downloading", "downloading");
                    last = now;
                }
            }
            if (index == 0) throw new IOException("Secuencia HLS sin segmentos");
            lines.add("#EXT-X-ENDLIST");
            StringBuilder playlist = new StringBuilder();
            for (String line : lines) playlist.append(line).append('\n');
            owner.cipher.writeEncrypted(new File(directory, "index.m3u8.cnv"),
                playlist.toString().getBytes(StandardCharsets.UTF_8));
            record.streamType = "m3u8";
            // Terminada la secuencia el peso real es lo bajado (no el estimado).
            record.totalBytes = record.bytesDownloaded;
        }

        /** Segmento válido: >512 bytes y sin página HTML; evita guardar errores como video. */
        private void requireValidSegment(byte[] segment, String url) throws IOException {
            if (segment.length <= 512) {
                Log.d("CinenovaVault", "Segmento descartado (" + segment.length + " B): " + url);
                throw new IOException("Segmento vacío o truncado");
            }
            if (segment[0] == '<') {
                Log.d("CinenovaVault", "Segmento con HTML en vez de video: " + url);
                throw new IOException("El servidor devolvió una página de error");
            }
        }

        /** Progreso estrictamente monótono: el total se estima con los bytes y
         *  segmentos ya completados (nunca "26 MB / 23 MB"), totalBytes queda
         *  siempre >= bytesDownloaded y el porcentaje jamás retrocede. */
        private void updateMonotonicProgress(long existingBytes, long newBytes,
                                             int completedSegments, int totalSegments) {
            long currentBytes = existingBytes + newBytes;
            long estimatedTotal = completedSegments > 0
                ? Math.max(currentBytes, (currentBytes * totalSegments) / completedSegments)
                : Math.max(record.totalBytes, currentBytes);
            record.bytesDownloaded = Math.max(record.bytesDownloaded, currentBytes);
            record.totalBytes = Math.max(estimatedTotal, record.bytesDownloaded);
            record.progress = Math.max(record.progress,
                (int) Math.min(99, completedSegments * 100L / totalSegments));
        }

        /** Fija el proveedor (bloqueo) en cuanto hay 3 segmentos válidos o 1 MB
         *  bajados: a partir de ahí la descarga nunca cambia de servidor. */
        private void lockProviderIfNeeded(int completedSegments) {
            String candidate = info.provider == null ? "" : info.provider.trim();
            if (candidate.isEmpty()) candidate = hostLabel(info.url == null ? "" : info.url);
            if (candidate.isEmpty()) return;
            String current = record.provider == null ? "" : record.provider.trim();
            if (candidate.equalsIgnoreCase(current)) return;
            if (completedSegments >= 3 || record.bytesDownloaded >= 1_000_000L) {
                record.provider = candidate;
                owner.syncRecord(record);
                Log.d("CinenovaVault", "Proveedor fijado para " + record.itemId + ": " + candidate);
            }
        }

        /**
         * Mejor variante #EXT-X-STREAM-INF del master (BANDWIDTH×10 + resolución);
         * null si el playlist no trae variantes.
         */
        private static String bestHlsVariant(String playlist, String baseUrl) {
            if (!playlist.contains("#EXT-X-STREAM-INF")) return null;
            String[] lines = playlist.split("\\r?\\n");
            String variant = null;
            long bestScore = -1;
            for (int position = 0; position < lines.length; position += 1) {
                String info = lines[position].trim();
                if (!info.startsWith("#EXT-X-STREAM-INF")) continue;
                String candidate = null;
                for (int next = position + 1; next < lines.length; next += 1) {
                    String possible = lines[next].trim();
                    if (!possible.isEmpty() && !possible.startsWith("#")) { candidate = possible; break; }
                }
                if (candidate == null) continue;
                long bandwidth = 0;
                Matcher bandwidthMatch = Pattern.compile("BANDWIDTH=(\\d+)").matcher(info);
                if (bandwidthMatch.find()) {
                    try { bandwidth = Long.parseLong(bandwidthMatch.group(1)); } catch (Exception ignored) {}
                }
                long area = 0;
                Matcher resolutionMatch = Pattern.compile("RESOLUTION=(\\d+)x(\\d+)").matcher(info);
                if (resolutionMatch.find()) {
                    try {
                        area = Long.parseLong(resolutionMatch.group(1)) * Long.parseLong(resolutionMatch.group(2));
                    } catch (Exception ignored) {}
                }
                long score = bandwidth * 10 + area;
                if (score > bestScore) { bestScore = score; variant = resolve(baseUrl, candidate); }
            }
            return variant;
        }

        /** Primer segmento del media playlist (sin comentarios ni etiquetas). */
        private static String firstMediaLine(String playlist) {
            for (String raw : playlist.split("\\r?\\n")) {
                String line = raw.trim();
                if (!line.isEmpty() && !line.startsWith("#")) return line;
            }
            return null;
        }

        /**
         * Validación del candidato dentro de su mismo intento: descarga el Master
         * Playlist, resuelve la variante (#EXT-X-STREAM-INF) y comprueba que el
         * primer segmento (seg_00000) llegue con HTTP 200/206, >512 bytes y sin
         * HTML. null = servidor válido; si no, "HTTP 403 · Vimeos (segmento)".
         */
        String probeStream(String label) {
            String[] stage = {"master"};
            try {
                if ("m3u8".equals(info.streamType)) {
                    probeHlsFirstSegment(stage);
                } else {
                    stage[0] = "archivo";
                    probeMp4File();
                }
                return null;
            } catch (IOException error) {
                return probeDetail(error, label, stage[0]);
            } finally {
                closeInput();
            }
        }

        private void probeHlsFirstSegment(String[] stage) throws IOException {
            boolean embedded = info.manifestText != null && !info.manifestText.isEmpty();
            // Validación por el proxy local: mismas cabeceras exactas que la descarga.
            String playlist = embedded ? info.manifestText : fetchText(downloadBaseUrl());
            if (!playlist.contains("#EXTM3U")) {
                throw new IOException("Respuesta sin playlist HLS");
            }
            String baseUrl = embedded ? info.url : downloadBaseUrl();
            if (!info.autoSegments) {
                String variant = bestHlsVariant(playlist, baseUrl);
                if (variant != null && !variant.equals(baseUrl)) {
                    stage[0] = "variante";
                    if (embedded) {
                        // El manifiesto Blob trae URLs del CDN: se envuelven en el proxy.
                        variant = viaProxy(variant);
                        embedded = false;
                    }
                    playlist = fetchText(variant);
                    if (!playlist.contains("#EXTM3U")) {
                        throw new IOException("Variante sin playlist HLS");
                    }
                    baseUrl = variant;
                }
            }
            stage[0] = "segmento";
            String url = info.autoSegments
                ? (info.segmentUrl == null || info.segmentUrl.isEmpty() ? info.url : info.segmentUrl)
                : firstMediaLine(playlist);
            if (url == null || url.isEmpty()) throw new IOException("Playlist HLS sin segmentos");
            url = info.autoSegments ? viaProxy(url) : manifestMediaUrl(baseUrl, url, embedded);
            requireValidSegment(fetchBytes(url), url);
        }

        private void probeMp4File() throws IOException {
            // Por el proxy local: el CDN recibe exactamente las cabeceras del reproductor.
            HttpURLConnection link = openConnection(downloadBaseUrl(), "bytes=0-1023");
            connection = link;
            int code;
            try {
                code = link.getResponseCode();
                if (code != 200 && code != 206) throw httpFailure(code);
                String type = link.getContentType() == null ? "" : link.getContentType().toLowerCase(Locale.ROOT);
                if (type.contains("text/html")) throw new IOException("Página HTML en vez de video");
            } finally {
                try { link.disconnect(); } catch (Exception ignored) {}
                if (connection == link) connection = null;
            }
        }

        /** Detalle del fallo con servidor y etapa: "HTTP 403 · Vimeos (segmento)". */
        private static String probeDetail(IOException error, String label, String stage) {
            String reason = error.getMessage() == null ? "" : error.getMessage().trim();
            if (reason.isEmpty()) reason = "error de red";
            if (error instanceof LinkExpiredException) reason = reason.replace(" (token vencido)", "");
            if (reason.contains("·")) return reason;
            return reason + " · " + label + " (" + stage + ")";
        }

        /**
         * Reintento por segmento: 4 intentos ante errores transitorios de red
         * (IOException, timeout, HTTP 429/5xx) con esperas de 800/1600/3000 ms.
         * El token vencido (401/403/410) sube de inmediato para renovar el enlace.
         */
        private byte[] fetchBytesWithRetries(String url) throws IOException {
            IOException last = null;
            for (int attempt = 0; attempt < 4; attempt += 1) {
                if (attempt > 0) {
                    long wait = attempt == 1 ? 800L : attempt == 2 ? 1600L : 3000L;
                    if (!waitRetry(wait)) throw new IOException("Descarga cancelada");
                }
                try {
                    return fetchBytes(url);
                } catch (IOException error) {
                    last = error;
                    if (error instanceof LinkExpiredException) throw error;
                    closeInput();
                }
            }
            throw last == null ? new IOException("Error de segmento") : last;
        }

        private byte[] fetchBytesOptional(String url) throws IOException {
            HttpURLConnection link = null;
            // Keep-Alive solo con respuesta 200/206 leída hasta EOF limpio.
            boolean keepAlive = false;
            try {
                link = openConnection(url);
                connection = link;
                int code = link.getResponseCode();
                // 401/403/410: token vencido; se renueva en vez de creer que la lista terminó.
                if (code == 401 || code == 403 || code == 410) throw httpFailure(code);
                if (code >= 400 && code < 500) return null;
                if (code != 200 && code != 206) throw new IOException("HTTP " + code);
                InputStream stream = link.getInputStream();
                inputStream = stream;
                java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
                // Búfer de 32 KB: menos vueltas de lectura por fragmento.
                byte[] buffer = new byte[32768];
                int read;
                while ((read = stream.read(buffer)) != -1) {
                    if (cancelled) break;
                    output.write(buffer, 0, read);
                }
                try { stream.close(); } catch (Exception ignored) {}
                if (connection == link) connection = null;
                if (inputStream == stream) inputStream = null;
                if (cancelled) throw new IOException("Descarga cancelada");
                keepAlive = true;
                return output.toByteArray();
            } catch (IOException error) {
                // 404 u otro error: sin disconnect() el socket quedaría colgado
                // en el pool Keep-Alive y bloquearía las descargas futuras.
                if (link != null) try { link.disconnect(); } catch (Exception ignored) {}
                throw error;
            } finally {
                if (link != null && !keepAlive) {
                    try { link.disconnect(); } catch (Exception ignored) {}
                }
            }
        }

        private byte[] fetchBytes(String url) throws IOException {
            HttpURLConnection link = null;
            // Keep-Alive solo con respuesta 200/206 leída hasta EOF limpio:
            // errores y respuestas raras cortan siempre la conexión.
            boolean keepAlive = false;
            try {
                link = openConnection(url);
                connection = link;
                int code = link.getResponseCode();
                if (code != 200 && code != 206) throw httpFailure(code);
                InputStream stream = link.getInputStream();
                inputStream = stream;
                java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
                // Búfer de 32 KB: menos vueltas de lectura por manifiesto/fragmento.
                byte[] buffer = new byte[32768];
                int read;
                while ((read = stream.read(buffer)) != -1) {
                    if (cancelled) break;
                    output.write(buffer, 0, read);
                }
                // Cuerpo completo hasta EOF: se cierra el stream sin disconnect()
                // para que la conexión TLS vuelva al pool Keep-Alive del sistema.
                try { stream.close(); } catch (Exception ignored) {}
                if (connection == link) connection = null;
                if (inputStream == stream) inputStream = null;
                if (cancelled) throw new IOException("Descarga cancelada");
                long expected = link.getContentLengthLong();
                if (expected > 0 && output.size() < expected) {
                    throw new IOException("unexpected end of stream (" + output.size() + "/" + expected + ")");
                }
                keepAlive = true;
                return output.toByteArray();
            } catch (IOException error) {
                // Siempre disconnect() en el catch: sin EOF limpio el socket
                // quedaría colgado en el pool Keep-Alive y congelaría la descarga.
                if (link != null) try { link.disconnect(); } catch (Exception ignored) {}
                throw error;
            } finally {
                if (link != null && !keepAlive) {
                    try { link.disconnect(); } catch (Exception ignored) {}
                }
            }
        }

        private String fetchText(String url) throws IOException {
            return new String(fetchBytes(url), StandardCharsets.UTF_8);
        }

        private static String resolve(String base, String reference) {
            try { return new URL(new URL(base), reference).toString(); } catch (Exception error) { return reference; }
        }

        private static String attribute(String line, String name) {
            Matcher matcher = Pattern.compile(name + "=\"([^\"]+)\"").matcher(line);
            return matcher.find() ? matcher.group(1) : null;
        }

        /** Corta de inmediato todas las conexiones de segmentos en vuelo: la
         *  usan cancel() y el watchdog de 25 s para desbloquear sockets colgados. */
        private void abortActiveLinks() {
            for (HttpURLConnection link : activeLinks) {
                try { link.disconnect(); } catch (Exception ignored) {}
            }
            activeLinks.clear();
        }

        private void closeInput() {
            try { if (inputStream != null) inputStream.close(); } catch (Exception ignored) {}
            try { if (connection != null) connection.disconnect(); } catch (Exception ignored) {}
            // Los hilos de segmentos se detienen al instante al pausar/cancelar.
            abortActiveLinks();
        }
    }

}
