// Server-side only: the API server's "what plays here" signal for the top10
// row (GET /api/rows-signal, lib/rowsSignal.js on the VM).
//
// Origin: API_ORIGIN, the same value next.config.mjs rewrites /api/streams to.
// lib/backend.js is a client module (it builds browser-relative urls), so it
// cannot serve a route handler.
//
// Plain fetch, not catalogJson: an unreachable signal must never mark a row
// degraded. It only means "rank as before".

const TTL_MS = 10 * 60e3;      // the VM rebuilds at most this often
const FAIL_TTL_MS = 60e3;      // a down API is not asked on every request
const TIMEOUT_MS = 1500;

let memo = { until: 0, value: null };
let pending = null;

const origin = () => process.env.API_ORIGIN || 'http://localhost:8790';

const isSignal = (b) => b && b.available === true && Array.isArray(b.titles);

/** The signal, or null when the API is unreachable, slow or has no data. */
export async function getRowsSignal({ timeoutMs = TIMEOUT_MS } = {}) {
  if (Date.now() < memo.until) return memo.value;
  if (pending) return pending;
  pending = (async () => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeoutMs);
    let value = null;
    try {
      const r = await fetch(`${origin()}/api/rows-signal`, { signal: c.signal, cache: 'no-store' });
      const body = r.ok ? await r.json() : null;
      value = isSignal(body) ? body : null;
    } catch { value = null; }
    finally { clearTimeout(t); }
    memo = { value, until: Date.now() + (value ? TTL_MS : FAIL_TTL_MS) };
    return value;
  })();
  try { return await pending; } finally { pending = null; }
}

/**
 * Titles that played well in one of the viewer's languages lately go first:
 * by the viewer's language order (the best-placed language each title played
 * well in), then more stream requests (review M4). Everything else keeps its order. Requests alone
 * do not lift a title: an ask without a good play is no evidence it plays.
 * Never drops a title; without a signal the input order is returned as is.
 */
export function rankBySignal(titles, signal, langs) {
  if (!isSignal(signal) || !signal.titles.length) return titles;
  const rank = new Map(langs.map((c, i) => [c, i]));
  const info = new Map(signal.titles.map(s => [`${s.type}:${s.id}`, s]));
  const played = [];
  const rest = [];
  titles.forEach((t, i) => {
    const s = info.get(`${t.mediaType}:${t.tmdbId}`);
    const at = s && Array.isArray(s.okLangs) ? Math.min(...s.okLangs.map(c => rank.get(c) ?? Infinity)) : Infinity;
    if (at < Infinity) played.push({ t, i, at, asks: Number(s.asks) || 0 });
    else rest.push(t);
  });
  if (!played.length) return titles;
  played.sort((a, b) => a.at - b.at || b.asks - a.asks || a.i - b.i);
  return [...played.map(x => x.t), ...rest];
}

export function _resetRowsSignal() { memo = { until: 0, value: null }; pending = null; }
