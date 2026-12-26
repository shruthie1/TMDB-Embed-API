import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { toSource, rankSources, applyLastProvider, sourcesFromResponse } from '../lib/backend';
import { orderMenuChoices } from '../lib/player/menuOrder';
import { videoChoices } from '../lib/player/trackChoices';
import { nextAlive, deadKey } from '../lib/player/deadSources';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { rowFacts, freezeForTitle, _resetFrozen, isFavouriteRow, liftContext } from '../lib/player/weightedOrder';
import { loadLiveProviders, _resetProviders, orderingWeights, favouriteIds, mergeLive, providerRecord } from '../lib/providers';
import { DEFAULTS } from '../lib/player/lift';

// Favourites (an admin setting: `favourite` on the provider record, owner
// 2026-12-26) and the weighted order on the web (spec items 2 to 8).
let n = 0;
const row = (provider, { q = '1080p', langs = ['Telugu'], direct = false, facts, hls = true, ...more } = {}) => toSource({
  provider, url: `https://vm.example/m3u8-proxy?url=${provider}-${n++}`, quality: q, languages: langs,
  container: hls ? 'hls' : 'mp4',
  ...(direct ? { route: { web: 'direct' }, directUrl: `https://cdn.example/${provider}.m3u8` } : {}),
  ...(facts ? { rankFacts: facts } : {}), ...more,
}, n);
const ids = (list) => list.map((s) => s.provider);
// The live /api/resolve-config list marks these ids favourite.
const live = (providers, extra = {}) => loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => ({ providers, ...extra }) }) });
const fav = async (...p) => { await live(p.map((id) => ({ id, favourite: true }))); _resetFrozen(); };

beforeEach(() => { _resetProviders(); _resetFrozen(); });
afterEach(() => { _resetProviders(); _resetFrozen(); vi.restoreAllMocks(); });

describe('favourites come from the provider records', () => {
  it('missing means false: the shipped list marks none', () => {
    expect(favouriteIds().size).toBe(0);
    expect(providerRecord('castletv').favourite).toBe(false);
  });

  it('a favourite in the live list lifts its rows', async () => {
    const list = () => [row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } })];
    expect(ids(rankSources(list()))).toEqual(['castletv', 'vidrock']);
    await fav('vidrock');
    expect([...favouriteIds()]).toEqual(['vidrock']);
    expect(ids(rankSources(list()))).toEqual(['vidrock', 'castletv']);
  });

  it('a bad favourite value is ignored; off or web-off ids do nothing', () => {
    const m = mergeLive([{ id: 'castletv', favourite: 'yes' }, { id: 'mapple', favourite: true }]);
    expect(m.get('castletv').favourite).toBe(false);
    expect(m.get('mapple').favourite).toBe(true);
  });

  it('read once per title: a live change does not reorder the open title, the next title sees it', async () => {
    const list = () => [row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } })];
    freezeForTitle('movie:1');
    expect(ids(rankSources(list()))).toEqual(['castletv', 'vidrock']);
    await live([{ id: 'vidrock', favourite: true }]);
    expect(ids(rankSources(list()))).toEqual(['castletv', 'vidrock']);
    freezeForTitle('movie:1');
    expect(liftContext().favourites.size).toBe(0);
    freezeForTitle('movie:2');
    expect(ids(rankSources(list()))).toEqual(['vidrock', 'castletv']);
  });

  it('a joined a+b row counts when any part is a favourite', () => {
    expect(isFavouriteRow({ provider: 'CastleTV+VidRock' }, new Set(['vidrock']))).toBe(true);
    expect(isFavouriteRow({ provider: 'CastleTV' }, new Set(['vidrock']))).toBe(false);
  });

  it('no favourites text or star in the viewer UI: Settings and the player', () => {
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(jsx?|css)$/.test(f)) files.push(p); } };
    walk(join(process.cwd(), 'app/settings')); walk(join(process.cwd(), 'components/player'));
    files.push(...['components/Player.jsx', 'components/PlayerControls.jsx', 'app/settings.css', 'app/player.css', 'lib/settings.js'].map((f) => join(process.cwd(), f)));
    const hits = files.filter((p) => /favourite|data-favourite|settings-fav/i.test(readFileSync(p, 'utf8')));
    expect(hits).toEqual([]);
  });
});

describe('rank order (rankSources)', () => {
  it('item 7: no favourite, all direct or all proxied, is today\'s order', () => {
    const mk = (direct) => [
      row('castletv', { q: '1080p', direct, facts: { bad: 0, learned: 2, step: 3 } }),
      row('vidrock', { q: '720p', direct, facts: { bad: 0, learned: 1, step: 2 } }),
      row('hubcloud', { q: '2160p', direct, facts: { bad: 5, learned: 0, step: 5 } }),
      row('vidrift', { q: '480p', direct, hls: false, facts: { bad: 0, learned: 0, step: 1 } }),
      row('nexus', { langs: ['Hindi'], direct, facts: { bad: 0, learned: 3, step: 3 } }),
    ];
    const want = ['castletv', 'vidrock', 'hubcloud', 'vidrift', 'nexus'];
    expect(ids(rankSources(mk(true)))).toEqual(want);
    expect(ids(rankSources(mk(false)))).toEqual(want);
  });

  it('a favourite one quality step lower plays first', async () => {
    await fav('vidrock');
    const list = [row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } })];
    expect(ids(rankSources(list))).toEqual(['vidrock', 'castletv']);
  });

  it('a favourite never crosses the Telugu group', async () => {
    await fav('nexus');
    const list = [row('castletv', { q: '480p', facts: { bad: 5, learned: 0, step: 1 } }), row('nexus', { langs: ['Hindi'], direct: true, facts: { bad: 0, learned: 4, step: 5 } })];
    expect(ids(rankSources(list))).toEqual(['castletv', 'nexus']);
  });

  it('a direct row passes a proxied row one quality step better; a fresh failure it does not', () => {
    const list = [row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', direct: true, facts: { bad: 0, learned: 1, step: 2 } })];
    expect(ids(rankSources(list))).toEqual(['vidrock', 'castletv']);
    const failed = [row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { direct: true, facts: { bad: 5, learned: 1, step: 3 } })];
    expect(ids(rankSources(failed))).toEqual(['castletv', 'vidrock']);
  });

  it('bytesRefused is a known-bad fact (bad 5), not a group', async () => {
    await fav('vidrock');
    const refused = row('vidrock', { byteCheck: { ok: false, reason: 'segment http 403' }, facts: { bad: 0, learned: 1, step: 3 } });
    expect(rowFacts(refused).bad).toBe(5);
    expect(ids(rankSources([row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), refused]))).toEqual(['castletv', 'vidrock']);
  });

  it('no rankFacts (old server): step from the row height, bad 0, no learned', async () => {
    expect(rowFacts(row('castletv', { q: '720p' }))).toEqual({ bad: 0, step: 2 });
    await fav('vidrock');
    expect(ids(rankSources([row('castletv', { q: '1080p' }), row('vidrock', { q: '720p' })]))).toEqual(['vidrock', 'castletv']);
    expect(ids(rankSources([row('castletv', { q: '2160p' }), row('vidrock', { q: '720p' })]))).toEqual(['castletv', 'vidrock']);
  });

  it('inside Telugu each better tier passed costs 0.5', async () => {
    await fav('vidrock');
    const f = { bad: 0, learned: 1, step: 3 };
    // Tier 1 (selectable) above tier 2: 0.5, and lift 2 covers it.
    expect(ids(rankSources([row('castletv', { selectableAudio: true, facts: f }), row('vidrock', { facts: f })]))).toEqual(['vidrock', 'castletv']);
    // Tier 0 (hybrid) above tier 2 and one step better: 1 + 1 = 2, not more than 2.
    expect(ids(rankSources([row('castletv', { hybrid: true, facts: f }), row('vidrock', { q: '720p', facts: { ...f, step: 2 } })]))).toEqual(['castletv', 'vidrock']);
  });

  it('a progressive row passing an HLS one pays 0.5', () => {
    const f = { bad: 0, learned: 1, step: 3 };
    const list = (lowerStep) => [row('castletv', { facts: f }), row('vidrock', { hls: false, direct: true, facts: { ...f, step: lowerStep } })];
    expect(ids(rankSources(list(3)))).toEqual(['vidrock', 'castletv']); // 1.5 > 0.5
    expect(ids(rankSources(list(2)))).toEqual(['castletv', 'vidrock']); // 1.5 = 1 + 0.5
  });

  it('weights come from the live resolve-config, else the shipped defaults', async () => {
    expect(orderingWeights()).toEqual(DEFAULTS);
    const list = () => [row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } })];
    await live([{ id: 'vidrock', favourite: true }], { ordering: { favourite: 0.5, direct: 1.5 } });
    expect(orderingWeights().favourite).toBe(0.5);
    expect(ids(rankSources(list()))).toEqual(['castletv', 'vidrock']);
  });

  it('sourcesFromResponse carries rankFacts from the server row', () => {
    const [s] = sourcesFromResponse({ streams: [{ provider: 'castletv', url: 'https://x/a.m3u8', container: 'hls', rankFacts: { bad: 0, learned: 1.2, step: 3 } }] });
    expect(s.rankFacts).toEqual({ bad: 0, learned: 1.2, step: 3 });
  });
});

describe('unchanged around it (item 8)', () => {
  it('the server last played for this title still opens first inside the Telugu group', async () => {
    await fav('vidrock');
    const ranked = rankSources([row('castletv', { facts: { bad: 0, learned: 1, step: 3 } }), row('hubcloud', { facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { facts: { bad: 0, learned: 1, step: 3 } })]);
    expect(ids(ranked)).toEqual(['vidrock', 'castletv', 'hubcloud']);
    expect(ids(applyLastProvider(ranked, 'hubcloud'))).toEqual(['hubcloud', 'vidrock', 'castletv']);
  });

  it('failover walks the ranked list: a failed favourite falls through to the next row', async () => {
    await fav('vidrock');
    const ranked = rankSources([row('castletv', { q: '1080p', facts: { bad: 0, learned: 1, step: 3 } }), row('hubcloud', { q: '1080p', facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } })]);
    expect(ids(ranked)).toEqual(['vidrock', 'castletv', 'hubcloud']);
    // The favourite fails: the player marks it dead by deadKey.
    const next = nextAlive(ranked, new Set([deadKey(ranked[0])]), { lang: 'Telugu', height: 720 });
    expect(next.provider).toBe('castletv');
  });

  it('with lift in play the ranked order beats the nearest height; with none, nearest height still wins', async () => {
    await fav('vidrock');
    const ranked = rankSources([row('castletv', { q: '1080p', facts: { bad: 0, learned: 1, step: 3 } }), row('hubcloud', { q: '1080p', facts: { bad: 0, learned: 1, step: 3 } }), row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } })]);
    expect(ids(ranked)).toEqual(['vidrock', 'castletv', 'hubcloud']);
    // Playing castletv at 1080 fails: vidrock (favourite, 720p) is next, not hubcloud at the nearest height.
    expect(nextAlive(ranked, new Set([deadKey(ranked[1])]), { lang: 'Telugu', height: 1080 }).provider).toBe('vidrock');
    _resetProviders(); _resetFrozen();
    const plain = rankSources([row('castletv', { q: '1080p' }), row('hubcloud', { q: '720p' }), row('vidrock', { q: '1080p' })]);
    expect(nextAlive(plain, new Set([deadKey(plain[0])]), { lang: 'Telugu', height: 1080 }).provider).toBe('vidrock');
  });
});

describe('server menu order (orderMenuChoices)', () => {
  it('agrees with playback: a favourite one step lower is listed first, inside Telugu only', async () => {
    await fav('vidrock', 'nexus');
    const sources = [
      row('castletv', { q: '1080p', facts: { bad: 0, learned: 1, step: 3 } }),
      row('vidrock', { q: '720p', facts: { bad: 0, learned: 1, step: 2 } }),
      row('nexus', { q: '1080p', langs: ['Hindi'], facts: { bad: 0, learned: 1, step: 3 } }),
    ];
    expect(orderMenuChoices(videoChoices(sources)).map((c) => c.source.provider)).toEqual(['vidrock', 'castletv', 'nexus']);
    expect(ids(rankSources(sources))).toEqual(['vidrock', 'castletv', 'nexus']);
  });

  it('no favourite and no direct row: the menu order is today\'s', () => {
    const sources = [row('castletv', { q: '720p' }), row('vidrock', { q: '1080p' }), row('nexus', { q: '2160p', langs: ['Hindi'] })];
    expect(orderMenuChoices(videoChoices(sources)).map((c) => c.source.provider)).toEqual(['vidrock', 'castletv', 'nexus']);
  });
});

// Review 2026-12-26: the server lifts its own rows by admin order; a row made
// in this browser (OneTouch) never passed through it. The browser adds the same
// admin lift: favourite + direct + admin (test/fixtures/order-cases.json).
// APK twin: WeightedOrderTest "adminOrderLiftsADeviceRow".
describe('admin order reaches rows found in the browser', () => {
  const deviceRow = (provider, q = '1080p', langs = ['Telugu']) => row(provider, { q, langs, direct: true });

  it('the top admin order goes first at equal quality; two steps lower it stays below; never above Telugu', async () => {
    await live([{ id: 'onetouchtv', order: 1 }]);
    _resetFrozen();
    expect(liftContext().admin.get('onetouchtv')).toBe(1);
    expect(ids(rankSources([row('castletv', { direct: true }), deviceRow('onetouchtv')]))).toEqual(['onetouchtv', 'castletv']);
    expect(ids(rankSources([row('castletv', { direct: true }), deviceRow('onetouchtv', '480p')]))).toEqual(['castletv', 'onetouchtv']);
    expect(ids(rankSources([row('castletv', { q: '720p', direct: true }), deviceRow('onetouchtv', '1080p', ['Hindi'])]))[0]).toBe('castletv');
  });

  it('same share as the server: first full, last least, no order none', async () => {
    const lift = await import('../../lib/ordering/lift.js');
    const list = [{ id: 'castletv', order: 2 }, { id: 'onetouchtv', order: 1 }, { id: 'vidrift', order: 3 }];
    await live(list);
    _resetFrozen();
    const server = lift.default.adminLifts(list, DEFAULTS);
    for (const id of ['castletv', 'onetouchtv', 'vidrift', 'mapple']) {
      expect(liftContext().admin.get(id) || 0).toBeCloseTo(server.get(id) || 0, 9);
    }
  });

  it('read once per title', async () => {
    await live([{ id: 'onetouchtv', order: 1 }]);
    _resetFrozen();
    freezeForTitle('movie:7');
    _resetProviders();
    await live([{ id: 'castletv', order: 1 }]);
    freezeForTitle('movie:7');
    expect(ids(rankSources([row('castletv', { direct: true }), deviceRow('onetouchtv')]))).toEqual(['onetouchtv', 'castletv']);
  });
});
