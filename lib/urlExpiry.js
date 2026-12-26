'use strict';

// Signed CDN URLs often carry their own expiry in the query string. A cached
// stream served after that moment plays as a 403 (common after a resume). These
// helpers read the expiry so the caches can drop a dead URL and re-resolve.
//
// Forms read (from the sibling ott repo's resolver/urlexpiry.js, which measured
// 0 of 86 signed URLs alive past their stated expiry):
//   e=<epoch>            expire=<epoch>       internal_token=v<N>.<13-digit ms>
//   hdnts=[st=..~]exp=<epoch>~acl=..   (Akamai; `_` joins the fields on OneTouchTV)
// <epoch> may be seconds (10 digits) or milliseconds (13 digits).
// Proxied URLs (/m3u8-proxy?url=<encoded upstream>) are decoded so the
// upstream's own expiry is found.

const DEFAULT_SKEW_MS = 30 * 1000;
// Sanity bounds. A value outside them is some other number that happens to sit
// in an `e=` param, not an expiry.
const MAX_PAST_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 366 * 24 * 60 * 60 * 1000;

// Expiry rules stated by provider records (json-source `source.expiry`):
// { param, addSec } for the hosts in the record's hostRoutes, on that
// provider's own rows only: another provider's link on the same host may live
// longer, and no one measured it. The link's
// `param` is a Unix time; the link ends addSec after it. Read from
// lib/providers/records.js on each new records revision, so no host is named here.
let recordRulesAt = -1;
let recordRules = [];
function rulesFromRecords() {
  let records;
  try { records = require('./providers/records'); } catch { return []; }
  const rev = records.revision();
  if (rev === recordRulesAt) return recordRules;
  recordRulesAt = rev;
  recordRules = records.all().filter((r) => r.type === 'json-source' && r.source && r.source.expiry && r.source.expiry.param)
    .map((r) => ({ id: r.id, hosts: new Set((r.hostRoutes || []).map((h) => String(h.host || '').toLowerCase()).filter(Boolean)),
      param: r.source.expiry.param, addSec: Number(r.source.expiry.addSec) || 0 }))
    .filter((x) => x.hosts.size);
  return recordRules;
}
const PARAM_RE = /(?:^|[?&#;])(?:e|exp|expire|expires)=(\d{9,13})(?=$|[&#;])/gi;
const TOKEN_RE = /internal_token=v\d+\.(\d{13})(?!\d)/g;
// Akamai token auth: hdnts / hdntl / __token__ = [st=<s>~]exp=<s>~acl=...~hmac=...
// The fields are joined by `~`, or by `_` on OneTouchTV's akm-cdn-play.hitv.ltd
// (hdnts=exp=<s>_acl=..._hmac=..., measured 2026-12-23: exp 2843 s after a fresh
// resolve). PARAM_RE cannot see it: `exp=` follows `=` or `~`, not `?`/`&`.
const AKAMAI_RE = /(?:^|[?&#;])(?:hdnts|hdntl|__token__)=(?:[^&#\s]*?[~_])?exp=(\d{9,13})(?!\d)/gi;

function toMs(digits) {
  const n = Number(digits);
  if (!Number.isFinite(n)) return null;
  return digits.length >= 12 ? n : n * 1000;
}

function decodedForms(url) {
  const forms = [url];
  let cur = url;
  for (let i = 0; i < 3; i++) {
    let next;
    try { next = decodeURIComponent(cur); } catch { break; }
    if (next === cur) break;
    forms.push(next);
    cur = next;
  }
  return forms;
}

// Epoch ms at which the URL stops working, or null when it states none. With
// several candidates (a proxy URL wrapping a signed one) the earliest wins.
// `provider` is the row's provider id: the record rules need it.
function urlExpiresAt(url, now = Date.now(), provider = null) {
  if (typeof url !== 'string' || !url) return null;
  let best = null;
  const consider = (digits) => {
    const ms = toMs(digits);
    if (ms == null || ms < now - MAX_PAST_MS || ms > now + MAX_FUTURE_MS) return;
    if (best == null || ms < best) best = ms;
  };
  for (const s of decodedForms(url)) {
    // Insertunit uses t as its signed expiry. Other services use t for creation/cache-busting.
    for (const match of s.matchAll(/(?=https?:\/\/)/gi)) {
      try {
        const u = new URL(s.slice(match.index).split(/[\s"'<>]/, 1)[0]);
        if (/(?:^|\.)interkh\.com$/i.test(u.hostname)) consider(u.searchParams.get('t'));
        for (const rule of provider ? rulesFromRecords() : []) {
          if (rule.id !== String(provider).toLowerCase()) continue;
          const v = rule.hosts.has(u.hostname.toLowerCase()) ? u.searchParams.get(rule.param) || '' : '';
          if (/^\d{10}$/.test(v)) consider(String(Number(v) + rule.addSec));
        }
      } catch { /* the next decoded form may contain the complete nested URL */ }
    }
    for (const m of s.matchAll(PARAM_RE)) consider(m[1]);
    for (const m of s.matchAll(TOKEN_RE)) consider(m[1]);
    for (const m of s.matchAll(AKAMAI_RE)) consider(m[1]);
  }
  return best;
}

// True when the URL is past (or within skewMs of) its stated expiry. A URL
// with no stated expiry is never called expired.
function isUrlExpired(url, skewMs = DEFAULT_SKEW_MS, now = Date.now(), provider = null) {
  const exp = urlExpiresAt(url, now, provider);
  return exp != null && exp - skewMs <= now;
}

function streamUrl(s) {
  return s && typeof s === 'object' && typeof s.url === 'string' ? s.url : null;
}

// Earliest stated expiry across a list of stream rows, or null.
function earliestStreamExpiry(streams, now = Date.now()) {
  if (!Array.isArray(streams)) return null;
  let best = null;
  for (const s of streams) {
    const exp = urlExpiresAt(streamUrl(s), now, s && s.provider);
    if (exp != null && (best == null || exp < best)) best = exp;
  }
  return best;
}

function anyStreamExpired(streams, skewMs = DEFAULT_SKEW_MS, now = Date.now()) {
  return Array.isArray(streams) && streams.some((s) => isUrlExpired(streamUrl(s), skewMs, now, s && s.provider));
}

function dropExpiredStreams(streams, skewMs = DEFAULT_SKEW_MS, now = Date.now()) {
  if (!Array.isArray(streams)) return streams;
  return streams.filter((s) => !isUrlExpired(streamUrl(s), skewMs, now, s && s.provider));
}

// Links that state no expiry but die a fixed time after they appear. VidRock's
// Atlas (cdn2.ngcloud.app) and Astra (cdn.ngcloud.app) share one path token;
// both masters answered 404 together and the api kept handing out the dead
// link for 4 to 12 min before a new one (VM watch of RRR 579974, 2026-12-23:
// alive 11:02:32, 404 11:06:36 and 11:10:40, new link 11:14:44 UTC). Earlier
// watches: dead 49 to 54 min after first seen. The segment urls of a playlist
// read before the death kept answering 206 (they are signed per read).
// The life is counted from the first time this process saw the link, which is
// never before its birth, so the learned end is never later than the real one.
// It only shortens caches (cappedTtlMs): it never expires or drops a row,
// because a resolve reads the master and drops a dead one itself.
const SHORT_LIVED_HOSTS = [
  { host: /(?:^|\.)ngcloud\.app$/i, lifeMs: 45 * 60 * 1000 },
];
const FIRST_SEEN_MAX = 5000;
const firstSeen = new Map(); // link -> epoch ms first seen; insertion order = age

// The epoch ms a short-lived link is expected to die, or null for any other
// url. The first call for a link starts its clock.
function learnedEndAt(url, now = Date.now()) {
  if (typeof url !== 'string' || !url) return null;
  let best = null;
  for (const s of decodedForms(url)) {
    for (const match of s.matchAll(/(?=https?:\/\/)/gi)) {
      let u;
      try { u = new URL(s.slice(match.index).split(/[\s"'<>&]/, 1)[0]); } catch { continue; }
      const rule = SHORT_LIVED_HOSTS.find((r) => r.host.test(u.hostname));
      if (!rule) continue;
      const key = u.origin + u.pathname;
      if (!firstSeen.has(key)) {
        if (firstSeen.size >= FIRST_SEEN_MAX) firstSeen.delete(firstSeen.keys().next().value);
        firstSeen.set(key, now);
      }
      const end = firstSeen.get(key) + rule.lifeMs;
      if (best == null || end < best) best = end;
    }
  }
  return best;
}

// Cache lifetime for a set of rows: the base TTL, cut short so the entry
// leaves the cache before its first row's URL dies (stated or learned).
// <= 0 means do not cache.
function cappedTtlMs(baseTtlMs, streams, skewMs = DEFAULT_SKEW_MS, now = Date.now()) {
  let exp = earliestStreamExpiry(streams, now);
  for (const s of Array.isArray(streams) ? streams : []) {
    const end = learnedEndAt(streamUrl(s), now);
    if (end != null && (exp == null || end < exp)) exp = end;
  }
  if (exp == null) return baseTtlMs;
  return Math.min(baseTtlMs, exp - skewMs - now);
}

module.exports = {
  DEFAULT_SKEW_MS,
  urlExpiresAt,
  isUrlExpired,
  earliestStreamExpiry,
  anyStreamExpired,
  dropExpiredStreams,
  cappedTtlMs,
  learnedEndAt,
  SHORT_LIVED_HOSTS,
  FIRST_SEEN_MAX,
  _resetFirstSeen: () => firstSeen.clear(),
  _firstSeenSize: () => firstSeen.size,
};
