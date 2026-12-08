(function(){
  "use strict";
  const movie = {
    action: 28,
    adventure: 12,
    animation: 16,
    comedy: 35,
    crime: 80,
    documentary: 99,
    drama: 18,
    family: 10751,
    fantasy: 14,
    history: 36,
    horror: 27,
    music: 10402,
    mystery: 9648,
    romance: 10749,
    "science-fiction": 878,
    "tv-movie": 10770,
    thriller: 53,
    war: 10752,
    western: 37
  };
  const tv = {
    "action-adventure": 10759,
    animation: 16,
    comedy: 35,
    crime: 80,
    documentary: 99,
    drama: 18,
    family: 10751,
    kids: 10762,
    mystery: 9648,
    news: 10763,
    reality: 10764,
    "sci-fi-fantasy": 10765,
    soap: 10766,
    talk: 10767,
    "war-politics": 10768,
    western: 37
  };
  const movieLabels = {
    28: "Acción", 12: "Aventura", 16: "Animación", 35: "Comedia", 80: "Crimen",
    99: "Documental", 18: "Drama", 10751: "Familia", 14: "Fantasía", 36: "Historia",
    27: "Terror", 10402: "Música", 9648: "Misterio", 10749: "Romance",
    878: "Ciencia ficción", 10770: "Película de TV", 53: "Suspenso", 10752: "Guerra", 37: "Western"
  };
  const tvLabels = {
    10759: "Acción y aventura", 16: "Animación", 35: "Comedia", 80: "Crimen",
    99: "Documental", 18: "Drama", 10751: "Familia", 10762: "Infantil", 9648: "Misterio",
    10763: "Noticias", 10764: "Reality", 10765: "Ciencia ficción y fantasía", 10766: "Telenovela",
    10767: "Talk show", 10768: "Guerra y política", 37: "Western"
  };
  const aliases = {
    "ciencia-ficcion": "science-fiction",
    "sci-fi": "science-fiction",
    "acción": "action",
    "accion": "action",
    "aventura": "adventure",
    "animacion": "animation",
    "animación": "animation",
    "comedia": "comedy",
    "crimen": "crime",
    "documental": "documentary",
    "drama": "drama",
    "familia": "family",
    "fantasia": "fantasy",
    "fantasía": "fantasy",
    "historia": "history",
    "terror": "horror",
    "musica": "music",
    "música": "music",
    "misterio": "mystery",
    "romance": "romance",
    "suspenso": "thriller",
    "guerra": "war",
    "belico": "war",
    "bélico": "war",
    "western": "western",
    "infantil": "kids",
    "telenovela": "soap",
    "guerra-politica": "war-politics",
    "guerra-y-politica": "war-politics"
  };

  function normalizeSlug(value){
    return String(value || "").trim().toLowerCase().replace(/_/g, "-");
  }
  function mapFor(type){ return type === "tv" ? tv : movie; }
  function labelsFor(type){ return type === "tv" ? tvLabels : movieLabels; }
  function idFor(type, slug){
    const key = normalizeSlug(slug);
    const map = mapFor(type);
    if (/^\d+$/.test(key)) return Number(key);
    if (map[key] !== undefined) return map[key];
    const alias = aliases[key];
    return alias && map[alias] !== undefined ? map[alias] : 0;
  }
  function slugFor(type, id){
    const map = mapFor(type);
    const match = Object.keys(map).find(key => String(map[key]) === String(id));
    return match || "";
  }
  function nameFor(type, id){
    return labelsFor(type)[Number(id)] || "";
  }
  function options(type){
    const map = mapFor(type), labels = labelsFor(type);
    return Object.keys(map).map(slug => ({ slug, id: map[slug], name: labels[map[slug]] || slug }));
  }

  window.CINENOVA_GENRES = { movie, tv, aliases, movieLabels, tvLabels, idFor, slugFor, nameFor, options, mapFor, labelsFor };
})();
