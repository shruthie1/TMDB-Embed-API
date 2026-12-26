'use client';
import { PREFERRED_LANGUAGE } from '../backend';
import { languageKey } from '../subtitles';
import { deadKey } from './deadSources';
import { planPlayUrl } from './directRoute';
import { putPlaylist } from './playlistCache';
import { putSegment } from './segmentCache';
import { lengthVerdict } from './runtimeCheck';
import { rowNeverRaced } from '../providers';

/**
 * Hedged start (RACE-SPEC-V2.md, 2026-12-24; rows and proof from RACE-SPEC.md,
 * same contract as the APK).
 *
 * Why: TMDB 1402181 on a Fire TV took 61.4 s to the first frame; ~46 s went
 * to dead rows tried one at a time. v1 proved rows BEFORE play, which rescued
 * dead heads but slowed healthy ones by 1 to 2 s (Leo 1.06 -> 2.24 s). Now
 * the head plays at once and is never probed. Only when it has no media
 * bytes at HEDGE_START_MS are the next rows of its language probed, each by
 * the route the player would use (planPlayUrl). A row is PROVEN when its
 * first segment arrives whole and looks like real media. From HEDGE_SWITCH_MS
 * the player moves once to the best proven row (runHedge).
 *
 * Web limits: a browser cannot set Referer or Origin, and many hosts send no
 * CORS headers. A fetch that fails on CORS alone (TypeError) is 'unknown',
 * never 'refused': <video src> and Safari's native HLS do not need CORS, and
 * an hls.js row fails over to the next server if its fetch really fails.
 *
 * Rows are never removed or moved. raceMark puts the verdict on the probed
 * rows (`race`), and deadSources.nextAlive tries proven rows first and
 * refused rows last inside one language rank, for this play only.
 */
export const RACE_ROWS = 3;
export const RACE_GRACE_MS = 300;
export const RACE_MAX_MS = 4000;
/** A proven row with no frame this long after it starts playing is left. */
export const PROVEN_NO_FRAME_MS = 10000;
/** mp4 rows: one Range read of the head of the file. */
export const RACE_MP4_BYTES = 256 * 1024;
/** Under this a "segment" is a placeholder (server segmentVerify MIN_SEGMENT_BYTES). */
export const RACE_MIN_SEGMENT_BYTES = 1024;
/** Upper bound on one segment read, so a wrong url cannot pull a whole film. */
const SEGMENT_READ_CAP = 32 * 1024 * 1024;
/**
 * Web only, measured on this platform (../web-race/PROVIDER-MATRIX.md,
 * 2026-12-24: 51% of healthy Telugu rows had no media bytes at 800 ms, 10% at
 * 2500 ms). The APK sets its own from phone and TV plays.
 */
export const HEDGE_START_MS = 800;
export const HEDGE_SWITCH_MS = 2500;

// Record `client.race` false: never fetched from here. NetMirror (CLAUDE.md
// rule 5) and VaPlayer (single-use, IP-bound links, providers/vaplayer.js).
// NetMirror's newtv path has no record of its own and stays here.
const NEWTV = /newtv/i;

const langKey = languageKey;
const PREF = langKey(PREFERRED_LANGUAGE);

function baseHref() {
  try { return globalThis.location?.href || 'http://localhost/'; } catch { return 'http://localhost/'; }
}
function abs(u, base) { try { return new URL(u, base || baseHref()).href; } catch { return null; } }

/** Host the bytes really come from: the inner `url=` of a proxied link. */
export function rowHost(row) {
  let url = planPlayUrl(row).url;
  for (let i = 0; i < 3 && url; i += 1) {
    let u;
    try { u = new URL(url, 'http://local.invalid'); } catch { return null; }
    const inner = u.searchParams.get('url');
    if (inner && /^https?:/i.test(inner)) { url = inner; continue; }
    return u.hostname === 'local.invalid' ? null : u.hostname.toLowerCase();
  }
  return null;
}

function neverRaced(row) {
  const name = String(row?.provider || '');
  return rowNeverRaced(name) || NEWTV.test(name) || Boolean(row?.netmirrorCatalog)
    || /^netmirror-/i.test(String(row?.id || ''));
}

/** The language a head row stands for: Telugu when it carries it, else its first tag, else none. */
function headLanguage(head) {
  const langs = (head?.languages || []).filter(Boolean).map(langKey);
  if (langs.includes(PREF)) return PREF;
  return langs[0] || null;
}

function inGroup(row, want) {
  const langs = (row?.languages || []).filter(Boolean).map(langKey);
  if (want == null) return langs.length === 0;
  if (!langs.includes(want)) return false;
  // A Telugu guess that failed twice on this title is not Telugu (server langRank).
  return !(row.langRank === 'guess-failed');
}

/**
 * The rows to probe beside the head, in list order, or none with the reason.
 * `head` is the row the player starts (it is never probed). Up to
 * RACE_ROWS - 1 rows of the head's language, each from another provider and
 * another host than the head and than each other: two rows on one CDN host
 * (CastleTV and VidRock share one) are not a real alternative. Never: NetMirror,
 * newtv, single-use links, unlabelled rows when the head is labelled, rows the
 * server refused by their bytes (toSource bytesRefused), dead rows, and
 * lengthSuspect rows unless every row is suspect.
 */
export function hedgeRows(sources = [], { head = null, dead = new Set(), picked = false } = {}) {
  if (picked) return { rows: [], why: 'viewer-pick' };
  const top = head || sources[0];
  if (!top) return { rows: [], why: 'no-rows' };
  if (top.langRank === 'guess-failed') return { rows: [], why: 'head-guess-failed' };
  const want = headLanguage(top);
  const isHead = (s) => s === top || (top.id != null && s.id === top.id);
  const group = (sources || []).filter((s) => s?.masterUrl && !isHead(s) && inGroup(s, want)
    && !neverRaced(s) && !s.unsupported && !s.bytesRefused && !dead.has(deadKey(s)));
  const allSuspect = group.length > 0 && group.every((s) => s.lengthSuspect);
  const providerOf = (s) => String(s.provider || '').toLowerCase();
  // The head's provider and host count even when the head itself is never
  // fetched (a NetMirror head).
  const providers = new Set([providerOf(top)]);
  const hosts = new Set();
  const headHost = rowHost(top);
  if (headHost) hosts.add(headHost);
  const rows = [];
  for (const s of group) {
    if (rows.length >= RACE_ROWS - 1) break;
    if (s.lengthSuspect && !allSuspect) continue;
    const p = providerOf(s);
    const h = rowHost(s);
    if (providers.has(p) || (h && hosts.has(h))) continue;
    providers.add(p);
    if (h) hosts.add(h);
    rows.push(s);
  }
  if (!rows.length) return { rows: [], why: 'one-row' };
  return { rows, why: null };
}

/**
 * Late rows (phone 1.2.108, FINDINGS F2, 2026-12-26; APK RowRace.latePlan, same
 * rules). A row that joined after the start (onMore) for a head that shows no
 * sign of life (`alive` false: no buffer, no duration, no frame). Rows of the
 * head's language only (Telugu ahead of any other), each on another provider
 * and host than the head and each other. The first such row decides: a row
 * never probed (NetMirror) is `direct` (it plays as in failover, no extra
 * request); else up to RACE_ROWS - 1 probeable rows race with today's hedge.
 * `dead`: failed this play (deadKey). `seen`: ids already raced this play.
 */
export function latePlan(sources = [], { head = null, alive = false, picked = false, dead = new Set(), seen = new Set() } = {}) {
  if (picked) return { direct: null, probe: [], why: 'viewer-pick' };
  if (alive) return { direct: null, probe: [], why: 'head-alive' };
  if (!head) return { direct: null, probe: [], why: 'no-head' };
  if (head.langRank === 'guess-failed') return { direct: null, probe: [], why: 'head-guess-failed' };
  const want = headLanguage(head);
  const isHead = (s) => s === head || (head.id != null && s.id === head.id);
  const providerOf = (s) => String(s.provider || '').toLowerCase();
  const providers = new Set([providerOf(head)]);
  const hosts = new Set();
  const headHost = rowHost(head);
  if (headHost) hosts.add(headHost);
  const picks = [];
  for (const s of sources || []) {
    if (picks.length >= RACE_ROWS - 1) break;
    if (!s?.masterUrl || isHead(s) || !inGroup(s, want) || s.unsupported || s.bytesRefused || s.lengthSuspect) continue;
    if (dead.has(deadKey(s)) || seen.has(s.id)) continue;
    const p = providerOf(s);
    const h = rowHost(s);
    if (providers.has(p) || (h && hosts.has(h))) continue;
    providers.add(p);
    if (h) hosts.add(h);
    picks.push(s);
  }
  if (!picks.length) return { direct: null, probe: [], why: 'no-late-row' };
  if (neverRaced(picks[0])) return { direct: picks[0], probe: [], why: null };
  return { direct: null, probe: picks.filter((s) => !neverRaced(s)), why: null };
}

/**
 * Review of APK 1.2.110 (2026-12-26): the head's sign of life for latePlan, the
 * same as the APK's RowRace.signOfLife: a frame, any byte of this play (a
 * playlist counts), a buffer, a duration or a ready player. The web read buffer
 * and duration only, so it moved off a head the APK kept.
 */
export function signOfLife({ frame = false, bytes = false, buffered = false, duration = false, ready = false } = {}) {
  return Boolean(frame || bytes || buffered || duration || ready);
}

/**
 * Review of APK 1.2.110: a late move went blind to a never-probed row. When that
 * row (`lateTo`) fails before a frame, the head it left plays again, unless the
 * viewer picked by hand or the head failed this play (`dead`, by deadKey).
 * APK RowRace.lateReturn.
 */
export function lateReturn({ failedId = null, lateTo = null, head = null, dead = new Set(), framed = false, picked = false } = {}) {
  if (failedId == null || failedId !== lateTo || !head || framed || picked) return null;
  if (dead.has(head.id ?? head.provider)) return null;
  return head;
}

/** When a late plan acts: HEDGE_START_MS after the head started, or now if that has passed. */
export function lateDueAt(headAt, now, startMs = HEDGE_START_MS) {
  return Math.max(now, headAt + startMs);
}

// ---- Media bytes ---------------------------------------------------------

function looksLikeHtml(u8) {
  const head = new TextDecoder('latin1').decode(u8.subarray(0, 512)).trimStart().toLowerCase();
  return head.startsWith('<!doctype') || head.startsWith('<html') || head.includes('<html')
    || head.startsWith('<?xml') || head.startsWith('<head') || head.startsWith('<body');
}
function looksLikeText(u8) {
  const n = Math.min(u8.length, 512);
  if (!n) return false;
  let printable = 0;
  for (let i = 0; i < n; i += 1) {
    const c = u8[i];
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127)) printable += 1;
  }
  return printable / n > 0.97;
}
// MPEG-TS: 0x47 every 188 bytes. CastleTV wraps segments in a fake image
// header, so the pattern is searched, not read at offset 0.
function hasTsSync(u8) {
  for (let i = 0; i + 188 * 2 < u8.length && i < 2048; i += 1) {
    if (u8[i] === 0x47 && u8[i + 188] === 0x47 && u8[i + 376] === 0x47) return true;
  }
  return false;
}
function indexOfAscii(u8, word, limit = 4096) {
  const end = Math.min(u8.length, limit) - word.length;
  outer: for (let i = 0; i <= end; i += 1) {
    for (let j = 0; j < word.length; j += 1) if (u8[i + j] !== word.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}
function containerOf(u8) {
  if (hasTsSync(u8)) return 'ts';
  if (['ftyp', 'styp', 'moof', 'moov', 'sidx', 'mdat'].some((t) => indexOfAscii(u8, t) >= 0)) return 'mp4';
  if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return 'mkv';
  return null;
}
function isImage(u8) {
  return (u8[0] === 0x89 && u8[1] === 0x50) || (u8[0] === 0xff && u8[1] === 0xd8)
    || (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46)
    || (indexOfAscii(u8, 'RIFF', 4) === 0 && indexOfAscii(u8, 'WEBP', 16) === 8);
}

/**
 * One verdict on fetched bytes: 'proven' (real media), 'refused' (an error,
 * a page, a placeholder) or 'unknown' (binary we cannot read: not proof of
 * death, server segmentVerify passes it too).
 */
export function judgeMedia(u8, { status = 200, contentType = '', encrypted = false } = {}) {
  const ct = String(contentType || '').toLowerCase();
  if (status && (status < 200 || status >= 300)) return { verdict: 'refused', reason: `http ${status}` };
  if (looksLikeHtml(u8)) return { verdict: 'refused', reason: 'html' };
  if (u8.length < RACE_MIN_SEGMENT_BYTES) return { verdict: 'refused', reason: `short ${u8.length}b` };
  const container = containerOf(u8);
  if (container) return { verdict: 'proven', reason: null, container };
  if (ct.includes('text/html')) return { verdict: 'refused', reason: 'html' };
  if (looksLikeText(u8)) return { verdict: 'refused', reason: 'text' };
  // AES-128 bytes look random: a whole, non-text segment is the proof we can have.
  if (encrypted) return { verdict: 'proven', reason: 'encrypted', container: 'encrypted' };
  if (isImage(u8)) return { verdict: 'refused', reason: 'image' };
  return { verdict: 'unknown', reason: 'container-unknown' };
}

/** File length from an mp4 `mvhd` box in the bytes read, or null. */
export function mp4DurationSec(u8) {
  const i = indexOfAscii(u8, 'mvhd', u8.length);
  if (i < 4 || i + 36 > u8.length) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = u8[i + 4];
  const scale = version === 1 ? dv.getUint32(i + 24) : dv.getUint32(i + 16);
  const dur = version === 1 ? dv.getUint32(i + 28) * 2 ** 32 + dv.getUint32(i + 32) : dv.getUint32(i + 20);
  if (!(scale > 0) || !(dur > 0)) return null;
  return Math.round((dur / scale) * 10) / 10;
}

// ---- Playlists -------------------------------------------------------------

function attr(line, name) {
  const m = String(line).match(new RegExp(`(?:^|[,:])${name}=("([^"]*)"|[^,]*)`, 'i'));
  return m ? (m[2] != null ? m[2] : m[1]) : null;
}

/**
 * The parts of a playlist the race needs. `start`: the rung hls.js starts
 * on (useHls picks the lowest bitrate). Length only from a finished playlist.
 */
export function parsePlaylist(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());
  const out = { master: false, variants: [], start: null, segments: [], ended: false, encrypted: false, map: null, durationSec: null };
  let pendingInf = null;
  let pendingRange = null;
  let total = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (!l) continue;
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      out.master = true;
      let j = i + 1;
      while (j < lines.length && (!lines[j] || lines[j].startsWith('#'))) j += 1;
      if (j < lines.length) out.variants.push({ url: abs(lines[j], baseUrl), bandwidth: Number(attr(l, 'BANDWIDTH')) || Infinity });
      i = j;
      continue;
    }
    if (l.startsWith('#EXTINF:')) { pendingInf = parseFloat(l.slice(8)) || 0; continue; }
    if (l.startsWith('#EXT-X-BYTERANGE:')) { pendingRange = l.slice(17); continue; }
    if (l.startsWith('#EXT-X-ENDLIST')) { out.ended = true; continue; }
    if (l.startsWith('#EXT-X-KEY')) { const m = attr(l, 'METHOD'); if (m && m.toUpperCase() !== 'NONE') out.encrypted = true; continue; }
    if (l.startsWith('#EXT-X-MAP')) { const u = attr(l, 'URI'); if (u && !out.map) out.map = abs(u, baseUrl); continue; }
    if (l.startsWith('#')) continue;
    if (pendingInf != null) {
      total += pendingInf;
      out.segments.push({ url: abs(l, baseUrl), duration: pendingInf, byterange: pendingRange });
      pendingInf = null; pendingRange = null;
    }
  }
  if (out.variants.length) {
    out.start = out.variants.reduce((a, b) => (b.bandwidth < a.bandwidth ? b : a)).url;
  }
  if (out.ended && total > 0) out.durationSec = Math.round(total * 10) / 10;
  return out;
}

// ---- One row -------------------------------------------------------------

async function readCapped(res, max) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.length > max ? buf.subarray(0, max) : buf;
  }
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    n += value.length;
    if (n >= max) { try { await reader.cancel(); } catch { /* closed */ } break; }
  }
  const out = new Uint8Array(Math.min(n, max));
  let at = 0;
  for (const p of parts) {
    const take = Math.min(p.length, out.length - at);
    out.set(p.subarray(0, take), at);
    at += take;
    if (at >= out.length) break;
  }
  return out;
}

function rangeHeader(byterange) {
  const m = String(byterange || '').match(/^(\d+)(?:@(\d+))?$/);
  if (!m) return null;
  const len = Number(m[1]);
  const off = Number(m[2] || 0);
  return `bytes=${off}-${off + len - 1}`;
}

/**
 * Test one row by its play route: master, starting rung, first segment (HLS)
 * or the first RACE_MP4_BYTES (mp4). One fetch each, no retries. A proven
 * row's playlists and segment are kept for the player (playlistCache,
 * segmentCache). Never throws.
 */
export async function probeRow(row, { fetchImpl = globalThis.fetch, signal, now = Date.now, base = baseHref() } = {}) {
  const t0 = now();
  const plan = planPlayUrl(row);
  const res = { id: row.id, provider: row.provider, mode: plan.mode, progressive: Boolean(row.progressive),
    verdict: 'unknown', reason: null, requests: 0, bytes: 0, ms: 0, fetchMs: 0, durationSec: null };
  const init = (headers) => ({ signal, credentials: 'omit', ...(plan.referrerPolicy ? { referrerPolicy: plan.referrerPolicy } : {}), ...(headers ? { headers } : {}) });
  const get = async (url, headers) => {
    res.requests += 1;
    const started = now();
    const r = await fetchImpl(url, init(headers));
    return { r, started, ttfb: now() - started, finalUrl: r.url || url };
  };
  const text = async (g) => { const t = await g.r.text(); res.bytes += t.length; return t; };
  const done = (verdict, reason, extra = {}) => Object.assign(res, { verdict, reason, ms: now() - t0, ...extra });
  try {
    const playUrl = abs(plan.url, base);
    if (!playUrl) return done('unknown', 'bad url');
    if (row.progressive) {
      const g = await get(playUrl, { Range: `bytes=0-${RACE_MP4_BYTES - 1}` });
      const u8 = await readCapped(g.r, RACE_MP4_BYTES);
      res.bytes += u8.length;
      const j = judgeMedia(u8, { status: g.r.status, contentType: g.r.headers?.get?.('content-type') });
      return done(j.verdict, j.reason, { durationSec: j.verdict === 'proven' ? mp4DurationSec(u8) : null });
    }
    const m = await get(playUrl);
    const mText = await text(m);
    if (!m.r.ok) return done('refused', `master http ${m.r.status}`);
    if (!mText.trimStart().startsWith('#EXTM3U')) return done('refused', looksLikeHtml(new TextEncoder().encode(mText.slice(0, 512))) ? 'master html' : 'master not hls');
    const master = parsePlaylist(mText, m.finalUrl);
    let media = master;
    let mediaReq = null;
    let mediaText = null;
    if (master.master) {
      if (!master.start) return done('refused', 'no variants');
      mediaReq = await get(master.start);
      mediaText = await text(mediaReq);
      if (!mediaReq.r.ok) return done('refused', `playlist http ${mediaReq.r.status}`);
      if (!mediaText.trimStart().startsWith('#EXTM3U')) return done('refused', 'playlist not hls');
      media = parsePlaylist(mediaText, mediaReq.finalUrl);
    }
    const seg = media.segments[0];
    if (!seg?.url) return done('refused', 'no segments');
    const range = seg.byterange ? rangeHeader(seg.byterange) : null;
    const s = await get(seg.url, range ? { Range: range } : null);
    const u8 = await readCapped(s.r, SEGMENT_READ_CAP);
    res.bytes += u8.length;
    const segMs = now() - s.started;
    const j = judgeMedia(u8, { status: s.r.status, contentType: s.r.headers?.get?.('content-type'), encrypted: media.encrypted });
    done(j.verdict, j.reason, { durationSec: media.durationSec });
    res.fetchMs = res.ms;
    if (j.verdict === 'proven') {
      // Handed to hls.js: the same urls it will ask for, so nothing is fetched twice.
      try {
        putPlaylist(playUrl, mText, m.finalUrl);
        if (mediaReq) putPlaylist(master.start, mediaText, mediaReq.finalUrl);
        if (!range && s.r.status === 200) {
          const buf = u8.buffer.byteLength === u8.byteLength ? u8.buffer : u8.slice().buffer;
          putSegment(seg.url, buf, { ms: segMs, ttfbMs: s.ttfb });
        }
      } catch { /* the race result stands without reuse */ }
    }
    return res;
  } catch (e) {
    if (e?.name === 'AbortError') return done('slow', 'cut');
    // TypeError: network or CORS. The browser does not say which, and CORS
    // alone does not stop <video src> or native HLS.
    return done('unknown', 'network');
  }
}

// ---- The race ------------------------------------------------------------

const lengthRank = (r) => (r?.length === 'shorter' ? 1 : 0);

/**
 * Pure decision. `results` id -> { verdict: 'pending'|'proven'|'refused'|
 * 'unknown'|'slow', at (ms from start), length }. A proven row with length
 * 'mismatch' never wins; 'shorter' ranks after every full or unknown length.
 * Returns { decided, winner } or { decided: false, waitUntil }.
 */
export function pickWinner({ rows = [], results = new Map(), startedAt = 0, now = Date.now() } = {}) {
  const deadline = startedAt + RACE_MAX_MS;
  const key = (i, r) => lengthRank(r) * 1000 + i;
  let best = null;
  rows.forEach((row, i) => {
    const r = results.get(row.id);
    if (r?.verdict !== 'proven' || r.length === 'mismatch') return;
    const k = key(i, r);
    if (!best || k < best.k) best = { row, r, k };
  });
  const pending = rows.map((row, i) => ({ i, r: results.get(row.id) })).filter((x) => !x.r || x.r.verdict === 'pending');
  if (!best) {
    if (!pending.length || now >= deadline) return { decided: true, winner: null };
    return { decided: false, waitUntil: deadline };
  }
  const ahead = pending.some((x) => key(x.i, null) < best.k);
  if (!ahead) return { decided: true, winner: best.row };
  const until = Math.min(startedAt + (Number(best.r.at) || 0) + RACE_GRACE_MS, deadline);
  if (now >= until) return { decided: true, winner: best.row };
  return { decided: false, waitUntil: until };
}

function lengthOf(res, { runtimeMin, mediaType, strict }) {
  if (mediaType !== 'movie' || !(Number(res.durationSec) > 0)) return 'unknown';
  return lengthVerdict(runtimeMin, res.durationSec, 'movie', { strict });
}

/** One line per race. Provider names and reasons only, never urls. */
export function raceLine({ rows, results, winner, decidedMs, head = null, probesAt = null, note = null }) {
  let req = 0; let bytes = 0;
  const parts = rows.map((row) => {
    const r = results.get(row.id) || {};
    req += r.requests || 0; bytes += r.bytes || 0;
    const len = r.length && r.length !== 'unknown' && r.length !== 'ok' ? `,${r.length}` : '';
    if (r.verdict === 'proven') return `${row.provider}:proven@${Math.round(r.at)}ms${len}`;
    if (r.verdict === 'pending') return `${row.provider}:pending`;
    if (!r.verdict) return `${row.provider}:stopped`;
    return `${row.provider}:${r.verdict}(${r.reason || '?'})${Number.isFinite(r.at) ? `@${Math.round(r.at)}ms` : ''}`;
  });
  const w = winner ? results.get(winner.id) : null;
  const reusable = w && !w.progressive ? Math.round(w.fetchMs || 0) : 0;
  const pre = head ? `[race] hedge head=${head.provider}${probesAt != null ? ` probes@${Math.round(probesAt)}ms` : ' probes=none'}` : '[race]';
  return `${pre} rows=${rows.length} ${parts.join(' ')} winner=${winner ? winner.provider : `none(${note || 'head plays'})`} decided=${Math.round(decidedMs ?? -1)}ms req=${req} bytes=${bytes} reusableMs=${reusable}`;
}

/**
 * The hedge (RACE-SPEC-V2.md). The head row is already playing when this
 * starts; it is never probed. At HEDGE_START_MS, with no media bytes from the
 * head yet, `rows` (hedgeRows) are probed in parallel. From HEDGE_SWITCH_MS,
 * still without head bytes, the best proven row is handed to `onSwitch` once;
 * a row proven later is handed over on its proof, until RACE_MAX_MS after the
 * probes began. Then the head plays on (`onEnd`).
 *
 * The caller reports the head: `headBytes()` (real media arrived: probes stop,
 * facts kept) and `headFailed(cont)` (an error: the best proven row goes to
 * `cont` at once, or the first proof, or null at RACE_MAX_MS for the normal
 * failover). `headFailed` returns false when the hedge is over: the caller
 * fails over as before. `cancel()` stops every fetch and every callback.
 *
 * Length (RACE-SPEC.md rule 6 on the proven rows): a 'mismatch' never wins;
 * a 'shorter' copy is not moved to while the head is known full length, so a
 * length rule can never send the player back and forth between them.
 */
export function runHedge({ head, rows = [], fetchImpl = globalThis.fetch, runtimeMin = null, mediaType = null,
  strict = false, now = Date.now, base, onResult, onSwitch, onEnd, startedAt = null } = {}) {
  // A late hedge (latePlan) counts its delays from the head's start, not from the join.
  const t0 = startedAt ?? now();
  const results = new Map();
  const controllers = new Map();
  const headLength = lengthOf({ durationSec: head?.durationSec }, { runtimeMin, mediaType, strict });
  let state = 'waiting'; // 'waiting' -> 'probing' -> 'over'
  let probesAt = null;
  let timer = null;
  let failCont = null;
  const call = (fn, ...args) => { try { fn?.(...args); } catch { /* the hedge never breaks play */ } };
  const line = (winner, note = null) => raceLine({ rows: probesAt == null ? [] : rows, results, winner, head,
    probesAt: probesAt == null ? null : probesAt - t0, decidedMs: now() - t0, note });
  const dropPending = (asSlow) => {
    for (const row of rows) {
      const r = results.get(row.id);
      if (r?.verdict !== 'pending') continue;
      try { controllers.get(row.id)?.abort(); } catch { /* done */ }
      if (asSlow) results.set(row.id, { ...r, verdict: 'slow', reason: `cut ${RACE_MAX_MS}ms`, at: RACE_MAX_MS });
      else results.delete(row.id);
    }
  };
  const over = () => { state = 'over'; clearTimeout(timer); timer = null; };
  // The proven rows the player may be moved to, as pickWinner reads them.
  const usable = () => {
    if (headLength !== 'ok') return results;
    const m = new Map(results);
    for (const [id, r] of m) if (r.verdict === 'proven' && r.length === 'shorter') m.set(id, { ...r, verdict: 'refused', reason: 'shorter than head' });
    return m;
  };
  const bestProven = (m) => {
    let best = null;
    rows.forEach((row, i) => {
      const r = m.get(row.id);
      if (r?.verdict !== 'proven' || r.length === 'mismatch') return;
      const k = lengthRank(r) * 1000 + i;
      if (!best || k < best.k) best = { row, k };
    });
    return best ? best.row : null;
  };
  const finish = (winner) => {
    const cont = failCont;
    over();
    dropPending(false);
    // Rule 6: a head left for no bytes is slow, not dead; it keeps its place
    // and comes back after the proven rows of its language.
    if (winner && !cont && head?.id != null) {
      results.set(head.id, { id: head.id, provider: head.provider, verdict: 'slow', reason: 'no bytes', at: now() - t0 });
    }
    const out = { winner, results, line: line(winner, cont && !winner ? 'head failed' : null) };
    if (cont) call(cont, winner, out);
    else if (winner) call(onSwitch, out);
    else call(onEnd, out);
  };
  const evaluate = () => {
    if (state !== 'probing') return;
    const t = now();
    const deadline = probesAt + RACE_MAX_MS;
    if (t >= deadline) dropPending(true);
    const pending = [...results.values()].some((r) => r.verdict === 'pending');
    let wake = deadline;
    if (failCont) {
      const w = bestProven(usable());
      if (w || !pending || t >= deadline) { finish(w); return; }
    } else if (t - t0 >= HEDGE_SWITCH_MS) {
      const p = pickWinner({ rows, results: usable(), startedAt: probesAt, now: t });
      if (p.decided) { finish(p.winner); return; }
      wake = Math.min(wake, p.waitUntil);
    } else wake = Math.min(wake, t0 + HEDGE_SWITCH_MS);
    clearTimeout(timer);
    timer = setTimeout(evaluate, Math.max(0, wake - now()));
  };
  const startProbes = () => {
    if (state !== 'waiting') return;
    state = 'probing';
    probesAt = now();
    for (const row of rows) {
      const ctl = new AbortController();
      controllers.set(row.id, ctl);
      results.set(row.id, { id: row.id, provider: row.provider, verdict: 'pending' });
      probeRow(row, { fetchImpl, signal: ctl.signal, now, base }).then((res) => {
        if (state !== 'probing' || results.get(row.id)?.verdict !== 'pending') return;
        res.at = now() - probesAt;
        res.length = res.verdict === 'proven' ? lengthOf(res, { runtimeMin, mediaType, strict }) : 'unknown';
        results.set(row.id, res);
        call(onResult, results);
        evaluate();
      });
    }
    evaluate();
  };
  if (rows.length) timer = setTimeout(startProbes, Math.max(0, t0 + HEDGE_START_MS - now()));
  else state = 'over';

  return {
    results,
    get state() { return state; },
    headBytes() {
      if (state === 'over') return;
      // The head's failure is held: bytes do not undo it. It goes on to the
      // normal failover now (cont(null)), as it would with no hedge.
      if (failCont) { finish(null); return; }
      dropPending(false);
      const at = Math.round(now() - t0);
      over();
      call(onEnd, { winner: null, results, line: line(null, `head bytes@${at}ms`) });
    },
    headFailed(cont) {
      if (state === 'over') return false;
      failCont = typeof cont === 'function' ? cont : () => {};
      if (state === 'waiting') { clearTimeout(timer); startProbes(); } else evaluate();
      return true;
    },
    cancel() {
      if (state === 'over') return;
      over();
      for (const c of controllers.values()) { try { c.abort(); } catch { /* done */ } }
    },
  };
}

/**
 * The raced rows with their verdict for this play (`race`), everything else
 * untouched, same order. A proven copy of the wrong length counts as refused.
 * deadSources.nextAlive reads `race`.
 */
export function raceMark(sources = [], results = new Map()) {
  if (!results?.size) return sources;
  return sources.map((s) => {
    const r = results.get(s?.id);
    if (!r) return s.race ? { ...s, race: undefined } : s;
    const race = r.verdict === 'proven' && r.length === 'mismatch' ? 'refused' : r.verdict;
    return s.race === race ? s : { ...s, race };
  });
}

/** Drop old race marks (a new first list is a new play). */
export function clearRaceMarks(sources = []) {
  return sources.some((s) => s?.race) ? sources.map((s) => (s?.race ? { ...s, race: undefined } : s)) : sources;
}
