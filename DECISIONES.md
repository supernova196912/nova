# Decisiones técnicas — Rebuild CineNova

## Arquitectura
- Se mantiene HTML/CSS/JS vanilla, Hash Router (`#/`), Capacitor, reproducción nativa, descargas offline y Android TV. No se migra a framework.
- Los módulos nuevos (`genres.js`, `networks.js`, `catalog-data.js`, `components.js`) son scripts clásicos con namespace global para conservar el orden de carga, `app.js`, el bridge nativo y el reproductor existente.
- Las rutas públicas canónicas son `#/pelicula/:id-slug` y `#/serie/:id-slug`; `#/movie/*` y `#/tv/*` se corrigen con `history.replaceState`. `#/lista/*` queda como alias de compatibilidad.
- La corrección de slug se hace en la ficha y no cambia el `id` numérico usado por TMDb ni por el gateway.

## Datos y caché
- Todas las llamadas de metadatos pasan por `/api/tmdb/*`; ninguna clave se expone al cliente.
- `catalog-data.js` usa caché en memoria + `sessionStorage` + deduplicación de solicitudes en vuelo.
- TTL de cliente y proxy: listas 1 h, tendencias 30 min, detalles y temporadas 6 h, géneros 24 h, búsqueda 10 min.
- Imágenes: `w342` en grillas/carruseles, `w500` en póster de ficha, `w1280` en heroes/backdrops y `w92` en sugerencias/notificaciones.
- Idioma por defecto `es-MX`; si `overview` queda vacío se reintenta en `en-US`. Región `AR` para estrenos y disponibilidad.

## Catálogo y navegación
- `genres.js` y `networks.js` centralizan mapas, etiquetas y aliases; las vistas no hardcodean ids.
- Home usa un hero de 5 títulos, autoplay de 7 s, swipe y D-Pad, y 25 filas lazy en el orden solicitado. Las filas se cargan con `IntersectionObserver`.
- Explorar/Tendencias sincronizan `tipo`, `genre`, `sort`, `time`, `network`, `original_language`, `year` y `page` en la URL.
- La grilla infinita incluye conteo, skeletons, “Cargar más”, reintento y exclusión de elementos sin póster o personas. Acepta `page` inicial mayor a 1 y sincroniza la última página cargada en la URL.
- Se usa un único `MediaCard` con variantes ranking/extendida, rating, año, badges y lazy loading.

## Ficha y reproducción
- La ficha conserva el reproductor existente, `startDetailPlayback`, el gateway Multi-CDN, `cn_tv`/`cn_app`, `title`, D-Pad por `postMessage`, descargas con ad gate y `handleAppBack`.
- Se agregan breadcrumbs, enlaces de género/plataforma, selector de temporada y grilla de episodios de 4 columnas.
- La vista de episodio (`/temporada-n/episodio-e`) muestra still, sinopsis, anterior/siguiente entre temporadas y estado visto; en web el botón de reproducción vuelve a la ficha con `play=1`, y en Android/TV usa el overlay nativo.
- Mi lista sigue en `localStorage` (`mi_lista`); Seguir viendo usa `cinenova_continue` y el estado visto `cinenova_watched_<id>`.
- No se agregan popups de donación, anuncios ni cuentas regresivas.

## Interfaz
- Header/TV sidebar: Inicio, Tendencias, Películas, Series; Mi lista y Descargas se conservan para Android/TV.
- Buscador de cabecera con placeholder rotativo, debounce de 350 ms y dropdown de hasta 6 resultados sin personas.
- Panel de notificaciones diario basado en `/tv/on_the_air`, con badge de no leídos.
- Se conserva la paleta azul/índigo y la marca CineNova; no se copian logos, nombres ni assets de terceros.
- PWA, metadatos SEO, JSON-LD y atribución de TMDb se mantienen/actualizan.

## Verificación
- `node --check` sobre los scripts de `web/` y `python -m py_compile server.py`.
- Smoke test con Chromium en Inicio, Tendencias, Películas, Series, Explorar (`page>1`), ficha de película/serie, temporada, episodio (incluido cruce de temporada), búsqueda, redirección de rutas viejas y 404; sin errores de consola.
- Verificación responsive: bottom nav móvil, header con buscador y modo TV con sidebar fijo.
- `npm run sync:android` con `CINENOVA_API_BASE_URL=https://nova-2yi.pages.dev` y `CINENOVA_VIDEO_GATEWAY_URL=https://vg-core.novapelis.workers.dev`.
- Compilación Gradle `compileReleaseJavaWithJavac` exitosa y revisión del bundle copiado sin claves ni `.env`.
