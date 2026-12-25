(function() {
  "use strict";
  const D = window.CineNovaData;
  const esc = (value) => String(value != null ? value : "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const DAY = 864e5;
  function isNew(item) {
    const raw = (item == null ? void 0 : item.release_date) || (item == null ? void 0 : item.first_air_date);
    if (!raw) return false;
    const time = (/* @__PURE__ */ new Date(raw + "T00:00:00")).getTime();
    if (!Number.isFinite(time)) return false;
    const diff = Date.now() - time;
    return diff >= -DAY && diff <= 14 * DAY;
  }
  function mediaCard(item, fallbackType, options = {}) {
    if (!item || !item.poster_path || item.media_type === "person") return "";
    const type = D.typeOf(item, fallbackType);
    const title = D.titleOf(item);
    const rank = Number(options.rank) || 0;
    const episode = options.episode && Number(options.episode.episode) > 0 ? options.episode : null;
    const href = episode ? D.episodeHref(item.id, title, episode.season, episode.episode) : D.mediaHref(type, item);
    const classes = ["card", "media-card"];
    if (rank) classes.push("ranking");
    if (options.extended) classes.push("media-card-extended");
    const badges = [];
    if (type === "tv") badges.push('<span class="mc-badge mc-type">Serie</span>');
    if (isNew(item)) badges.push('<span class="mc-badge mc-new">Nuevo</span>');
    if (episode) badges.push(`<span class="mc-badge mc-episode">Nuevo ep. \xB7 T${Number(episode.season)} \xB7 E${Number(episode.episode)}</span>`);
    const extended = options.extended ? `${item.overview ? `<p class="mc-overview">${esc(item.overview)}</p>` : ""}<span class="mc-extra">${item.number_of_seasons ? `${item.number_of_seasons} temporada${item.number_of_seasons === 1 ? "" : "s"}` : ""}</span>` : "";
    return `<a class="${classes.join(" ")}" href="${href}" aria-label="${esc(title)}${rank ? `, posici\xF3n ${rank}` : ""}">
      <span class="poster">${rank ? `<span class="mc-rank" aria-hidden="true">${rank}</span>` : ""}<img loading="lazy" src="${D.image(item.poster_path, "w342")}" alt="${esc(title)}">${Number(item.vote_average) > 0 ? `<span class="mc-score">\u2605 ${D.scoreOf(item.vote_average)}</span>` : ""}</span>
      <span class="mc-body"><span class="ctitle">${esc(title)}</span><span class="cmeta">${D.yearOf(item) || "\u2014"}${type === "tv" && !options.hideType ? " \xB7 Serie" : ""}</span>${badges.length ? `<span class="mc-badges">${badges.join("")}</span>` : ""}${extended}</span>
    </a>`;
  }
  function skeletonCard() {
    return '<div class="card media-card sk"><div class="poster"></div><div class="mc-body"><span class="ctitle">&nbsp;</span><span class="cmeta">&nbsp;</span></div></div>';
  }
  function skeletons(count = 8) {
    return Array.from({ length: count }, skeletonCard).join("");
  }
  function rowHTML(config) {
    const { id, title, href = "", ranking = false, extended = false, count = 8 } = config;
    return `<section class="row media-row ${ranking ? "top ranking-row" : ""}" data-row="${esc(id)}" data-ranking="${ranking ? "1" : "0"}" data-extended="${extended ? "1" : "0"}">
      <div class="rhead"><h2>${esc(title)}</h2>${href ? `<a class="row-see-all" href="${esc(href)}">Ver todo \u203A</a>` : ""}</div>
      <div class="rwrap"><button class="arr l" type="button" tabindex="-1" aria-hidden="true" hidden>\u2039</button><div class="scroller">${skeletons(count)}</div><button class="arr r" type="button" tabindex="-1" aria-hidden="true" hidden>\u203A</button></div>
    </section>`;
  }
  function updateRowArrows(section) {
    const scroller = section == null ? void 0 : section.querySelector(".scroller");
    if (!scroller) return;
    const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const left = section.querySelector(".arr.l"), right = section.querySelector(".arr.r");
    if (left) left.hidden = max <= 4 || scroller.scrollLeft <= 4;
    if (right) right.hidden = max <= 4 || scroller.scrollLeft >= max - 4;
  }
  function observeRows(root, loader, cleanup = []) {
    const sections = [...root.querySelectorAll("section.row[data-row]")];
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        io.unobserve(entry.target);
        Promise.resolve(loader(entry.target)).catch(() => {
          const sc = entry.target.querySelector(".scroller");
          if (sc) sc.innerHTML = '<div class="err">No se pudo cargar esta secci\xF3n.</div>';
        }).finally(() => updateRowArrows(entry.target));
      });
    }, { rootMargin: "700px" });
    sections.forEach((section) => io.observe(section));
    const onScroll = (event) => {
      var _a, _b;
      const section = (_b = (_a = event.target).closest) == null ? void 0 : _b.call(_a, "section.row");
      if (section) updateRowArrows(section);
    };
    const onResize = () => sections.forEach(updateRowArrows);
    root.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", onResize, { passive: true });
    cleanup.push(() => {
      io.disconnect();
      root.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    });
    return sections;
  }
  function breadcrumbs(items, options = {}) {
    const isStatic = options.static === true;
    return `<nav class="breadcrumbs${isStatic ? " static" : ""}" aria-label="Ruta de navegaci\xF3n">${items.map((item, index) => {
      const last = index === items.length - 1;
      if (last) return `<span aria-current="page">${esc(item.label)}</span>`;
      return isStatic ? `<span>${esc(item.label)}</span><span class="crumb-sep" aria-hidden="true">\u203A</span>` : `<a href="${esc(item.href)}">${esc(item.label)}</a><span class="crumb-sep" aria-hidden="true">\u203A</span>`;
    }).join("")}</nav>`;
  }
  function episodeCard(episode, config) {
    var _a;
    const season = Number(config.season) || 1;
    const number = Number(episode.episode_number) || 0;
    const title = episode.name || `Episodio ${number}`;
    const href = D.episodeHref(config.seriesId, config.seriesTitle, season, number);
    const future = episode.air_date && (/* @__PURE__ */ new Date(episode.air_date + "T23:59:59")).getTime() > Date.now();
    const watched = (_a = config.isWatched) == null ? void 0 : _a.call(config, season, number);
    const current = Number(config.currentEpisode) === number;
    const runtime = Number(episode.runtime) || 0;
    const meta = [runtime ? `${runtime} min` : "", episode.air_date ? (/* @__PURE__ */ new Date(episode.air_date + "T00:00:00")).toLocaleDateString("es-AR", { day: "2-digit", month: "short", year: "numeric" }) : ""].filter(Boolean).join(" \xB7 ");
    const classes = ["episode-card", future ? "future" : "", watched ? "watched" : "", current ? "current" : ""].filter(Boolean).join(" ");
    const thumb = episode.still_path ? `<img loading="lazy" src="${D.image(episode.still_path, "w300")}" alt="">` : '<span class="episode-thumb-fallback"></span>';
    const download = config.downloadHTML ? config.downloadHTML(episode) : "";
    return `<article class="${classes}" data-season="${season}" data-episode="${number}" data-runtime="${runtime}">
      <a class="episode-link" href="${future ? "#" : href}" ${future ? 'aria-disabled="true" tabindex="-1"' : ""} aria-label="${future ? `Pr\xF3ximamente ${esc(episode.air_date || "")}` : `Ver ${esc(title)}`}">
        <span class="episode-thumb">${thumb}<span class="episode-number">E${String(number).padStart(2, "0")}</span>${watched ? '<span class="episode-watched" aria-label="Visto">\u2713</span>' : ""}</span>
        <span class="episode-meta"><strong>${esc(title)}</strong><span class="episode-sub">${future ? `Pr\xF3ximamente ${esc(episode.air_date || "")}` : esc(meta)}</span></span>
      </a>${download}
    </article>`;
  }
  window.CineNovaComponents = { esc, mediaCard, skeletons, rowHTML, observeRows, updateRowArrows, breadcrumbs, episodeCard, isNew };
})();
