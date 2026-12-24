// A shorter length that independent sources agree on (films only).
//
// movie/1793054 "Naa Wife Missing": TMDB says 138 min, but every source is
// the same 99.4 min cut (CastleTV HLS 5965.8 s, MultiMovies mp4 5965.76 s,
// measured 2026-12-24). The runtime check rejected every row and the viewer
// reached the end card. When every row has failed and at least two
// independent sources agree on one shorter length, that length plays.
//
// AGREE_TOLERANCE_SEC  60 s. Copies of one cut differ by container rounding
//   and a studio logo: seconds (1793054: 0.04 s apart across two providers).
//   Two different cuts differ by whole scenes: minutes.
// AGREE_MIN_RATIO      0.6 of the TMDB runtime. 1793054 is 0.72. Below 0.6 a
//   file misses more than 2 of every 5 minutes: a broken or partial file,
//   not a re-cut.
// AGREE_FLOOR_MIN      40 min: the shortest feature film (AMPAS, BFI). It
//   keeps the NetMirror rate-limit clip (a shared 600 s file), trailers,
//   samples and error clips out even when TMDB's runtime is short.
//
// Independent: two rows count as two only if they share neither provider
// nor origin host (the innermost url's domain, subdomain and query dropped).
// Rows of one provider are often the same file on two servers; two providers
// can serve one CDN (vidrock serves Castle files from fcxmb). Rows carry no
// file size (size is null on every 1793054 row), so it is not used.
//
// A row with no known origin never counts as a source of its own: a url from
// our own server with no inner url (publicBase + /castle-demux/<id>/...,
// lib/media/republish.js) hides the cut behind it, so CastleTV's demux plus
// vidrock on fcxmb would be one cut counted twice. Such a row still plays
// once two rows with known, different origins and providers agree.
import { runtimeVerdict, AGREE_TOLERANCE_SEC } from './runtimeCheck';
import { failureKey } from './failoverBudget';
import { FULL_WAIT_MS } from './fullWait';
import { nextAlive } from './deadSources';

export { AGREE_TOLERANCE_SEC };
export const AGREE_MIN_RATIO = 0.6;
export const AGREE_FLOOR_MIN = 40;

/** True when a too-short length may still be agreed on. */
export function shortCandidate(runtimeMin, durationSec) {
  if (runtimeVerdict(runtimeMin, durationSec) !== 'mismatch') return false;
  const min = Number(durationSec) / 60;
  return min >= AGREE_FLOOR_MIN && min >= Number(runtimeMin) * AGREE_MIN_RATIO;
}

const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|local\.invalid$)/;

function registrable(host) {
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  const p = host.split('.');
  const n = p.length > 2 && p[p.length - 1].length === 2 && /^(co|com|net|org|gov|edu|ac)$/.test(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}

// Media routes the API serves on its public base (PUBLIC_BASE_URL on the VM,
// else the request host): apiServer.js, lib/media/{republish,mmDash,
// hybridRoutes,castRoutes}.js, proxy/proxyServer.js.
const OWN_ROUTE = /^\/(castle-demux|mm\/hls|hybrid|cast|m3u8-proxy|ts-proxy|pts-rebase|sub-proxy)(\/|$)/;

function ownPageHost() {
  try { return typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : ''; } catch { return ''; }
}

/**
 * The origin domain of a stream url, or '' when it is unknown: relative, on
 * a local host, on the page's host, on one of our media routes, or on a host
 * in `ownHosts` (hosts seen serving our ?url= proxy in this play).
 */
export function originOf(url, { ownHosts = null } = {}) {
  let cur = url;
  for (let i = 0; i < 3 && cur; i += 1) {
    let u;
    try { u = new URL(cur, 'http://local.invalid'); } catch { return ''; }
    const inner = u.searchParams.get('url');
    if (inner && /^https?:/i.test(inner)) { cur = inner; continue; }
    const host = u.hostname.toLowerCase();
    if (!host || LOCAL.test(host) || host === ownPageHost() || OWN_ROUTE.test(u.pathname)
        || (ownHosts && ownHosts.has(host))) return '';
    return registrable(host);
  }
  return '';
}

/** Hosts that wrap another url in ?url= (our proxy, on the public base). */
function proxyHosts(entries) {
  const out = new Set();
  for (const e of entries) {
    try {
      const u = new URL(e.mediaUrl, 'http://local.invalid');
      const inner = u.searchParams.get('url');
      if (inner && /^https?:/i.test(inner) && u.hostname !== 'local.invalid') out.add(u.hostname.toLowerCase());
    } catch { /* not a url */ }
  }
  return out;
}

/**
 * The best agreed length among `entries` ({ key, provider, mediaUrl,
 * durationSec }), or null. { sec, keys }: keys are every entry within the
 * tolerance. Most independent groups win, then the longer length.
 */
export function findAgreement(entries = []) {
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  const join = (a, b) => { parent.set(find(a), find(b)); };
  const groupOf = new Map();
  const known = new Set();
  const ownHosts = proxyHosts(entries);
  for (const e of entries) {
    const p = `p:${String(e.provider || '').toLowerCase()}`;
    if (!parent.has(p)) parent.set(p, p);
    const o = originOf(e.mediaUrl, { ownHosts });
    if (o) { const h = `h:${o}`; if (!parent.has(h)) parent.set(h, h); join(p, h); known.add(e); }
    groupOf.set(e, p);
  }
  let best = null;
  for (const anchor of entries) {
    const near = entries.filter((e) => Math.abs(e.durationSec - anchor.durationSec) <= AGREE_TOLERANCE_SEC);
    // Only rows with a known origin are counted; the rest may still play.
    const groups = new Set(near.filter((e) => known.has(e)).map((e) => find(groupOf.get(e)))).size;
    if (groups < 2) continue;
    if (!best || groups > best.groups || (groups === best.groups && anchor.durationSec > best.sec)) {
      best = { sec: anchor.durationSec, groups, keys: near.map((e) => e.key) };
    }
  }
  return best && { sec: best.sec, keys: best.keys };
}

/**
 * One play's too-short rows and their held failure reports.
 *   hold(row, report) true: the row is a candidate and its report is held.
 *                     Nothing is held once a length is accepted: a row of
 *                     that length passes the check, any other is a failure.
 *   offer()           { sec, keys } accept() would use, or null; no change.
 *   accept(pick)      pick(keys) chooses the row to play among the agreed
 *                     rows, or null. Only with a row: { sec, keys, row, flush }
 *                     and acceptedSec is set; `flush` is the held reports of
 *                     rows that do not agree: send them. With no agreement or
 *                     no row: null and nothing changes (flush() sends them).
 *                     Called again, it offers the agreed rows not dropped.
 *   drop(key)         an agreed row failed for real after acceptance.
 *   settle()          a full-length row played: return every held report and
 *                     hold nothing more.
 *   flush()           the play ended without agreement: return them all.
 */
export function createAgreement({ mediaType = 'movie' } = {}) {
  const entries = new Map();
  const held = new Map();
  const dropped = new Set();
  let acceptedSec = null;
  let settled = false;
  let waited = false;
  const take = (pred) => {
    const out = [];
    for (const [k, h] of held) if (pred(h)) { out.push(h.report); held.delete(k); }
    return out;
  };
  return {
    hold({ key, provider, mediaUrl, durationSec, runtimeMin }, report) {
      if (settled || acceptedSec != null || mediaType !== 'movie' || key == null
          || !shortCandidate(runtimeMin, durationSec)) return false;
      entries.set(key, { key, provider, mediaUrl, durationSec: Number(durationSec) });
      dropped.delete(key);
      held.set(failureKey(report), { key, report });
      return true;
    },
    // { sec, keys } that accept() would offer, or null. Changes nothing.
    offer() {
      if (settled) return null;
      const alive = [...entries.values()].filter((e) => !dropped.has(e.key));
      if (acceptedSec != null) {
        const keys = alive.filter((e) => Math.abs(e.durationSec - acceptedSec) <= AGREE_TOLERANCE_SEC).map((e) => e.key);
        return keys.length ? { sec: acceptedSec, keys } : null;
      }
      return findAgreement(alive);
    },
    accept(pick) {
      if (typeof pick !== 'function') return null;
      const a = this.offer();
      const row = a ? pick(a.keys) : null;
      if (!row) return null;
      if (acceptedSec != null) return { sec: acceptedSec, keys: a.keys, row, flush: [] };
      acceptedSec = a.sec;
      const agreed = new Set(a.keys);
      take((h) => agreed.has(h.key));
      return { sec: a.sec, keys: a.keys, row, flush: take(() => true) };
    },
    drop(key) { if (acceptedSec != null && key != null) dropped.add(key); },
    settle() { settled = true; return take(() => true); },
    flush() { return take(() => true); },
    // The full-list wait before an agreed length runs once per play.
    markWaited() { waited = true; },
    get waited() { return waited; },
    get acceptedSec() { return acceptedSec; },
  };
}

/**
 * The rows of `sources` whose provider and file (failureKey) are among
 * `keys`. Not by list id: a row that arrived by a validate-ok event has no
 * id until the resolve's done merge numbers it (headless play 2026-12-24).
 */
export function agreedRows(sources = [], keys = []) {
  const want = new Set(keys);
  return (sources || []).filter((s) => s?.masterUrl && want.has(failureKey({ provider: s.provider, mediaUrl: s.masterUrl })));
}

/**
 * Every row has failed. What next:
 *   'wait'   an agreed length is playable but the ?full=1 rows are pending:
 *            wait for them (fullListStep, FULL_WAIT_MS), once per play.
 *   'agree'  play the agreed length, before any re-resolve.
 *   'reload' no agreement: re-resolve if the budget allows, else end.
 *   'end'    the "no stream works" card.
 */
export function exhaustedAction({ canAgree = false, morePending = false, waited = false, budgetLeft = false } = {}) {
  if (canAgree) return morePending && !waited ? 'wait' : 'agree';
  return budgetLeft ? 'reload' : 'end';
}

/**
 * The full-list wait before an agreed length. Ends on the first alive row
 * (any language, ranked by `lang`), when the list is complete, or at
 * FULL_WAIT_MS. failoverStep never waits with no alive row, so it cannot
 * serve here.
 */
export function fullListStep({ sources = [], dead = new Set(), lang = null, morePending = false, waitedMs = 0 } = {}) {
  const alt = nextAlive(sources, dead, { lang });
  if (alt) return { wait: false, alt };
  if (morePending && (Number(waitedMs) || 0) < FULL_WAIT_MS) return { wait: true, alt: null };
  return { wait: false, alt: null };
}
