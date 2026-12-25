/**
 * Split a search query into title words and the words people add around a
 * title: a language ("leo telugu"), a year ("magadheera 2009") or a type
 * ("mahesh babu movies"). TMDB's search is literal, so "leo telugu" found
 * nothing (measured 2026-12-25). Only the title words are scored; the rest
 * becomes a boost, or a filter when nothing else is typed
 * ("telugu movies 2022").
 */
const LANG_WORDS = {
  telugu: 'te', tollywood: 'te', tamil: 'ta', kollywood: 'ta', hindi: 'hi', bollywood: 'hi',
  malayalam: 'ml', mollywood: 'ml', kannada: 'kn', sandalwood: 'kn', english: 'en', hollywood: 'en',
};
const TYPE_WORDS = {
  movie: 'movie', movies: 'movie', film: 'movie', films: 'movie', cinema: 'movie', cinemas: 'movie',
  series: 'tv', webseries: 'tv', web: 'tv', show: 'tv', shows: 'tv', tv: 'tv',
};
// TMDB movie genre ids. A genre word filters only beside another filter
// word ("telugu horror"); otherwise it stays title text ("horror story").
const GENRE_WORDS = {
  action: 28, adventure: 12, animation: 16, animated: 16, comedy: 35, comedies: 35, crime: 80,
  documentary: 99, drama: 18, family: 10751, fantasy: 14, history: 36, historical: 36, horror: 27,
  music: 10402, musical: 10402, mystery: 9648, romance: 10749, romantic: 10749, love: 10749,
  scifi: 878, thriller: 53, thrillers: 53, war: 10752,
};
const YEAR = /^(19|20)\d{2}$/;

/** { raw, text, lang, year, type, genre, browse }. browse: only filter words were typed. */
export function parseQuery(q) {
  const raw = String(q || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    .toLowerCase().replace(/[\s,;]+/g, ' ').trim(); // "leo,telugu": commas separate words
  // "mirzapur season 3", "the boys s4", "family man season 2 episode 1": the
  // season and episode are not title words. Only with a number, so "season
  // of the witch" stays; the whole text is still searched for real titles.
  const unseasoned = raw.replace(/\b(?:season|episode|ep)\s*\d{1,3}\b|\bs\d{1,2}(?:\s*e\d{1,3})?\b|\be\d{1,3}\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const seasonal = unseasoned !== raw && unseasoned.length > 0;
  const words = (seasonal ? unseasoned : raw).split(' ').filter(Boolean);
  let lang = '', type = seasonal ? 'tv' : '', year = 0, genre = 0;
  const rest = [];
  for (const w of words) {
    if (!lang && LANG_WORDS[w]) lang = LANG_WORDS[w];
    else if (TYPE_WORDS[w] && (!type || type === TYPE_WORDS[w])) type = TYPE_WORDS[w];
    else if (!year && YEAR.test(w)) year = Number(w);
    else if (!genre && GENRE_WORDS[w]) { genre = GENRE_WORDS[w]; rest.push(w); }
    else rest.push(w);
  }
  const genreWord = rest.find(w => GENRE_WORDS[w] === genre);
  const titleWords = rest.filter(w => w !== genreWord);
  // A lone year is a title ("2018", "1917"), and so is a lone genre word.
  const browse = !titleWords.length && Boolean(lang || type || (genre && year));
  if (!rest.length && !lang && !type) return { raw, text: raw, lang: '', year: 0, type: '', genre: 0, browse: false };
  // "2018 movie", "1917 movie": a year with only a type word is a title.
  if (!rest.length && !lang && year) return { raw, text: String(year), lang: '', year: 0, type, genre: 0, browse: false };
  if (browse) return { raw, text: '', lang, year, type, genre, browse };
  return { raw, text: rest.join(' '), lang, year, type, genre: 0, browse: false };
}
