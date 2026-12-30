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

/**
 * Error text of a TMDB request with no query string and no key: node-fetch writes the whole
 * request url (with api_key=) into its message (review 2026-12-30 L1). Host and path stay.
 */
function tmdbSafeText(text, key = null) {
  let out = String(text == null ? '' : text).replace(/(https?:\/\/[^\s?#'"<>]+)\?[^\s#'"<>]*/g, '$1');
  if (key && String(key).length >= 4) out = out.split(String(key)).join('[secret]');
  return out;
}
/** A new error for a failed TMDB request: safe text, the same name, code, type and status, no cause. */
function tmdbError(e, key = null) {
  const out = new Error(`TMDB request failed: ${tmdbSafeText(e && e.message, key)}`);
  for (const k of ['name', 'code', 'type', 'errno', 'tmdbStatus']) if (e && e[k] !== undefined) out[k] = e[k];
  return out;
}

module.exports = { getTmdbApiKey, tmdbSafeText, tmdbError };
