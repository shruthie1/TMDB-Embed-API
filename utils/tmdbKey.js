const { config } = require('./config');

function getTmdbApiKey() {
  if (config.tmdbApiKeys && config.tmdbApiKeys.length) {
    const idx = Math.floor(Math.random() * config.tmdbApiKeys.length);
    return config.tmdbApiKeys[idx];
  }
  // Fallback legacy single value (config or env)
  // Last: the web host's name for the same key (web/lib/catalog.js), so its own run's lookups work.
  return config.tmdbApiKey || process.env.TMDB_API_KEY || process.env.TMDB_V3_KEY || null;
}

module.exports = { getTmdbApiKey };
