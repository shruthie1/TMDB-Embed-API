import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AGREE_TOLERANCE_SEC, AGREE_MIN_RATIO, AGREE_FLOOR_MIN,
  shortCandidate, originOf, findAgreement, createAgreement, exhaustedAction, fullListStep, agreedRows,
} from '../lib/player/agreedLength';
import { FULL_WAIT_MS } from '../lib/player/fullWait';
import { createFailoverBudget, createReportOnce, failureKey } from '../lib/player/failoverBudget';

const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');

// movie/1793054 "Naa Wife Missing", TMDB runtime 138 min. Measured 2026-12-24
// 05:38 UTC from the local server (one /api/streams answer, 11 rows):
// CastleTV 720p HLS sums to 5965.8 s, MultiMovies mp4s probe at 5965.76 s.
// Every row is the same 99.4 min cut, so every row was rejected as too short.
const enc = encodeURIComponent;
const MM1 = { key: 1, provider: 'multimovies', mediaUrl: `/ts-proxy?url=${enc('https://bcdnt.hakunaymatata.com/resource/af4a9da3.mp4?sig=1')}`, durationSec: 5965.76 };
const MM2 = { key: 2, provider: 'multimovies', mediaUrl: `/ts-proxy?url=${enc('https://bcdnt.hakunaymatata.com/bt/d1a6d18f.mp4?sig=1')}`, durationSec: 5965.76 };
const CASTLE = { key: 3, provider: 'CastleTV', mediaUrl: `/m3u8-proxy?url=${enc('https://img1.fcxmb.com/hls_mps/189a/720/index_266.m3u8?t=1')}`, durationSec: 5965.8 };
const CASTLE_DEMUX = { key: 4, provider: 'CastleTV', mediaUrl: '/castle-demux/e149d6574dd692c7b75932f8/master.m3u8', durationSec: 5965.8 };
const RUNTIME = 138;
// The Player's pick among the agreed rows: here, the first one.
const PICK = (keys) => ({ id: keys[0] });

describe('which short lengths may count', () => {
  it('passes the 1793054 cut (99.4 of 138 min, 0.72)', () => {
    expect(shortCandidate(RUNTIME, 5965.76)).toBe(true);
  });

  it('never counts the NetMirror 600 s rate-limit clip, a trailer or a sample', () => {
    expect(shortCandidate(RUNTIME, 600)).toBe(false);
    expect(shortCandidate(RUNTIME, 150)).toBe(false);
    // A short TMDB runtime would let 0.6 x runtime fall to 10 min: the
    // absolute floor still stops the shared clip.
    expect(shortCandidate(20, 600)).toBe(false);
    expect(shortCandidate(50, 35 * 60)).toBe(false);
  });

  it('keeps a relative floor of 0.6 and an absolute floor of 40 min', () => {
    expect(AGREE_MIN_RATIO).toBe(0.6);
    expect(AGREE_FLOOR_MIN).toBe(40);
    expect(shortCandidate(138, 0.59 * 138 * 60)).toBe(false);
    expect(shortCandidate(138, 0.61 * 138 * 60)).toBe(true);
  });

  it('is not a candidate when the runtime check passes or cannot run', () => {
    expect(shortCandidate(138, 130 * 60)).toBe(false);
    expect(shortCandidate(null, 99 * 60)).toBe(false);
    expect(shortCandidate(138, NaN)).toBe(false);
  });
});

describe('what makes two sources independent', () => {
  it('reads the origin host of the innermost url, without signatures or subdomains', () => {
    expect(originOf(MM1.mediaUrl)).toBe('hakunaymatata.com');
    expect(originOf(CASTLE.mediaUrl)).toBe('fcxmb.com');
    expect(originOf('https://cdn.example.co.uk/a.m3u8')).toBe('example.co.uk');
  });

  it('gives a url served from our own server no origin, so proxies never merge providers', () => {
    expect(originOf(CASTLE_DEMUX.mediaUrl)).toBe('');
    expect(originOf('http://localhost:8790/castle-demux/x/master.m3u8')).toBe('');
    expect(originOf(null)).toBe('');
  });

  it('agrees on 1793054: MultiMovies and CastleTV, two providers on two hosts', () => {
    const a = findAgreement([MM1, MM2, CASTLE, CASTLE_DEMUX]);
    expect(a).not.toBe(null);
    expect(Math.abs(a.sec - 5965.8)).toBeLessThan(1);
    expect(a.keys.sort()).toEqual([1, 2, 3, 4]);
  });

  it('never counts rows of one provider twice', () => {
    expect(findAgreement([MM1, MM2])).toBe(null);
    expect(findAgreement([CASTLE, CASTLE_DEMUX])).toBe(null);
  });

  it('never counts two providers that serve one host twice (vidrock serves Castle files)', () => {
    const vidrock = { key: 9, provider: 'vidrock', mediaUrl: `/m3u8-proxy?url=${enc('https://img2.fcxmb.com/hls_mps/189a/720/index.m3u8')}`, durationSec: 5966 };
    expect(findAgreement([CASTLE, vidrock])).toBe(null);
  });

  it('joins providers through a shared host, then a shared provider', () => {
    const a = { key: 'a', provider: 'p1', mediaUrl: 'https://x.example.com/1.mp4', durationSec: 6000 };
    const b = { key: 'b', provider: 'p1', mediaUrl: 'https://y.example.org/2.mp4', durationSec: 6000 };
    const c = { key: 'c', provider: 'p2', mediaUrl: 'https://y.example.org/3.mp4', durationSec: 6000 };
    expect(findAgreement([a, b, c])).toBe(null);
  });

  it(`agrees within ${AGREE_TOLERANCE_SEC} s and not beyond`, () => {
    expect(AGREE_TOLERANCE_SEC).toBe(60);
    expect(findAgreement([MM1, { ...CASTLE, durationSec: MM1.durationSec + 55 }])).not.toBe(null);
    expect(findAgreement([MM1, { ...CASTLE, durationSec: MM1.durationSec + 65 }])).toBe(null);
  });
});

// The Player's walk on 1793054: every row is rejected as too short, and when
// none is left the player either accepts the agreed length or re-resolves.
function walk({ rows, runtimeMin = RUNTIME, mediaType = 'movie', fullRow = null }) {
  const agreement = createAgreement({ mediaType });
  const reportOnce = createReportOnce();
  const sent = [];
  const send = (r) => { if (reportOnce.first(r)) sent.push(r); };
  for (const row of rows) {
    const report = { provider: row.provider, mediaUrl: row.mediaUrl, ok: false, reason: 'runtime mismatch (99m vs 138m)' };
    if (!agreement.hold({ ...row, runtimeMin }, report)) send(report);
  }
  if (fullRow) {
    for (const r of agreement.settle()) send(r);
    sent.push({ provider: fullRow.provider, ok: true });
    return { agreement, sent, deal: null };
  }
  const deal = agreement.accept(PICK);
  if (deal) { for (const r of deal.flush) send(r); sent.push({ provider: deal.row.id, ok: true }); }
  else for (const r of agreement.flush()) send(r);
  return { agreement, sent, deal };
}

describe('the agreement over one play', () => {
  it('1793054: accepts 99.4 min, plays, and sends no failure for that length', () => {
    const { deal, sent, agreement } = walk({ rows: [MM1, CASTLE, MM2, CASTLE_DEMUX] });
    expect(deal).not.toBe(null);
    expect(agreement.acceptedSec).toBeGreaterThan(5965);
    expect(sent.filter((r) => !r.ok)).toEqual([]);
    expect(sent.filter((r) => r.ok)).toHaveLength(1);
  });

  it('sends the failure of a short row that does not agree', () => {
    const other = { key: 7, provider: 'vidrock', mediaUrl: 'https://other.example/a.m3u8', durationSec: 90 * 60 };
    const { sent } = walk({ rows: [MM1, CASTLE, other] });
    expect(sent.filter((r) => !r.ok).map((r) => r.provider)).toEqual(['vidrock']);
  });

  it('a full-length file wins: held reports go out as failures and nothing is accepted', () => {
    const { sent, agreement } = walk({ rows: [MM1, CASTLE], fullRow: { provider: 'insertunit' } });
    expect(sent.filter((r) => !r.ok)).toHaveLength(2);
    expect(agreement.acceptedSec).toBe(null);
    // After a full-length play no later short row is held.
    expect(agreement.hold({ ...MM2, runtimeMin: RUNTIME }, { provider: 'multimovies', ok: false })).toBe(false);
    expect(agreement.accept(PICK)).toBe(null);
  });

  it('one source alone is never trusted: the held reports go out at the end card', () => {
    const { deal, sent } = walk({ rows: [MM1, MM2] });
    expect(deal).toBe(null);
    expect(sent.filter((r) => !r.ok)).toHaveLength(2);
  });

  it('several sources returning the NetMirror clip are never held or accepted', () => {
    const clip = (k, p, h) => ({ key: k, provider: p, mediaUrl: `https://${h}/clip.m3u8`, durationSec: 600 });
    const { deal, sent } = walk({ rows: [clip(1, 'netmirror', 'a.example'), clip(2, 'newtv', 'b.example'), clip(3, 'x', 'c.example')] });
    expect(deal).toBe(null);
    expect(sent.filter((r) => !r.ok)).toHaveLength(3);
  });

  it('films only: an episode is never held', () => {
    const { deal, sent } = walk({ rows: [MM1, CASTLE], mediaType: 'tv', runtimeMin: 138 });
    expect(deal).toBe(null);
    expect(sent.filter((r) => !r.ok)).toHaveLength(2);
  });

  it('a row of the agreed length that then fails for real is not revived again', () => {
    const { agreement, deal } = walk({ rows: [MM1, CASTLE] });
    expect(deal.keys.sort()).toEqual([1, 3]);
    agreement.drop(1);
    expect(agreement.accept(PICK).keys).toEqual([3]);
    agreement.drop(3);
    expect(agreement.accept(PICK)).toBe(null);
  });

  it('drop before acceptance changes nothing (the mismatch walk drops every row it rejects)', () => {
    const a = createAgreement({ mediaType: 'movie' });
    a.hold({ ...MM1, runtimeMin: RUNTIME }, { provider: 'multimovies' });
    a.drop(1);
    a.hold({ ...CASTLE, runtimeMin: RUNTIME }, { provider: 'CastleTV' });
    expect(a.accept(PICK).keys.sort()).toEqual([1, 3]);
  });

  it('stays capped: the 1793054 loop still ends without an agreement', () => {
    // Same two-file loop as failoverBudget.test.js, both rows from one provider.
    const budget = createFailoverBudget();
    const agreement = createAgreement({ mediaType: 'movie' });
    let resolves = 1; let ended = false;
    for (let round = 0; round < 50 && !ended; round += 1) {
      agreement.hold({ ...MM1, runtimeMin: RUNTIME }, { provider: 'multimovies' });
      agreement.hold({ ...MM2, runtimeMin: RUNTIME }, { provider: 'multimovies' });
      if (agreement.accept(PICK)) break;
      if (budget.take()) resolves += 1; else ended = true;
    }
    expect(ended).toBe(true);
    expect(resolves).toBe(2);
  });
});

describe('Player wiring', () => {
  it('holds a too-short row through the agreement and checks the accepted length', () => {
    expect(player).toMatch(/createAgreement\(\{ mediaType: title\.mediaType \}\)/);
    const reject = player.match(/const rejectRuntimeMismatch = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(reject).toMatch(/agreementRef\.current\.acceptedSec/);
    expect(reject).toMatch(/reportFailure\(\{[^}]*ok: false, reason \}, \{/);
    const confirm = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(confirm).toMatch(/agreedSec: agreementRef\.current\.acceptedSec/);
  });

  it('ends on the card only after the agreement is offered, and sends the held reports there', () => {
    const reload = player.match(/const autoReload = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(reload.indexOf('playAgreed(')).toBeLessThan(reload.indexOf('resolve.stop('));
    expect(reload).toMatch(/agreementRef\.current\.flush\(\)/);
  });

  it('plays the agreed rows by the existing failover ranking', () => {
    const fn = player.match(/const playAgreed = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/deadSources\.current\.delete\(/);
    expect(fn).toMatch(/accept\(agreedPick\)/);
    const pick = player.match(/const agreedPick = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(pick).toMatch(/failoverStep\(\{/);
    expect(pick).toMatch(/wantedLanguage\(\{/);
  });

  it('sends held reports when a full-length row plays and when the play is left', () => {
    const confirm = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(confirm).toMatch(/agreementRef\.current\.settle\(\)/);
    expect(player).toMatch(/addEventListener\('pagehide'/);
  });

  it('a row of the agreed length that fails for real is dropped', () => {
    const rec = player.match(/const recoverBySwitching = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(rec).toMatch(/agreementRef\.current\.drop\(/);
  });
});

describe('Player wiring: the agreed row may be the one playing', () => {
  it('reloads it, because switchSource skips the row playing', () => {
    const fn = player.match(/const playAgreed = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/if \(same\) resolve\.switchSource\(alt\);/);
  });
});

// Live play 2026-12-24 05:48 UTC: the walk ended on an English row, and the
// agreed pick took the language playing (English) instead of Telugu. The
// agreed rows are ranked as at the start: the viewer's pick, else Telugu.
describe('Player wiring: the agreed pick is Telugu-first', () => {
  it('ranks by the wanted language from the viewer pick or Telugu, not the row that failed last', () => {
    const fn = player.match(/const agreedPick = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/wantedLanguage\(\{ picked: failoverCtxRef\.current\.picked \}\)/);
    expect(fn).toMatch(/ctx: \{ lang \}/);
    expect(fn).not.toMatch(/from: resolve\.sources/);
  });

  it('failoverStep then picks the Telugu row of the agreed length over the English one', async () => {
    const { failoverStep, wantedLanguage } = await import('../lib/player/fullWait');
    const sources = [
      { id: 0, provider: 'multimovies', masterUrl: '/a', languages: ['English'] },
      { id: 1, provider: 'CastleTV', masterUrl: '/b', languages: ['Tamil', 'Telugu'] },
    ];
    const lang = wantedLanguage({ picked: undefined });
    expect(failoverStep({ sources, dead: new Set(), ctx: { lang }, lang, morePending: false }).alt.id).toBe(1);
  });
});

// Review 2026-12-24, gap 2: a row with no known origin is not independent.
describe('a row with no known origin never counts as a source', () => {
  // What the server hands out: publicBase(req) + '/castle-demux/<id>/master.m3u8'
  // (lib/media/republish.js), PUBLIC_BASE_URL on the VM, else the request host.
  const API = 'https://api.chitram.example';
  const vidrock = { key: 9, provider: 'vidrock', mediaUrl: `/m3u8-proxy?url=${enc('https://img2.fcxmb.com/x.m3u8')}`, durationSec: 5966 };

  it('rejects CastleTV castle-demux plus vidrock on fcxmb: one origin cut', () => {
    expect(findAgreement([CASTLE_DEMUX, vidrock])).toBe(null);
    expect(findAgreement([{ ...CASTLE_DEMUX, mediaUrl: `${API}/castle-demux/abc/master.m3u8` }, vidrock])).toBe(null);
  });

  it('reads our own routes on the public base as no origin', () => {
    expect(originOf(`${API}/castle-demux/abc/master.m3u8`)).toBe('');
    expect(originOf(`${API}/mm/hls/abc/master.m3u8`)).toBe('');
    expect(originOf(`${API}/hybrid/abc.m3u8`)).toBe('');
    expect(originOf(`${API}/cast/abc.m3u8`)).toBe('');
    // An external relay that happens to use /m/ is still its own origin.
    expect(originOf('https://proxy.vidbolt.xyz/m/8Zbe')).toBe('vidbolt.xyz');
  });

  it('reads a host that serves our ?url= proxy in this play as ours', () => {
    const proxied = { key: 1, provider: 'multimovies', mediaUrl: `${API}/ts-proxy?url=${enc('https://bcdnt.hakunaymatata.com/r/a.mp4')}`, durationSec: 5966 };
    const ownRoute = { key: 2, provider: 'CastleTV', mediaUrl: `${API}/new-route/abc/master.m3u8`, durationSec: 5966 };
    expect(findAgreement([proxied, ownRoute])).toBe(null);
  });

  it('may still play a no-origin row once two known origins agree (1793054)', () => {
    const a = findAgreement([MM1, CASTLE_DEMUX, CASTLE]);
    expect(a.keys.sort()).toEqual([1, 3, 4]);
    expect(findAgreement([MM1, CASTLE_DEMUX])).toBe(null);
  });
});

// Review 2026-12-24, gap 3: nothing is accepted until a row to play is known.
describe('accept chooses the row first', () => {
  it('with no playable row: nothing accepted, the held reports go out as failures', () => {
    const a = createAgreement({ mediaType: 'movie' });
    a.hold({ ...MM1, runtimeMin: RUNTIME }, { provider: 'multimovies', mediaUrl: MM1.mediaUrl });
    a.hold({ ...CASTLE, runtimeMin: RUNTIME }, { provider: 'CastleTV', mediaUrl: CASTLE.mediaUrl });
    expect(a.accept(() => null)).toBe(null);
    expect(a.acceptedSec).toBe(null);
    expect(a.flush()).toHaveLength(2);
  });

  it('with a row: accepted, and that row is returned to play', () => {
    const a = createAgreement({ mediaType: 'movie' });
    a.hold({ ...MM1, runtimeMin: RUNTIME }, { provider: 'multimovies', mediaUrl: MM1.mediaUrl });
    a.hold({ ...CASTLE, runtimeMin: RUNTIME }, { provider: 'CastleTV', mediaUrl: CASTLE.mediaUrl });
    const seen = [];
    const deal = a.accept((keys) => { seen.push(...keys); return { id: 3 }; });
    expect(seen.sort()).toEqual([1, 3]);
    expect(deal.row).toEqual({ id: 3 });
    expect(a.flush()).toEqual([]);
  });
});

// Review 2026-12-24, gap 1: the full list first. Exhausted, with an agreement:
// wait for the ?full=1 rows (FULL_WAIT_MS), then try what landed, and only
// then play the agreed length. Without one: re-resolve once, then the card.
describe('what the player does when every row has failed', () => {
  it('waits while the full list is pending, once', () => {
    expect(exhaustedAction({ canAgree: true, morePending: true, waited: false, budgetLeft: true })).toBe('wait');
    expect(exhaustedAction({ canAgree: true, morePending: true, waited: false, budgetLeft: false })).toBe('wait');
    expect(exhaustedAction({ canAgree: true, morePending: true, waited: true, budgetLeft: false })).toBe('agree');
  });

  it('agrees before a re-resolve once the full list is in', () => {
    expect(exhaustedAction({ canAgree: true, morePending: false, waited: false, budgetLeft: true })).toBe('agree');
  });

  it('without an agreement keeps the re-resolve, then the end card', () => {
    expect(exhaustedAction({ canAgree: false, morePending: true, waited: false, budgetLeft: true })).toBe('reload');
    expect(exhaustedAction({ canAgree: false, morePending: false, waited: false, budgetLeft: false })).toBe('end');
  });

  it('the wait settles on a landed row, on the full list, or at the cap', () => {
    const dead = new Set(['a']);
    const old = { id: 'a', provider: 'p', masterUrl: '/a' };
    const fresh = { id: 'b', provider: 'q', masterUrl: '/b', languages: ['Telugu'] };
    expect(fullListStep({ sources: [old], dead, lang: 'Telugu', morePending: true, waitedMs: 0 })).toEqual({ wait: true, alt: null });
    expect(fullListStep({ sources: [old, fresh], dead, lang: 'Telugu', morePending: true, waitedMs: 0 })).toEqual({ wait: false, alt: fresh });
    expect(fullListStep({ sources: [old], dead, lang: 'Telugu', morePending: false, waitedMs: 0 })).toEqual({ wait: false, alt: null });
    expect(fullListStep({ sources: [old], dead, lang: 'Telugu', morePending: true, waitedMs: FULL_WAIT_MS })).toEqual({ wait: false, alt: null });
  });

  it('always ends: a list that never lands still reaches the agreed length after one wait', () => {
    let waited = false; const steps = [];
    for (let i = 0; i < 10; i += 1) {
      const act = exhaustedAction({ canAgree: true, morePending: true, waited, budgetLeft: false });
      steps.push(act);
      if (act !== 'wait') break;
      const s = fullListStep({ sources: [], dead: new Set(), lang: 'Telugu', morePending: true, waitedMs: FULL_WAIT_MS });
      expect(s.wait).toBe(false);
      waited = true;
    }
    expect(steps).toEqual(['wait', 'agree']);
  });
});

describe('Player wiring: the exhausted decision', () => {
  it('autoReload follows exhaustedAction and waits through beginFullWait', () => {
    const reload = player.match(/const autoReload = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(reload).toMatch(/exhaustedAction\(\{/);
    expect(reload).toMatch(/beginFullWait\(/);
    expect(player).toMatch(/untilFull/);
    expect(player).toMatch(/fullListStep\(\{/);
  });
});

// Headless play 3, 2026-12-24 06:18 UTC (cold answer): rows that arrive by a
// validate-ok event carry no id until the resolve's done merge numbers them,
// so a row rejected then was keyed by provider name, and the agreed keys
// matched no row of the numbered list: no pick, a re-resolve, then the end
// card. Rows are keyed by provider and file (failureKey), as reports are.
describe('agreed rows are found by provider and file, not by list id', () => {
  it('finds a row whose id changed or was missing when it was rejected', () => {
    const keys = [failureKey({ provider: 'CastleTV', mediaUrl: CASTLE.mediaUrl.replace('t=1', 't=2') }),
      failureKey({ provider: 'multimovies', mediaUrl: MM1.mediaUrl })];
    const sources = [
      { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: CASTLE.mediaUrl },
      { id: 'multimovies-3', provider: 'multimovies', masterUrl: MM1.mediaUrl.replace('sig%3D1', 'sig%3D9') },
      { id: 'multimovies-4', provider: 'multimovies', masterUrl: MM2.mediaUrl },
    ];
    expect(agreedRows(sources, keys).map((s) => s.id)).toEqual(['CastleTV-0', 'multimovies-3']);
  });

  it('keeps two id-less rows of one provider apart', () => {
    const a = createAgreement({ mediaType: 'movie' });
    const k = (r) => failureKey({ provider: r.provider, mediaUrl: r.mediaUrl });
    for (const r of [MM1, MM2, CASTLE]) a.hold({ ...r, key: k(r), runtimeMin: RUNTIME }, { provider: r.provider, mediaUrl: r.mediaUrl });
    expect(a.offer().keys).toHaveLength(3);
  });

  it('Player keys the agreement by failureKey', () => {
    const reject = player.match(/const rejectRuntimeMismatch = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(reject).toMatch(/key: failureKey\(reportCtx\.current\)/);
    const pick = player.match(/const agreedPick = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(pick).toMatch(/agreedRows\(resolve\.sources, keys\)/);
    const rec = player.match(/const recoverBySwitching = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(rec).toMatch(/agreementRef\.current\.drop\(failureKey\(reportCtx\.current\)\)/);
  });
});

// Cold play 2026-12-24 06:18 UTC: the castle-demux failure was the FIRST of
// nine reports in one end-card batch at 105.4 s, after the "no stream works"
// log line. It was held, not sent at once: a row rejected again keeps its
// first place in the held list, and its newest report (startupMs 22) is sent.
describe('a row rejected twice in one play', () => {
  it('stays held once, in its first place, with its newest report', () => {
    const a = createAgreement({ mediaType: 'movie' });
    const k = (r) => failureKey({ provider: r.provider, mediaUrl: r.mediaUrl });
    a.hold({ ...CASTLE_DEMUX, key: k(CASTLE_DEMUX), runtimeMin: RUNTIME }, { provider: 'CastleTV', mediaUrl: CASTLE_DEMUX.mediaUrl, startupMs: 1500 });
    a.hold({ ...MM1, key: k(MM1), runtimeMin: RUNTIME }, { provider: 'multimovies', mediaUrl: MM1.mediaUrl, startupMs: 2600 });
    expect(a.hold({ ...CASTLE_DEMUX, key: k(CASTLE_DEMUX), runtimeMin: RUNTIME },
      { provider: 'CastleTV', mediaUrl: CASTLE_DEMUX.mediaUrl, startupMs: 22 })).toBe(true);
    expect(a.flush().map((r) => [r.provider, r.startupMs])).toEqual([['CastleTV', 22], ['multimovies', 2600]]);
  });
});
