import { describe, it, expect, beforeAll } from 'vitest';
import { toSource, rankSources, sourceHeight, sourcesFromResponse } from '../lib/backend';
import { loadLiveProviders } from '../lib/providers';

// Real shapes from GET /api/streams/movie/1441228 (Irumudi), captured
// 2026-09-21 against the Express API in this repo.
const DEMUX = {
  url: 'http://localhost:8790/castle-demux/cd5b389232ff09e6ee7ea8e6/master.m3u8',
  provider: 'CastleTV', quality: '720p', container: 'hls', levels: [],
  languages: ['Hindi', 'Kannada', 'Malayalam', 'Tamil', 'Telugu'],
  audio: [{ language: 'Hindi' }, { language: 'Telugu' }], selectableAudio: true,
};
const PROXIED = {
  url: 'http://localhost:8790/m3u8-proxy?url=https%3A%2F%2Fimg1.noesw.com%2Fhls_mps%2Fx%2F720%2Findex.m3u8',
  provider: 'CastleTV', quality: '720p', container: 'hls',
  languages: ['Telugu'], audio: [], selectableAudio: false,
};

describe('toSource', () => {
  it('routes proxied HLS through hls.js, not <video src>', () => {
    // Regression: the url test saw ".m3u8" only inside the encoded `url=`
    // parameter and marked 4 of 5 real masters progressive, which would have
    // dropped the quality ladder and the audio menu - the whole point of this UI.
    expect(toSource(PROXIED).progressive).toBe(false);
    expect(toSource(DEMUX).progressive).toBe(false);
  });

  it('marks a genuinely progressive file progressive', () => {
    expect(toSource({ url: 'http://x/ts-proxy?url=a.mp4', container: 'mp4' }).progressive).toBe(true);
  });

  it('carries the fields the player menus are built from', () => {
    const s = toSource(DEMUX);
    expect(s.masterUrl).toBe(DEMUX.url);
    expect(s.selectableAudio).toBe(true);
    expect(s.audio).toHaveLength(2);
    expect(s.languages).toContain('Telugu');
    // The backend proxies upstream Referer itself, so none is sent.
    expect(s.referer).toBeNull();
  });

  it('rejects a stream with no url', () => {
    expect(toSource(null)).toBeNull();
    expect(toSource({ provider: 'X' })).toBeNull();
  });
});

describe('NetMirror supplemental catalog identity', () => {
  const netflix = { provider: 'NetMirror', url: 'https://proxy.test/m3u8-proxy?url=nf.m3u8', container: 'hls', quality: 'Auto', languages: ['Telugu'] };
  const prime = { ...netflix, url: 'https://proxy.test/m3u8-proxy?url=pv.m3u8', languages: ['Hindi', 'Telugu'], audio: [{ language: 'Hindi' }, { language: 'Telugu' }], selectableAudio: true };
  it('keeps the same source ID in the aggregate and supplemental responses', () => {
    expect(toSource(netflix, 9).id).toBe(toSource(netflix, 0).id);
    expect(toSource(prime, 10).id).toBe(toSource(prime, 0).id);
  });
  it('keeps distinct catalog/language rows distinct even at the same array index', () => {
    expect(toSource(netflix, 0).id).not.toBe(toSource(prime, 0).id);
    expect(toSource(prime).languages).toEqual(['Hindi', 'Telugu']);
    expect(toSource(prime).selectableAudio).toBe(true);
    expect(toSource(prime).progressive).toBe(false);
  });
});

// Shapes from GET /api/streams/movie/811941 (Devara) and 770906 (Salaar),
// captured 2026-09-22.
const HYBRID = {
  url: 'http://localhost:8790/hybrid/4aa862c9dda5d33363098276/master.m3u8',
  provider: 'showsst+CastleTV', quality: '1080p', container: 'hls',
  levels: [{ height: 804 }, { height: 536 }, { height: 268 }],
  languages: ['Kannada', 'Malayalam', 'Tamil', 'Telugu'],
  audio: [{ language: 'Telugu' }], selectableAudio: true, hybrid: true,
};
const HD_NO_TELUGU = {
  url: 'http://localhost:8790/m3u8-proxy?url=https%3A%2F%2Fapi.x%2Fa.m3u8',
  provider: 'showsst', quality: '1080p', container: 'hls',
  levels: [{ height: 1080 }], languages: [], audio: [], selectableAudio: false,
};
const SD_TELUGU = {
  url: 'http://localhost:8790/m3u8-proxy?url=https%3A%2F%2Fimg1.x%2F720%2Fi.m3u8',
  provider: 'CastleTV', quality: '720p', container: 'hls',
  levels: [{ height: 720 }], languages: ['Telugu'], audio: [], selectableAudio: false,
};

describe('rankSources', () => {
  it('prefers a stream with a real audio menu over a single-track one', () => {
    // Both "have" Telugu; only one lets the viewer switch to it.
    const ranked = rankSources([toSource(PROXIED, 1), toSource(DEMUX, 0)]);
    expect(ranked[0].selectableAudio).toBe(true);
  });

  // The whole point of the hybrid: best video AND the preferred language, in
  // sync. It must outrank a plain stream that has only one of the two.
  it('a hybrid outranks everything else', () => {
    const ranked = rankSources([
      toSource(HD_NO_TELUGU, 0), toSource(DEMUX, 1), toSource(HYBRID, 2),
    ]);
    expect(ranked[0].hybrid).toBe(true);
  });

  // Measured 2026-09-22: 4 of 16 Telugu titles (Salaar, RRR, Saaho, Maharshi)
  // carry Telugu ONLY below HD. The standing requirement is the LANGUAGE, so
  // resolution is what gets spent - never the other way round.
  it('720p in the preferred language beats 1080p without it', () => {
    const ranked = rankSources([toSource(HD_NO_TELUGU, 0), toSource(SD_TELUGU, 1)]);
    expect(ranked[0].languages).toContain('Telugu');
    expect(ranked[0].quality).toBe('720p');
  });

  // 5 of the 16 have no Telugu at all. Playing something beats refusing.
  it('falls back to the best available when no source has the language', () => {
    const ranked = rankSources([toSource(HD_NO_TELUGU, 0)]);
    expect(ranked[0].quality).toBe('1080p');
  });

  // Resolution breaks ties INSIDE a tier, never across one.
  it('within a tier the server order is preserved (quality comes from the server score)', () => {
    const lo = { ...HD_NO_TELUGU, quality: '480p', levels: [{ height: 480 }] };
    const ranked = rankSources([toSource(lo, 0), toSource(HD_NO_TELUGU, 1)]);
    expect(ranked.map((s) => s.quality)).toEqual(['480p', '1080p']);
    const flipped = rankSources([toSource(HD_NO_TELUGU, 0), toSource(lo, 1)]);
    expect(flipped.map((s) => s.quality)).toEqual(['1080p', '480p']);
  });

  it('ranking does not mutate the array it was given', () => {
    const input = [toSource(HD_NO_TELUGU, 0), toSource(HYBRID, 1)];
    const before = input.map((s) => s.id);
    rankSources(input);
    expect(input.map((s) => s.id)).toEqual(before);
  });
});

describe('sourceHeight', () => {
  it('reads the measured ladder in preference to the quality label', () => {
    expect(sourceHeight({ levels: [{ height: 804 }, { height: 536 }], quality: '1080p' })).toBe(804);
  });
  it('falls back to the quality label when no ladder is known', () => {
    expect(sourceHeight({ levels: [], quality: '720p' })).toBe(720);
  });
  it('is 0 when nothing is known, so it sorts last rather than first', () => {
    expect(sourceHeight({ levels: [], quality: 'Auto' })).toBe(0);
    expect(sourceHeight({})).toBe(0);
  });
});



describe('NetMirror catalog metadata and partial coverage', () => {
  const row = { provider: 'NetMirror', url: 'https://x/nf.m3u8', container: 'hls', languages: ['Hindi'], audio: [{ language: 'Hindi' }], catalogLanguages: ['Hindi', 'Telugu', 'Tamil'], selectableAudio: true };
  it('drops NetMirror rows while the shipped record keeps it in the app only (2026-12-26)', () => {
    expect(sourcesFromResponse({ streams: [row] })).toEqual([]);
  });
  // Row shaping still holds if the live record turns NetMirror back on for the web.
  describe('with the live record on for the web', () => {
    beforeAll(() => loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => ({ providers: [{ id: 'netmirror', surfaces: { web: true, apk: true } }] }) }) }));
  it('keeps catalog display languages separate from actual playable tracks', () => {
    const [source] = sourcesFromResponse({ streams: [row] });
    expect(source.catalogLanguages).toEqual(['Hindi', 'Telugu', 'Tamil']);
    expect(source.languages).toEqual(['Hindi']);
    expect(source.audio).toEqual([{ language: 'Hindi' }]);
  });
  it('retains playable partial rows and clears the pending flag when coverage completes', () => {
    const [partial] = sourcesFromResponse({ streams: [row], providerError: 'netmirror-budget' });
    const [complete] = sourcesFromResponse({ streams: [row] });
    expect(partial.incomplete).toBe(true);
    expect(complete.incomplete).toBe(false);
    expect(partial.id).toBe(complete.id);
    const [aggregate] = sourcesFromResponse({ streams: [row], providerErrors: ['netmirror'] });
    expect(aggregate.incomplete).toBe(true);
  });
  });
});

// Own host (lib/web/ownStreams.js): a full=1 follow-up on a cold instance runs
// the own servers again, and a re-signed url is a NEW row to the player's merge
// (useResolve sameSource: provider + url + quality). The first answer names the
// own servers it settled (`ownSettled`); the follow-up echoes them (`settled=`),
// the own host keeps them out of the full answer (`ownSettledKept`), and the
// client keeps the first answer's rows for them.
describe('full=1 follow-up after an own-host answer', () => {
  const SL1 = { url: 'https://media.silverlinehub.org/m/1/master.m3u8?sig=1', provider: 'silverline', quality: '720p', container: 'hls', languages: ['Telugu'] };
  const SL2 = { ...SL1, url: 'https://media.silverlinehub.org/m/1/master.m3u8?sig=2' };
  const SS = { url: 'https://web.example/m3u8-proxy?url=https%3A%2F%2Fa%2Fs.mp4', provider: 'showsst', quality: '1080p', container: 'hls', languages: ['Hindi'] };
  const body = (streams, extra = {}) => ({ success: true, count: streams.length, providerTimings: {}, streams, ...extra });
  const res = (json) => ({ ok: true, status: 200, json: async () => json });

  it('keeps the settled own rows: no re-signed copy reaches the list or the kept answer', async () => {
    const { vi } = await import('vitest');
    const { resolveLive } = await import('../lib/backend');
    const { getSlot, titleKey, _resetStreamCache } = await import('../lib/streamCache');
    const m = new Map();
    vi.stubGlobal('localStorage', { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() });
    _resetStreamCache();
    const urls = [];
    vi.stubGlobal('fetch', vi.fn(async (u) => {
      const s = String(u);
      urls.push(s);
      if (!s.includes('full=1')) return res(body([SL1, SS], { partial: true, ownSettled: ['silverline'] }));
      // A cold own host: with settled= it keeps silverline out; without, it ran it again (re-signed).
      return s.includes('settled=silverline') ? res(body([SS], { ownSettledKept: ['silverline'] })) : res(body([SL2, SS]));
    }));
    try {
      const more = await new Promise((resolve) => {
        resolveLive('movie', 4242, { onDone: () => {}, onFail: (e) => resolve({ err: e }), onMore: (rows) => resolve(rows) });
      });
      const full = urls.find((u) => u.includes('full=1'));
      expect(full).toMatch(/[?&]settled=silverline(&|$)/);
      const slUrls = more.filter((s) => s.provider === 'silverline').map((s) => s.masterUrl);
      expect(slUrls.every((u) => u === SL1.url)).toBe(true);
      const kept = getSlot(titleKey('movie', 4242), 'vm');
      expect(kept.streams.map((s) => s.url).sort()).toEqual([SL1.url, SS.url].sort());
    } finally { vi.unstubAllGlobals(); }
  });

  it('an answer with no ownSettled (the VM) changes nothing: no settled= sent', async () => {
    const { vi } = await import('vitest');
    const { resolveLive } = await import('../lib/backend');
    const { _resetStreamCache } = await import('../lib/streamCache');
    const m = new Map();
    vi.stubGlobal('localStorage', { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() });
    _resetStreamCache();
    const urls = [];
    vi.stubGlobal('fetch', vi.fn(async (u) => { urls.push(String(u)); return res(body(String(u).includes('full=1') ? [SL1, SS] : [SL1], { partial: !String(u).includes('full=1') })); }));
    try {
      const more = await new Promise((resolve) => { resolveLive('movie', 4243, { onDone: () => {}, onMore: (rows) => resolve(rows) }); });
      expect(urls.find((u) => u.includes('full=1'))).not.toMatch(/settled=/);
      expect(more.map((s) => s.provider).sort()).toEqual(['showsst', 'silverline']);
    } finally { vi.unstubAllGlobals(); }
  });
});

// LEAD question (2026-12-29): withSettledRows appends the kept rows at the end
// of the follow-up list. The list is re-ranked before it is shown
// (sourcesFromResponse -> rankSources), so a kept Telugu row is not left last.
describe('kept rows after a settled follow-up (R10)', () => {
  it('a Telugu row at the end of the list ranks above other languages', async () => {
    const { sourcesFromResponse } = await import('../lib/backend.js');
    const d = { success: true, streams: [
      { provider: 'showsst', url: 'https://a.example/1.m3u8', container: 'hls', languages: ['Hindi'] },
      { provider: 'vidout', url: 'https://b.example/2.m3u8', container: 'hls', languages: [] },
      { provider: 'silverline', url: 'https://c.example/3.m3u8', container: 'hls', languages: ['Telugu'] },
    ] };
    expect(sourcesFromResponse(d).map((s) => s.provider)[0]).toBe('silverline');
  });
});

// LEAD question 2 (2026-12-29): inside a tier, favourites and admin order
// (R10) are applied by the client to every list it shows: rankSources
// (lib/backend.js) ends in liftOrder (lib/player/weightedOrder.js). So a kept
// favourite row that withSettledRows appended last still goes where the VM
// order would put it, above a non-favourite row of the same tier and facts.
describe('kept favourite row after a settled follow-up (R10)', () => {
  it('lands above a non-favourite follow-up row of the same tier, as the VM order has it', async () => {
    const { _resetProviders, loadLiveProviders } = await import('../lib/providers');
    const { _resetFrozen } = await import('../lib/player/weightedOrder');
    _resetProviders(); _resetFrozen();
    try {
      await loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => ({ providers: [{ id: 'silverline', favourite: true }] }) }) });
      _resetFrozen();
      const facts = { bad: 0, learned: 1, step: 3 };
      const r = (provider) => ({ provider, url: `https://${provider}.example/1.m3u8`, container: 'hls', quality: '1080p', languages: ['Telugu'], rankFacts: facts });
      // What withSettledRows returns: follow-up rows first, the kept rows appended.
      const merged = { success: true, streams: [r('vidout'), r('silverline')] };
      // What the VM ranks for the same rows: the favourite first.
      expect(sourcesFromResponse(merged).map((s) => s.provider)).toEqual(['silverline', 'vidout']);
      // Control: with no favourite the list order stands.
      _resetProviders(); _resetFrozen();
      expect(sourcesFromResponse(merged).map((s) => s.provider)).toEqual(['vidout', 'silverline']);
    } finally { _resetProviders(); _resetFrozen(); }
  });
});
