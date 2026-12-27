import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';

// The hook talks to the backend through lib/backend (this repo's adapter for
// the Express API); stub that boundary so the test drives real event sequences
// without a network. Upstream this mocked lib/api, which is where Chitram's
// resolver client lived.
const emit = { fn: null };
vi.mock('../../lib/backend', () => ({
  PREFERRED_LANGUAGE: 'Telugu',
  resolveLive: (type, id, opts) => { emit.fn = opts; return () => {}; },
  sinkLengthSuspect: (list) => list,
}));

const { useResolve, bestLabel } =
  await import('../../lib/player/useResolve');
const { thumbCandidates } = await import('../../lib/player/seekPreviewRules');

function harness(props = { mediaType: 'movie', tmdbId: 13 }) {
  const api = {};
  function Probe(p) { Object.assign(api, useResolve(p)); return null; }
  render(<Probe {...props} />);
  return api;
}

beforeEach(() => {
  emit.fn = null;
  localStorage.clear();
});

describe('useResolve — sources', () => {
  it('collects every validated provider as it arrives', () => {
    const api = harness();
    act(() => emit.fn.onEvent({ type: 'validate-ok', provider: 'mapple',
      masterUrl: 'https://m/1.m3u8', variants: [{ resolution: '1920x1080' }], t: 1 }));
    act(() => emit.fn.onEvent({ type: 'validate-ok', provider: 'vidking',
      masterUrl: 'https://v/1.m3u8', variants: [{ resolution: '3840x2160' }], t: 2 }));
    expect(api.sources.map(s => s.provider)).toEqual(['mapple', 'vidking']);
    expect(api.sources[1].best).toBe('2160p');
  });

  it('never lists the same provider twice', () => {
    const api = harness();
    const e = { type: 'validate-ok', provider: 'mapple', masterUrl: 'https://m/1.m3u8', t: 1 };
    act(() => emit.fn.onEvent(e));
    act(() => emit.fn.onEvent({ ...e, t: 2 }));
    expect(api.sources).toHaveLength(1);
  });

  it('replaces a provider URL when a refresh returns a new signed URL', () => {
    const api = harness();
    act(() => emit.fn.onEvent({ type: 'validate-ok', provider: 'vidking',
      masterUrl: 'https://v/expired.m3u8', variants: [{ resolution: '1280x720' }], t: 1 }));
    act(() => emit.fn.onEvent({ type: 'validate-ok', provider: 'vidking',
      masterUrl: 'https://v/fresh.m3u8', variants: [{ resolution: '1920x1080' }], t: 2 }));
    expect(api.sources).toHaveLength(1);
    expect(api.sources[0].masterUrl).toBe('https://v/fresh.m3u8');
    expect(api.sources[0].best).toBe('1080p');
  });

  it('merges the sources carried by `done` without dropping earlier ones', () => {
    const api = harness();
    act(() => emit.fn.onEvent({ type: 'validate-ok', provider: 'mapple',
      masterUrl: 'https://m/1.m3u8', t: 1 }));
    act(() => emit.fn.onDone({ provider: 'mapple', masterUrl: 'https://m/1.m3u8',
      sources: [{ provider: 'mapple' }, { provider: 'vidrock' }] }));
    expect(api.sources.map(s => s.provider)).toEqual(['mapple', 'vidrock']);
  });

  // movie/1440735 really returns NetMirror x3 and CastleTV x2. Keying the
  // merge on the provider NAME collapsed those to one row each, and the
  // survivor was whichever arrived first - so the NetMirror master carrying
  // the Kannada and Telugu audio renditions was unreachable.
  it('keeps several distinct streams from the SAME provider', () => {
    const api = harness();
    act(() => emit.fn.onDone({ provider: 'netmirror', masterUrl: 'https://n/a.m3u8',
      sources: [
        { provider: 'netmirror', masterUrl: 'https://n/a.m3u8', quality: 'Auto' },
        { provider: 'netmirror', masterUrl: 'https://n/b.m3u8', quality: 'Auto' },
        { provider: 'castletv',  masterUrl: 'https://c/a.m3u8', quality: '720p' },
        { provider: 'castletv',  masterUrl: 'https://c/b.m3u8', quality: '480p' },
      ] }));
    expect(api.sources.length).toBe(4);
    expect(api.sources.map(s => s.masterUrl)).toEqual([
      'https://n/a.m3u8', 'https://n/b.m3u8', 'https://c/a.m3u8', 'https://c/b.m3u8',
    ]);
  });

  it('the same stream arriving twice still merges', () => {
    const api = harness();
    act(() => emit.fn.onEvent({ type: 'validate-ok', provider: 'netmirror',
      masterUrl: 'https://n/a.m3u8', t: 1 }));
    act(() => emit.fn.onDone({ provider: 'netmirror', masterUrl: 'https://n/a.m3u8',
      sources: [{ provider: 'netmirror', masterUrl: 'https://n/a.m3u8' }] }));
    expect(api.sources.length).toBe(1);
  });

  it('stops promising more sources once the wave settles', () => {
    const api = harness();
    expect(api.sourcesPending).toBe(true);
    act(() => emit.fn.onEvent({ type: 'resolved', t: 9 }));
    expect(api.sourcesPending).toBe(false);
  });

  it('a cache hit has no wave, so nothing further is promised', () => {
    const api = harness();
    act(() => emit.fn.onDone({ provider: 'mapple', cached: true, masterUrl: 'x' }));
    expect(api.sourcesPending).toBe(false);
  });
});

describe('useResolve — switching', () => {
  it('sends the remembered provider for this exact title and episode', () => {
    localStorage.setItem('chitram:last-provider:v1:tv:1396:2:5', 'vidking');
    const api = harness({ mediaType: 'tv', tmdbId: 1396, season: 2, episode: 5 });
    expect(api).toBeDefined();
    expect(emit.fn.provider).toBe('vidking');
  });

  it('switching replaces the stream without a re-resolve', () => {
    const api = harness();
    act(() => emit.fn.onDone({ provider: 'mapple', masterUrl: 'https://m/1.m3u8' }));
    act(() => api.switchSource({ provider: 'vidking', masterUrl: 'https://v/1.m3u8',
      variants: [{ resolution: '1280x720' }] }));
    expect(api.currentSource).toBe('vidking');
    expect(api.stream.masterUrl).toBe('https://v/1.m3u8');
  });

  it('switching clears a stale error so it cannot sit over a working stream', () => {
    const api = harness();
    act(() => emit.fn.onFail({ reason: 'nope', tried: ['a'] }));
    expect(api.error).not.toBeNull();
    act(() => api.switchSource({ provider: 'vidking', masterUrl: 'https://v/1.m3u8' }));
    expect(api.error).toBeNull();
  });

  // A manual switch used to rebuild the stream from url + variants alone, so
  // `progressive` was dropped and a netmirror .mp4 went down the hls.js path
  // and failed to parse. The picker changed; the picture did not.
  it('carries progressive through a manual switch, so an mp4 is not fed to hls.js', () => {
    const api = harness();
    act(() => api.switchSource({ provider: 'netmirror', masterUrl: 'https://n/a.mp4',
      progressive: true, referer: 'https://net27.cc/' }));
    expect(api.stream.progressive).toBe(true);
    expect(api.stream.referer).toBe('https://net27.cc/');
  });

  it('defaults progressive to false for a playlist source', () => {
    const api = harness();
    act(() => api.switchSource({ provider: 'vidking', masterUrl: 'https://v/1.m3u8' }));
    expect(api.stream.progressive).toBe(false);
  });
});

describe('bestLabel()', () => {
  it('reads the height from a resolution', () => {
    expect(bestLabel([{ resolution: '3840x2160' }])).toBe('2160p');
  });
  it('falls back to the quality string when there are no variants', () => {
    expect(bestLabel([], '1920x1080')).toBe('1080p');
  });
  it('is empty rather than undefined when nothing is known', () => {
    expect(bestLabel(undefined, null)).toBe('');
  });
});

describe('useResolve — mergeSources (late providers, e.g. NetMirror fetched on its own)', () => {
  const nf = { provider: 'NetMirror', masterUrl: 'https://x/nf.m3u8', quality: 'Auto', languages: ['Telugu'] };
  const pv = { provider: 'NetMirror', masterUrl: 'https://x/pv.m3u8', quality: 'Auto', languages: ['Hindi'] };

  it('keeps every row of a provider that ships several (Netflix AND Prime)', () => {
    // Matching on the provider NAME alone made the Prime row overwrite the
    // Netflix one, so a title on two platforms showed one.
    const api = harness();
    act(() => api.mergeSources([nf, pv], 'movie/13/0/0'));
    expect(api.sources.map((s) => s.masterUrl)).toEqual([nf.masterUrl, pv.masterUrl]);
  });

  it('updates a row it already has in place instead of duplicating it', () => {
    const api = harness();
    act(() => api.mergeSources([nf], 'movie/13/0/0'));
    act(() => api.mergeSources([{ ...nf, languages: ['Telugu', 'Hindi'] }], 'movie/13/0/0'));
    expect(api.sources).toHaveLength(1);
    expect(api.sources[0].languages).toEqual(['Telugu', 'Hindi']);
  });
});

describe('useResolve — replaceSource (an expired signed url renewed)', () => {
  it('swaps the url on the same row, keeping its id and place', () => {
    const api = harness();
    const castle = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://x/c.m3u8' };
    const otv = { id: 'OneTouchTV-11', provider: 'OneTouchTV', masterUrl: 'https://x/old.m3u8' };
    act(() => api.mergeSources([castle, otv], 'movie/13/0/0'));
    act(() => api.replaceSource('OneTouchTV-11',
      { id: 'OneTouchTV-0', provider: 'OneTouchTV', masterUrl: 'https://x/new.m3u8' }));
    expect(api.sources.map((s) => [s.id, s.masterUrl])).toEqual([
      ['CastleTV-0', 'https://x/c.m3u8'],
      ['OneTouchTV-11', 'https://x/new.m3u8'],
    ]);
  });
});

describe('useResolve — the rest of a partial answer', () => {
  it('onMore adds the late rows and leaves the playing stream alone', () => {
    const api = harness({ mediaType: 'movie', tmdbId: 77 });
    const castle = { id: 'c', provider: 'CastleTV', masterUrl: 'https://cdn/castle.m3u8', quality: '1080p', variants: [] };
    const mapple = { id: 'm', provider: 'Mapple', masterUrl: 'https://cdn/mapple.m3u8', quality: '2160p', variants: [] };
    act(() => emit.fn.onDone({ ...castle, sources: [castle] }));
    expect(api.sources.map(s => s.provider)).toEqual(['CastleTV']);
    act(() => emit.fn.onMore([castle, mapple]));
    expect(api.sources.map(s => s.provider)).toEqual(['CastleTV', 'Mapple']);
    expect(api.stream.masterUrl).toBe(castle.masterUrl);
    expect(api.sourcesPending).toBe(false);
  });
});

describe('useResolve — row ids stay put while the list grows', () => {
  // toSource mints ids by index in each answer, so the ?full=1 list re-numbers
  // rows the first answer already had. Taking the new id moved the playing row
  // off currentSourceId and let two rows share one id (loading-ux finding 5).
  it('onMore keeps the id of a row it already has and never duplicates an id', () => {
    const api = harness({ mediaType: 'movie', tmdbId: 78 });
    const c0 = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://cdn/c0.m3u8', quality: '1080p', variants: [] };
    const c1 = { id: 'CastleTV-1', provider: 'CastleTV', masterUrl: 'https://cdn/c1.m3u8', quality: '720p', variants: [] };
    act(() => emit.fn.onDone({ ...c0, sources: [c0, c1] }));
    // The full list puts a new CastleTV row first: indexes shift.
    const n = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://cdn/new.m3u8', quality: '1080p', variants: [] };
    act(() => emit.fn.onMore([n, { ...c0, id: 'CastleTV-1' }, { ...c1, id: 'CastleTV-2' }]));
    const byUrl = Object.fromEntries(api.sources.map((s) => [s.masterUrl, s.id]));
    expect(byUrl['https://cdn/c0.m3u8']).toBe('CastleTV-0');
    expect(byUrl['https://cdn/c1.m3u8']).toBe('CastleTV-1');
    const ids = api.sources.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(api.currentSourceId).toBe('CastleTV-0');
  });
});

it('NetMirror continuation appends rows, clears pending coverage, and preserves the playing file', () => {
  const api=harness({mediaType:'tv',tmdbId:80,season:2,episode:1});
  const mp4={id:'nm-mp4',provider:'NetMirror',masterUrl:'https://cdn/english.mp4',quality:'1080p',variants:[],incomplete:true};
  const hls={id:'nm-hls',provider:'NetMirror',masterUrl:'https://cdn/multi.m3u8',quality:'Auto',variants:[],languages:['Telugu']};
  act(()=>emit.fn.onDone({...mp4,sources:[mp4]}));const playing=api.stream;
  act(()=>api.mergeSources([{...mp4,incomplete:false},hls],'tv/80/2/1'));
  expect(api.sources.map(s=>s.masterUrl)).toEqual([mp4.masterUrl,hls.masterUrl]);expect(api.sources[0].incomplete).toBe(false);
  expect(api.stream).toBe(playing);expect(api.currentSourceId).toBe('nm-mp4');
});

describe('useResolve — the full list still pending (784572, 2026-12-21)', () => {
  it('morePending follows the ?full=1 follow-up and resets on a new load', () => {
    const api = harness({ mediaType: 'movie', tmdbId: 79 });
    expect(api.morePending).toBe(false);
    act(() => emit.fn.onMorePending(true));
    expect(api.morePending).toBe(true);
    act(() => emit.fn.onMorePending(false));
    expect(api.morePending).toBe(false);
    act(() => emit.fn.onMorePending(true));
    act(() => api.load(true));
    expect(api.morePending).toBe(false);
  });

  it('a full row without languages never wipes the tags a row already had', () => {
    const api = harness({ mediaType: 'movie', tmdbId: 81 });
    const c = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://cdn/c.m3u8', quality: '1080p', variants: [], languages: ['Telugu'], audioTracks: [{ name: 'Telugu' }] };
    act(() => emit.fn.onDone({ ...c, sources: [c] }));
    act(() => emit.fn.onMore([{ ...c, languages: [], audioTracks: [] }]));
    expect(api.sources[0].languages).toEqual(['Telugu']);
    expect(api.sources[0].audioTracks).toEqual([{ name: 'Telugu' }]);
  });
});

describe('useResolve: rows that join later carry the request their job was started for', () => {
  const castle = { id: 'castletv-0', provider: 'CastleTV', masterUrl: 'https://x/c.m3u8', thumbnails: null };
  const hub = { id: 'hubcloud-0', provider: 'hubcloud', masterUrl: 'https://x/h.m3u8', thumbnails: { vtt: 'https://h/one.vtt' } };
  function tvHarness(episode = 1) {
    const api = {};
    function Probe(p) { Object.assign(api, useResolve(p)); return null; }
    const u = render(<Probe mediaType="tv" tmdbId={80} season={2} episode={episode} />);
    return { api, to: (e) => u.rerender(<Probe mediaType="tv" tmdbId={80} season={2} episode={e} />) };
  }
  it('a HubCloud row arriving late lends its tiles', () => {
    const { api } = tvHarness();
    act(() => api.mergeSources([castle], 'tv/80/2/1'));
    act(() => api.mergeSources([hub], 'tv/80/2/1'));
    const playing = api.sources.find((r) => r.id === 'castletv-0');
    expect(thumbCandidates(playing, api.sources, api.requestKey).map((c) => c.row.id)).toEqual(['hubcloud-0']);
  });
  it('after a refresh borrowing still works', () => {
    const { api } = tvHarness();
    act(() => api.mergeSources([castle], 'tv/80/2/1'));
    act(() => api.replaceSources([castle, hub], 'castletv-0', 'tv/80/2/1'));
    expect(api.sources.every((r) => r.request === 'tv/80/2/1')).toBe(true);
    const playing = api.sources.find((r) => r.id === 'castletv-0');
    expect(thumbCandidates(playing, api.sources, api.requestKey)).toHaveLength(1);
  });
  it('a late row of the previous episode is refused', () => {
    const { api, to } = tvHarness(1);
    act(() => api.mergeSources([castle], 'tv/80/2/1'));
    to(2);
    act(() => api.mergeSources([hub], 'tv/80/2/1'));          // a lookup started for episode 1
    act(() => api.replaceSources([castle, hub], null, 'tv/80/2/1'));   // a refresh started for episode 1
    expect(api.requestKey).toBe('tv/80/2/2');
    expect(api.sources.some((r) => r.id === 'hubcloud-0')).toBe(false);
    expect(thumbCandidates(castle, api.sources, api.requestKey)).toEqual([]);
  });
});

describe('useResolve: Next episode (the player is not remounted)', () => {
  function tvHarness(episode = 1) {
    const api = {};
    function Probe(p) { Object.assign(api, useResolve(p)); return null; }
    const u = render(<Probe mediaType="tv" tmdbId={80} season={2} episode={episode} />);
    return { api, to: (e) => u.rerender(<Probe mediaType="tv" tmdbId={80} season={2} episode={e} />) };
  }
  const ep1 = [
    { provider: 'castletv', masterUrl: 'https://c/e1-720.m3u8', quality: '720p' },
    { provider: 'castletv', masterUrl: 'https://c/e1-480.m3u8', quality: '480p' },
  ];
  it('the last episode\'s rows leave the Servers list at once and the menu shows loading', () => {
    const { api, to } = tvHarness(1);
    act(() => emit.fn.onDone({ ...ep1[0], sources: ep1 }));
    expect(api.sources).toHaveLength(2);
    to(2);
    expect(api.requestKey).toBe('tv/80/2/2');
    expect(api.sources).toEqual([]);
    expect(api.sourcesPending).toBe(true);
  });
  it('a row of the last episode can never be played (menu tap, failover)', () => {
    const { api, to } = tvHarness(1);
    act(() => emit.fn.onDone({ ...ep1[0], sources: ep1 }));
    const old = api.sources[1];
    to(2);
    const before = api.stream;
    let r;
    act(() => { r = api.switchSource(old); });
    expect(r).toBeNull();
    expect(api.stream).toBe(before);
  });
  it('a reload of the same episode keeps every row', () => {
    const { api } = tvHarness(1);
    act(() => emit.fn.onDone({ ...ep1[0], sources: ep1 }));
    act(() => api.load());
    expect(api.sources.map((r) => r.masterUrl)).toEqual(ep1.map((r) => r.masterUrl));
  });
});

// An automatic reload after the only row
// failed played the same dead url again, from 0 s, up to three times.
describe('useResolve — an automatic reload skips a url that failed', () => {
  const dead = { id: 'atlantic-0', provider: 'atlantic', masterUrl: 'https://a/m.m3u8' };
  it('the same url back: nothing plays, onNothing says so', () => {
    const api = harness();
    const onNothing = vi.fn();
    act(() => api.load(true, { skipUrls: [dead.masterUrl], onNothing }));
    act(() => emit.fn.onDone({ ...dead, sources: [dead] }));
    expect(api.stream).toBeNull();
    expect(onNothing).toHaveBeenCalledTimes(1);
  });

  it('the same url through the proxy is the same url', () => {
    const api = harness();
    const onNothing = vi.fn();
    act(() => api.load(true, { skipUrls: [dead.masterUrl], onNothing }));
    const proxied = { ...dead, masterUrl: `/m3u8-proxy?url=${encodeURIComponent(dead.masterUrl)}` };
    act(() => emit.fn.onDone({ ...proxied, sources: [proxied] }));
    expect(onNothing).toHaveBeenCalledTimes(1);
  });

  it('a fresh url plays; so does another row when the head is the failed one', () => {
    const api = harness();
    act(() => api.load(true, { skipUrls: [dead.masterUrl], onNothing: () => {} }));
    const other = { id: 'gdmirror-1', provider: 'gdmirror', masterUrl: 'https://b/m.m3u8' };
    act(() => emit.fn.onDone({ ...dead, sources: [dead, other] }));
    expect(api.stream.masterUrl).toBe(other.masterUrl);
    expect(api.currentSourceId).toBe('gdmirror-1');
    const api2 = harness();
    act(() => api2.load(true, { skipUrls: [dead.masterUrl], onNothing: () => {} }));
    act(() => emit.fn.onDone({ ...dead, masterUrl: 'https://a/m.m3u8?exp=2', sources: [] }));
    expect(api2.stream.masterUrl).toBe('https://a/m.m3u8?exp=2');
  });

  // A partial answer (slower servers still running) that holds only the failed
  // url must wait for the rest: onNothing ended the play and stop() dropped them.
  it('a partial answer with only the failed url waits for the full list', () => {
    const api = harness();
    const onNothing = vi.fn();
    act(() => api.load(true, { skipUrls: [dead.masterUrl], onNothing }));
    act(() => emit.fn.onDone({ ...dead, sources: [dead], partial: true }));
    act(() => emit.fn.onMorePending(true));
    expect(onNothing).not.toHaveBeenCalled();
    const late = { id: 'castle-1', provider: 'castle', masterUrl: 'https://c/m.m3u8' };
    act(() => emit.fn.onMore([late], {}));
    act(() => emit.fn.onMorePending(false));
    expect(onNothing).not.toHaveBeenCalled();
    expect(api.stream.masterUrl).toBe(late.masterUrl);
    expect(api.currentSourceId).toBe('castle-1');
  });

  it('a partial answer with only failed urls and nothing new later: onNothing once', () => {
    const api = harness();
    const onNothing = vi.fn();
    act(() => api.load(true, { skipUrls: [dead.masterUrl], onNothing }));
    act(() => emit.fn.onDone({ ...dead, sources: [dead], partial: true }));
    act(() => emit.fn.onMorePending(true));
    act(() => emit.fn.onMore([dead], {}));
    act(() => emit.fn.onMorePending(false));
    expect(api.stream).toBeNull();
    expect(onNothing).toHaveBeenCalledTimes(1);
  });

  it('a viewer Retry (no skip list) may play it again', () => {
    const api = harness();
    act(() => api.load(true));
    act(() => emit.fn.onDone({ ...dead, sources: [dead] }));
    expect(api.stream.masterUrl).toBe(dead.masterUrl);
  });
});
