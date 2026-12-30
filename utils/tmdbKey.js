const { config } = require('./config');

// The key our server serves to every client (resolve-config `tmdb.apiKey`), for a host with none of its own.
let served = null;
function setServedTmdbKey(key) { served = typeof key === 'string' && key.trim() ? key.trim() : null; }
function servedTmdbKey() { return served; }

function getTmdbApiKey() {
  if (config.tmdbApiKeys && config.tmdbApiKeys.length) {
    const idx = Math.floor(Math.random() * config.tmdbApiKeys.length);
    return config.tmdbApiKeys[idx];
  }
  // Fallback legacy single value (config or env)
  // TMDB_V3_KEY: the web host's name for the same key (web/lib/catalog.js). Last: the served one.
  return config.tmdbApiKey || process.env.TMDB_API_KEY || process.env.TMDB_V3_KEY || served;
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

module.exports = { getTmdbApiKey, setServedTmdbKey, servedTmdbKey, tmdbSafeText, tmdbError };
