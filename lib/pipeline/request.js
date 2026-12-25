'use strict';
// Checks on a streams request, shared by GET /api/streams/:type/:tmdbId and
// GET /api/streams/:provider/:type/:tmdbId. Each route keeps its own order of
// checks, so each answers the same error as before.

const validType = (type) => ['movie', 'series'].includes(type);

// A TMDB id is always a positive integer string.
const validTmdbId = (id) => /^\d+$/.test(String(id));

// season/episode are TMDB numbers: positive integers when given. Season 0
// (specials) or a non-integer used to reach the providers as `0 || null` or
// NaN, and several default a missing season to 1 - so S0E1 played S1E1 as if
// it were the requested episode. The web never asks for season 0.
function parseSeasonEpisode(query) {
  const one = (raw, label) => {
    if (raw === undefined || raw === '') return { v: null };
    const n = Number(raw);
    if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(n) || n < 1) return { bad: `INVALID_${label}` };
    return { v: n };
  };
  const s = one(query.season, 'SEASON');
  const e = one(query.episode, 'EPISODE');
  return { season: s.v, episode: e.v, badSeason: s.bad || e.bad || null };
}

module.exports = { parseSeasonEpisode, validType, validTmdbId };
