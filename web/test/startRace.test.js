import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  RACE_ROWS, RACE_GRACE_MS, RACE_MAX_MS, PROVEN_NO_FRAME_MS, HEDGE_START_MS, HEDGE_SWITCH_MS,
  hedgeRows, judgeMedia, parsePlaylist, probeRow, runHedge, raceMark, pickWinner,
} from '../lib/player/startRace';
import { nextAlive } from '../lib/player/deadSources';
import { shorterExit } from '../lib/player/lengthFacts';
import { toSource } from '../lib/backend';
import { getPlaylist, clearPlaylists } from '../lib/player/playlistCache';
import { takeSegment, hasSegment, clearSegments } from '../lib/player/segmentCache';

// RACE-SPEC.md (2026-12-24): TMDB 1402181 on a Fire TV took 61.4 s to the
// first frame, ~46 s of it on dead rows tried one at a time. The start now
// tests 2 or 3 rows of the head's language at once and plays the first one
// whose first segment arrives as real media.

const ts = (n = 4096) => { const u = new Uint8Array(n); for (let i = 0; i < n; i += 188) u[i] = 0x47; return u; };
const html = () => new TextEncoder().encode('<!doctype html><html><body>blocked</body></html>'.padEnd(2048, ' '));
const webp72 = () => { const u = new Uint8Array(72); u.set([0x52, 0x49, 0x46, 0x46], 0); u.set([0x57, 0x45, 0x42, 0x50], 8); return u; };
const masterText = () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nhi.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlo.m3u8\n';
const mediaText = (totalSec = 9000, n = 3) => `#EXTM3U\n#EXT-X-TARGETDURATION:${Math.ceil(totalSec / n)}\n${
  Array.from({ length: n }, (_, i) => `#EXTINF:${(totalSec / n).toFixed(3)},\nseg${i}.ts\n`).join('')}#EXT-X-ENDLIST\n`;

/** One fake origin per row: master, low rung, first segment. */
function origin(host, { delay = 50, seg = ts(), segStatus = 200, totalSec = 9000, masterStatus = 200, cors = true } = {}) {
  return {
    [`https://${host}/m.m3u8`]: { delay, status: masterStatus, body: masterText(), cors },
    [`https://${host}/lo.m3u8`]: { delay, body: mediaText(totalSec), cors },
    [`https://${host}/seg0.ts`]: { delay, status: segStatus, body: seg, cors },
  };
}

function fakeFetch(routes) {
  const calls = [];
  const fn = vi.fn((url, init = {}) => {
    calls.push(String(url));
    const r = routes[String(url)];
    return new Promise((resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init.signal?.aborted) { abort(); return; }
      init.signal?.addEventListener?.('abort', abort);
      if (!r || r.never) return; // never answers
      setTimeout(() => {
        if (r.cors === false) { reject(new TypeError('Failed to fetch')); return; }
        const body = typeof r.body === 'string' ? new TextEncoder().encode(r.body) : r.body;
        resolve({
          ok: (r.status || 200) < 400, status: r.status || 200, url: String(url),
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? (r.type || '') : null) },
          text: async () => new TextDecoder().decode(body),
          arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
        });
      }, r.delay ?? 50);
    });
  });
  fn.calls = calls;
  return fn;
}

const row = (id, provider, host, extra = {}) => ({ id, provider, masterUrl: `https://${host}/m.m3u8`, languages: ['Telugu'], progressive: false, ...extra });

beforeEach(() => { clearPlaylists(); clearSegments(); });
afterEach(() => { vi.useRealTimers(); });

describe('constants', () => {
  it('match the spec', () => {
    expect(RACE_ROWS).toBe(3);
    expect(RACE_GRACE_MS).toBe(300);
    expect(RACE_MAX_MS).toBe(4000);
    expect(PROVEN_NO_FRAME_MS).toBe(10000);
    // Web only (RACE-SPEC-V2.md, PROVIDER-MATRIX.md); the APK sets its own.
    expect(HEDGE_START_MS).toBe(800);
    expect(HEDGE_SWITCH_MS).toBe(2500);
  });
});

describe('hedgeRows: the exclusions from RACE-SPEC.md', () => {
  const ids = (list, opts = {}) => hedgeRows(list, { head: list[0], ...opts }).rows.map((r) => r.id);

  it('Telugu head: a Hindi row is never probed', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('h', 'Mapple', 'h.test', { languages: ['Hindi'] }), row('b', 'Vidrift', 'b.test')];
    expect(ids(list)).toEqual(['b']);
  });

  it('an unlabelled row is not probed when the head is labelled', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('u', 'OneTouchTV', 'u.test', { languages: [] }), row('b', 'Vidrift', 'b.test')];
    expect(ids(list)).toEqual(['b']);
  });

  it('a failed Telugu guess is not probed as Telugu', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('g', 'Vidrock', 'g.test', { langRank: 'guess-failed' }), row('b', 'Vidrift', 'b.test')];
    expect(ids(list)).toEqual(['b']);
  });

  it('a lengthSuspect row stays out, unless every row is suspect', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('s', 'Vidrock', 's.test', { lengthSuspect: true }), row('b', 'Vidrift', 'b.test')];
    expect(ids(list)).toEqual(['b']);
    const all = list.map((r) => ({ ...r, lengthSuspect: true }));
    expect(ids(all)).toEqual(['s', 'b']);
  });

  it('NetMirror, newtv and single-use VaPlayer rows are never probed', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('n', 'NetMirror', 'n.test'), row('t', 'newtv', 't.test'),
      row('v', 'VaPlayer', 'v.test'), row('b', 'Vidrift', 'b.test')];
    expect(ids(list)).toEqual(['b']);
  });

  it('dead rows are not probed', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('b', 'Vidrift', 'b.test'), row('c', 'HubCloud', 'c.test')];
    expect(ids(list, { dead: new Set(['b']) })).toEqual(['c']);
  });
});

describe('judgeMedia', () => {
  it('TS sync bytes and fMP4 boxes are media', () => {
    expect(judgeMedia(ts(), { status: 200 }).verdict).toBe('proven');
    const mp4 = new Uint8Array(4096); mp4.set(new TextEncoder().encode('ftypisom'), 4);
    expect(judgeMedia(mp4, { status: 200 }).verdict).toBe('proven');
  });
  it('a PNG-wrapped TS (CastleTV) is media', () => {
    const u = ts(4096 + 120); const wrapped = new Uint8Array(4096 + 120);
    wrapped.set([0x89, 0x50, 0x4e, 0x47], 0); wrapped.set(u.subarray(0, 4096), 120);
    expect(judgeMedia(wrapped, { status: 200 }).verdict).toBe('proven');
  });
  it('html, a tiny placeholder and an http error are refused', () => {
    expect(judgeMedia(html(), { status: 200 })).toMatchObject({ verdict: 'refused', reason: 'html' });
    expect(judgeMedia(webp72(), { status: 200 })).toMatchObject({ verdict: 'refused', reason: 'short 72b' });
    expect(judgeMedia(ts(), { status: 403 })).toMatchObject({ verdict: 'refused', reason: 'http 403' });
  });
  it('unknown binary is not proven and not refused', () => {
    const u = new Uint8Array(4096).map((_, i) => (i * 37) % 251);
    expect(judgeMedia(u, { status: 200 }).verdict).toBe('unknown');
  });
});

describe('parsePlaylist', () => {
  it('reads the lowest rung of a master and the length of a finished playlist', () => {
    const m = parsePlaylist(masterText(), 'https://x.test/m.m3u8');
    expect(m.master).toBe(true);
    expect(m.start).toBe('https://x.test/lo.m3u8');
    const p = parsePlaylist(mediaText(6000, 3), 'https://x.test/lo.m3u8');
    expect(p.segments[0].url).toBe('https://x.test/seg0.ts');
    expect(p.durationSec).toBeCloseTo(6000, 0);
  });
});

describe('probeRow', () => {
  it('one fetch each for master, rung and first segment; caches them for the player', async () => {
    const f = fakeFetch(origin('a.test'));
    const r = await probeRow(row('a', 'CastleTV', 'a.test'), { fetchImpl: f });
    expect(r.verdict).toBe('proven');
    expect(f.calls).toEqual(['https://a.test/m.m3u8', 'https://a.test/lo.m3u8', 'https://a.test/seg0.ts']);
    expect(r.requests).toBe(3);
    expect(r.durationSec).toBeCloseTo(9000, 0);
  });

  it('a CORS failure on a row the player could still play is unknown, not refused', async () => {
    const f = fakeFetch({ 'https://m.test/film.mp4': { cors: false } });
    const r = await probeRow({ id: 'm', provider: 'MultiMovies', masterUrl: 'https://vm/ts-proxy?url=x', webDirectUrl: 'https://m.test/film.mp4', progressive: true, languages: ['Telugu'] }, { fetchImpl: f });
    expect(r.verdict).toBe('unknown');
  });

  it('an mp4 row is checked with one 256 KB range read', async () => {
    const mp4 = new Uint8Array(4096); mp4.set(new TextEncoder().encode('ftypisom'), 4);
    const f = fakeFetch({ 'https://m.test/film.mp4': { body: mp4 } });
    const r = await probeRow({ id: 'm', provider: 'MultiMovies', masterUrl: 'https://m.test/film.mp4', progressive: true, languages: ['Telugu'] }, { fetchImpl: f });
    expect(r.verdict).toBe('proven');
    expect(f.mock.calls[0][1].headers.Range).toBe('bytes=0-262143');
  });
});

// RACE-SPEC-V2.md (2026-12-24): proving rows BEFORE play slowed healthy heads
// (Leo 1.06 -> 2.24 s, RRR 1.02 -> 3.00 s). The head now plays at once and is
// never probed. Only a head with no media bytes at HEDGE_START_MS gets the
// next rows probed, and the player moves once, to a proven row, from
// HEDGE_SWITCH_MS.
describe('hedgeRows: who is probed beside the head', () => {
  it('up to RACE_ROWS - 1 rows after the head, each from another provider and host than the head', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('a2', 'CastleTV', 'a2.test'), row('b', 'Vidrift', 'b.test'),
      row('c', 'HubCloud', 'c.test'), row('d', 'Vidout', 'd.test')];
    expect(hedgeRows(list, { head: list[0] }).rows.map((r) => r.id)).toEqual(['b', 'c']);
    expect(RACE_ROWS - 1).toBe(2);
  });

  it('CastleTV and VidRock on one CDN host are not an alternative to each other', () => {
    const list = [row('a', 'CastleTV', 'img.cdn.test'), row('v', 'VidRock', 'img.cdn.test'), row('b', 'Vidrift', 'b.test')];
    expect(hedgeRows(list, { head: list[0] }).rows.map((r) => r.id)).toEqual(['b']);
  });

  it('a row the server refused by its bytes is never probed', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('g', 'GDMirror', 'g.test', { bytesRefused: true }), row('b', 'Vidrift', 'b.test')];
    expect(hedgeRows(list, { head: list[0] }).rows.map((r) => r.id)).toEqual(['b']);
  });

  it('a NetMirror head is not fetched; its provider and host still count', () => {
    const list = [row('n', 'NetMirror', 'n.test'), row('n2', 'NetMirror', 'n2.test'), row('x', 'Vidout', 'n.test'), row('a', 'CastleTV', 'a.test')];
    expect(hedgeRows(list, { head: list[0] }).rows.map((r) => r.id)).toEqual(['a']);
  });

  it('no other row, or a viewer pick: no hedge', () => {
    const list = [row('a', 'CastleTV', 'a.test'), row('b', 'Vidrift', 'b.test')];
    expect(hedgeRows([list[0]], { head: list[0] })).toMatchObject({ rows: [], why: 'one-row' });
    expect(hedgeRows(list, { head: list[0], picked: true })).toMatchObject({ rows: [], why: 'viewer-pick' });
  });
});

describe('server byte check (toSource)', () => {
  it('a 403, 404 or 410 refusal survives toSource; a timeout or a pass does not', () => {
    const raw = (byteCheck) => ({ provider: 'gdmirror', url: 'https://g.test/m.m3u8', container: 'hls', languages: ['Telugu'], byteCheck });
    expect(toSource(raw({ ok: false, reason: 'segment http 403' })).bytesRefused).toBe(true);
    expect(toSource(raw({ ok: false, reason: 'segment http 410' })).bytesRefused).toBe(true);
    expect(toSource(raw({ ok: false, reason: 'timeout' })).bytesRefused).toBe(false);
    expect(toSource(raw({ ok: true })).bytesRefused).toBe(false);
    expect(toSource(raw(undefined)).bytesRefused).toBe(false);
  });

  it('failover never prefers a refused row inside its language', () => {
    const list = [row('g', 'GDMirror', 'g.test', { bytesRefused: true }), row('b', 'Vidrift', 'b.test')];
    expect(nextAlive(list, new Set(), { lang: 'Telugu' }).id).toBe('b');
    expect(nextAlive(list, new Set(['b']), { lang: 'Telugu' }).id).toBe('g');
  });
});

describe('runHedge', () => {
  const head = row('a', 'CastleTV', 'a.test');
  const b = row('b', 'Vidrift', 'b.test');
  const c = row('c', 'HubCloud', 'c.test');
  const hedge = (routes, opts = {}) => {
    const f = fakeFetch(routes);
    const ev = { switched: [], ended: [], results: 0 };
    const h = runHedge({ head, rows: [b, c], fetchImpl: f, runtimeMin: 150, mediaType: 'movie',
      onResult: () => { ev.results += 1; }, onSwitch: (o) => ev.switched.push(o), onEnd: (o) => ev.ended.push(o), ...opts });
    return { f, h, ev };
  };
  const all = () => ({ ...origin('a.test'), ...origin('b.test'), ...origin('c.test') });

  it('the head is never probed; bytes before HEDGE_START_MS mean no probe at all', async () => {
    vi.useFakeTimers();
    const { f, h, ev } = hedge(all());
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS - 100);
    h.headBytes();
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.calls).toEqual([]);
    expect(ev.switched).toEqual([]);
  });

  it('a silent head: the next rows are probed at HEDGE_START_MS, the switch waits for HEDGE_SWITCH_MS', async () => {
    vi.useFakeTimers();
    const { f, ev } = hedge({ ...origin('b.test'), ...origin('c.test', { delay: 100 }) });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS - 1);
    expect(f.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls).toEqual(['https://b.test/m.m3u8', 'https://c.test/m.m3u8']);
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS - HEDGE_START_MS - 10);
    expect(ev.switched).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(ev.switched).toHaveLength(1);
    expect(ev.switched[0].winner.id).toBe('b');
    expect(f.calls.some((u) => u.includes('a.test'))).toBe(false);
    // Rule 6: the head left for being slow is not dead: "slow", kept, after the proven rows.
    expect(ev.switched[0].results.get('a')).toMatchObject({ verdict: 'slow' });
    const marked = raceMark([head, b, c], ev.switched[0].results);
    expect(marked.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(nextAlive(marked, new Set(['b']), { lang: 'Telugu' }).id).toBe('c');
    expect(nextAlive(marked, new Set(['b', 'c']), { lang: 'Telugu' }).id).toBe('a');
  });

  it('the head gets bytes while probes run: probes stop, facts kept, no switch', async () => {
    vi.useFakeTimers();
    const { f, h, ev } = hedge({ ...origin('b.test'), ...origin('c.test', { delay: 2000 }) });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 200);
    expect(h.results.get('b').verdict).toBe('proven');
    h.headBytes();
    await vi.advanceTimersByTimeAsync(10000);
    expect(ev.switched).toEqual([]);
    expect(h.results.get('b').verdict).toBe('proven');
    expect(h.results.has('c')).toBe(false);
    expect(f.calls.filter((u) => u.includes('c.test'))).toEqual(['https://c.test/m.m3u8']);
  });

  it('proven after HEDGE_SWITCH_MS: switched on the proof, up to RACE_MAX_MS after the probes began', async () => {
    vi.useFakeTimers();
    // 3 requests of 1000 ms: proven 3000 ms after the probes began.
    const { ev } = hedge({ ...origin('b.test', { delay: 1000 }), 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 3000 - 1);
    expect(ev.switched).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(ev.switched.map((s) => s.winner.id)).toEqual(['b']);
  });

  it('nobody proven by RACE_MAX_MS after the probes: no switch, the head plays on', async () => {
    vi.useFakeTimers();
    const { ev } = hedge({ 'https://b.test/m.m3u8': { never: true }, 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + RACE_MAX_MS - 1);
    expect(ev.ended).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(ev.switched).toEqual([]);
    expect(ev.ended).toHaveLength(1);
    expect(ev.ended[0].results.get('b').verdict).toBe('slow');
  });

  it('rank order among rows proven within RACE_GRACE_MS', async () => {
    vi.useFakeTimers();
    // c proven at +1800, b (ranked first) at +1950: inside the grace, b wins.
    const { ev } = hedge({ ...origin('b.test', { delay: 650 }), ...origin('c.test', { delay: 600 }) });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 2400);
    expect(ev.switched.map((s) => s.winner.id)).toEqual(['b']);
  });

  it('the head fails before HEDGE_START_MS: probes start then, and the first proof is taken at once', async () => {
    vi.useFakeTimers();
    const { f, h, ev } = hedge({ ...origin('b.test'), ...origin('c.test', { delay: 3000 }) });
    await vi.advanceTimersByTimeAsync(100);
    const cont = vi.fn();
    expect(h.headFailed(cont)).toBe(true);
    expect(f.calls).toEqual(['https://b.test/m.m3u8', 'https://c.test/m.m3u8']);
    await vi.advanceTimersByTimeAsync(149);
    expect(cont).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(cont).toHaveBeenCalledTimes(1);
    expect(cont.mock.calls[0][0].id).toBe('b');
    expect(ev.switched).toEqual([]);
  });

  it('the head fails after a row is proven: that row at once', async () => {
    vi.useFakeTimers();
    const { h } = hedge({ ...origin('b.test'), ...origin('c.test', { delay: 3000 }) });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 200);
    const cont = vi.fn();
    expect(h.headFailed(cont)).toBe(true);
    expect(cont).toHaveBeenCalledTimes(1);
    expect(cont.mock.calls[0][0].id).toBe('b');
  });

  it('the head fails and nothing is proven: wait at most RACE_MAX_MS, then normal failover', async () => {
    vi.useFakeTimers();
    const { h } = hedge({ 'https://b.test/m.m3u8': { never: true }, 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 100);
    const cont = vi.fn();
    expect(h.headFailed(cont)).toBe(true);
    await vi.advanceTimersByTimeAsync(RACE_MAX_MS - 101);
    expect(cont).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(cont).toHaveBeenCalledWith(null, expect.anything());
  });

  // Review 2026-12-24: bytes end the hedge while it holds the head's failure.
  // The held failure goes on to the normal failover at once (cont(null)),
  // nothing says the head plays, and onEnd/onSwitch are not called.
  it('bytes after a held failure: the failure goes to the normal failover, the line says so', async () => {
    vi.useFakeTimers();
    const { h, ev } = hedge({ 'https://b.test/m.m3u8': { never: true }, 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 100);
    const cont = vi.fn();
    expect(h.headFailed(cont)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    h.headBytes();
    expect(cont).toHaveBeenCalledTimes(1);
    expect(cont.mock.calls[0][0]).toBe(null);
    const line = cont.mock.calls[0][1].line;
    expect(line).toMatch(/winner=none\(head failed\)/);
    expect(line).not.toMatch(/head plays|head bytes/);
    expect(ev.ended).toHaveLength(0);
    expect(ev.switched).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(RACE_MAX_MS * 2);
    expect(cont).toHaveBeenCalledTimes(1);
  });

  it('the head fails and nothing is proven by RACE_MAX_MS: the line says head failed', async () => {
    vi.useFakeTimers();
    const { h } = hedge({ 'https://b.test/m.m3u8': { never: true }, 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 100);
    const cont = vi.fn();
    h.headFailed(cont);
    await vi.advanceTimersByTimeAsync(RACE_MAX_MS);
    expect(cont.mock.calls[0][1].line).toMatch(/winner=none\(head failed\)/);
  });

  it('a head that had bytes is not the hedge\'s to fail over', async () => {
    vi.useFakeTimers();
    const { h } = hedge(all());
    await vi.advanceTimersByTimeAsync(300);
    h.headBytes();
    expect(h.headFailed(vi.fn())).toBe(false);
  });

  it('switches at most once; after cancel nothing is reported', async () => {
    vi.useFakeTimers();
    const { h, ev } = hedge({ ...origin('b.test'), ...origin('c.test') });
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS + 10);
    expect(ev.switched).toHaveLength(1);
    expect(h.headFailed(vi.fn())).toBe(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(ev.switched).toHaveLength(1);
    const late = hedge({ ...origin('b.test'), ...origin('c.test') });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 10);
    late.h.cancel();
    await vi.advanceTimersByTimeAsync(10000);
    expect(late.ev.switched).toEqual([]);
    expect(late.ev.ended).toEqual([]);
  });

  it('length: a copy that fails the length rule is never switched to', async () => {
    vi.useFakeTimers();
    const { ev } = hedge({ ...origin('b.test', { totalSec: 600 }), ...origin('c.test', { delay: 200 }) });
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS + 10);
    expect(ev.switched.map((s) => s.winner.id)).toEqual(['c']);
    expect(raceMark([head, b, c], ev.switched[0].results).find((r) => r.id === 'b').race).toBe('refused');
  });

  it('length: a shorter copy is not switched to while the head is known full length', async () => {
    vi.useFakeTimers();
    // 6407 s of 163 min = 0.66 (Leo 949229).
    const { ev } = hedge({ ...origin('b.test', { totalSec: 6407 }), 'https://c.test/m.m3u8': { never: true } },
      { runtimeMin: 163, head: { ...head, durationSec: 163 * 60 } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + RACE_MAX_MS + 10);
    expect(ev.switched).toEqual([]);
    expect(ev.ended).toHaveLength(1);
  });

  it('Naa Wife Missing: both Telugu rows are the 99-min copy; at most one switch and no way back', async () => {
    vi.useFakeTimers();
    const short = { ...head, durationSec: 5964 };
    const { ev } = hedge({ ...origin('b.test', { totalSec: 5964 }), 'https://c.test/m.m3u8': { never: true } },
      { runtimeMin: 138, head: short });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + RACE_MAX_MS + 10);
    expect(ev.switched.map((s) => s.winner.id)).toEqual(['b']);
    const marked = raceMark([short, { ...b, durationSec: 5964 }, c], ev.switched[0].results);
    // The shorter copy plays on: no full-length row of its language to leave for.
    expect(shorterExit({ sources: marked, playing: marked[1], runtimeMin: 138 })).toBe(null);
  });

  it('a 72-byte stand-in (vidrock, showsst) is refused; its row stays in the list', async () => {
    vi.useFakeTimers();
    const { ev } = hedge({ ...origin('b.test', { seg: webp72() }), ...origin('c.test') });
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS + 10);
    expect(ev.switched[0].winner.id).toBe('c');
    expect(ev.switched[0].results.get('b')).toMatchObject({ verdict: 'refused', reason: 'short 72b' });
    expect(raceMark([head, b, c], ev.switched[0].results).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('the proven row\'s playlists and first segment are kept for the player', async () => {
    vi.useFakeTimers();
    const { ev } = hedge({ ...origin('b.test'), 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS + 10);
    expect(ev.switched[0].winner.id).toBe('b');
    expect(getPlaylist('https://b.test/m.m3u8')).not.toBe(null);
    expect(getPlaylist('https://b.test/lo.m3u8')).not.toBe(null);
    expect(takeSegment('https://b.test/seg0.ts').data.byteLength).toBe(4096);
    expect(hasSegment('https://b.test/seg0.ts')).toBe(false);
  });

  it('NetMirror is never fetched, even as the head', async () => {
    vi.useFakeTimers();
    const list = [row('n', 'NetMirror', 'n.test'), b, c];
    const { rows } = hedgeRows(list, { head: list[0] });
    const f = fakeFetch({ ...origin('b.test'), ...origin('c.test') });
    runHedge({ head: list[0], rows, fetchImpl: f });
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS + 10);
    expect(f.calls.length).toBeGreaterThan(0);
    expect(f.calls.some((u) => u.includes('n.test'))).toBe(false);
  });

  it('the summary line names rows and reasons, never urls', async () => {
    vi.useFakeTimers();
    const { ev } = hedge({ ...origin('b.test', { seg: html() }), ...origin('c.test') });
    await vi.advanceTimersByTimeAsync(HEDGE_SWITCH_MS + 10);
    const line = ev.switched[0].line;
    expect(line).toMatch(/^\[race\] hedge head=CastleTV probes@800ms rows=2 /);
    expect(line).toMatch(/Vidrift:refused\(html\)/);
    expect(line).toMatch(/HubCloud:proven@\d+ms/);
    expect(line).toMatch(/winner=HubCloud/);
    expect(line).not.toMatch(/https?:|\.test/);
  });

  it('head bytes during the probes: a stopped probe reads "stopped", not undefined', async () => {
    vi.useFakeTimers();
    const { h, ev } = hedge({ ...origin('b.test'), 'https://c.test/m.m3u8': { never: true } });
    await vi.advanceTimersByTimeAsync(HEDGE_START_MS + 300);
    h.headBytes();
    const line = ev.ended[0].line;
    expect(line).toMatch(/Vidrift:proven@\d+ms/);
    expect(line).toMatch(/HubCloud:stopped/);
    expect(line).toMatch(/winner=none\(head bytes@\d+ms\)/);
    expect(line).not.toMatch(/undefined/);
  });
});

describe('pickWinner (pure)', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  it('waits RACE_GRACE_MS from the proven row for a higher row in flight', () => {
    const results = new Map([['a', { verdict: 'pending' }], ['b', { verdict: 'proven', at: 100, length: 'ok' }], ['c', { verdict: 'pending' }]]);
    expect(pickWinner({ rows, results, startedAt: 0, now: 200 })).toMatchObject({ decided: false, waitUntil: 100 + RACE_GRACE_MS });
    expect(pickWinner({ rows, results, startedAt: 0, now: 400 })).toMatchObject({ decided: true, winner: rows[1] });
  });
});
