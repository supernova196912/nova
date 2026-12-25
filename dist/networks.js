(function() {
  "use strict";
  const networks = {
    netflix: 213,
    "disney-plus": 2739,
    "prime-video": 1024,
    hbo: 49,
    "apple-tv": 2552
  };
  const labels = {
    213: "Netflix",
    2739: "Disney+",
    1024: "Prime Video",
    49: "HBO / Max",
    2552: "Apple TV+",
    3186: "Max"
  };
  const aliases = {
    "disney": "disney-plus",
    "disney+": "disney-plus",
    "prime": "prime-video",
    "amazon": "prime-video",
    "max": "hbo",
    "hbo-max": "hbo",
    "apple": "apple-tv"
  };
  function normalize(value) {
    return String(value || "").trim().toLowerCase().replace(/\s+/g, "-");
  }
  function idFor(slug) {
    const key = normalize(slug);
    if (/^\d+$/.test(key)) return Number(key);
    if (networks[key] !== void 0) return networks[key];
    const alias = aliases[key];
    return alias && networks[alias] !== void 0 ? networks[alias] : 0;
  }
  function slugFor(id) {
    return Object.keys(networks).find((key) => String(networks[key]) === String(id)) || "";
  }
  function nameFor(id) {
    return labels[Number(id)] || "";
  }
  function options() {
    return Object.keys(networks).map((slug) => ({ slug, id: networks[slug], name: nameFor(networks[slug]) || slug }));
  }
  window.CINENOVA_NETWORKS = { networks, labels, idFor, slugFor, nameFor, options };
})();
