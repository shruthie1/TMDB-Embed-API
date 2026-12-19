// Private signals stay on-device. Only the seed title ID goes to our catalog.
export function rankRecommendations(titles, { langs = [], seed = null, finished = new Set() } = {}) {
  const seen = new Set();
  const filtered = titles.filter(t => {
    const key = `${t.mediaType}:${t.tmdbId}`;
    if (seen.has(key) || finished.has(key) || (seed?.mediaType === t.mediaType && seed?.tmdbId === t.tmdbId)) return false;
    seen.add(key); return true;
  });
  const weight = t => {
    const at = langs.indexOf(t.originalLang);
    return (at < 0 ? 0 : (langs.length - at) * 10) + (seed?.originalLang && t.originalLang === seed.originalLang ? 2 : 0);
  };
  return filtered.map((t, i) => ({ t, i })).sort((a, b) => weight(b.t) - weight(a.t) || a.i - b.i).map(x => x.t);
}
