import { describe, it, expect, afterEach } from 'vitest';
import {
  PREVIEW_BUCKET_S, PREVIEW_REST_MS, PREVIEW_MIN_AHEAD_S, PREVIEW_CACHE, THUMB_MATCH_S,
  bucketSize, bucketOf, canGrab, grabAllowed, createFrameCache, thumbCandidates, vttMatches,
  pickPicture, boxHeight, sameEpisode, bufferAhead, GRAB_GAP_MS, grabWaitMs, hiddenPlayerAllowed, requestKeyOf, keepRequest, playableFor,
} from '../lib/player/seekPreviewRules';
import { markDirectFailed, _resetDirectFailures } from '../lib/player/directRoute';

afterEach(() => _resetDirectFailures());

describe('shared constants (APK SeekPreviewRules.kt mirrors these)', () => {
  it('values', () => {
    expect({ PREVIEW_BUCKET_S, PREVIEW_REST_MS, PREVIEW_MIN_AHEAD_S, PREVIEW_CACHE, THUMB_MATCH_S })
      .toEqual({ PREVIEW_BUCKET_S: 10, PREVIEW_REST_MS: 120, PREVIEW_MIN_AHEAD_S: 10, PREVIEW_CACHE: 120, THUMB_MATCH_S: 90 });
  });
});

describe('buckets', () => {
  it('10 s, or the segment length when longer', () => {
    expect(bucketSize(3.07)).toBe(10);
    expect(bucketSize(12)).toBe(12);
    expect(bucketSize(NaN)).toBe(10);
  });
  it('bucket start', () => {
    expect([0, 9.99, 10, 1234.5].map((t) => bucketOf(t))).toEqual([0, 0, 10, 1230]);
    expect(bucketOf(25, 12)).toBe(24);
    expect(bucketOf(-3)).toBe(0);
  });
});

describe('canGrab: direct HLS rows only, so the VM carries no preview bytes', () => {
  const direct = { id: 'castletv-0', masterUrl: 'https://vm/m3u8-proxy?url=x', webDirectUrl: 'https://cdn/x.m3u8' };
  it('a web-direct HLS row', () => expect(canGrab(direct)).toBe(true));
  it('a proxy-only row (HubCloud on web)', () => expect(canGrab({ ...direct, webDirectUrl: null })).toBe(false));
  it('a progressive file or a hybrid pair', () => {
    expect(canGrab({ ...direct, progressive: true })).toBe(false);
    expect(canGrab({ ...direct, hybrid: true })).toBe(false);
  });
  it('a row whose direct attempt failed now plays through the proxy: no grab', () => {
    markDirectFailed(direct);
    expect(canGrab(direct)).toBe(false);
  });
});

describe('grabAllowed: main playback always wins', () => {
  it('never before the first frame or while the main video waits', () => {
    expect(grabAllowed({ started: false, aheadS: 60 })).toBe(false);
    expect(grabAllowed({ started: true, waiting: true, aheadS: 60 })).toBe(false);
  });
  it('needs PREVIEW_MIN_AHEAD_S buffered ahead, less near the end', () => {
    expect(grabAllowed({ started: true, aheadS: 9.9 })).toBe(false);
    expect(grabAllowed({ started: true, aheadS: 10 })).toBe(true);
    expect(grabAllowed({ started: true, aheadS: 4, remainingS: 4.2 })).toBe(true);
  });
  it('bufferAhead reads the range holding the playhead', () => {
    const v = { currentTime: 50, buffered: { length: 2, start: (i) => [0, 45][i], end: (i) => [20, 75][i] } };
    expect(bufferAhead(v)).toBe(25);
    expect(bufferAhead({ currentTime: 30, buffered: v.buffered })).toBe(0);
  });
});

describe('frame cache: LRU, every evicted blob revoked once', () => {
  it('evicts the least recently used past the limit', () => {
    const gone = [];
    const c = createFrameCache(3, (u) => gone.push(u));
    c.set(0, 'a'); c.set(10, 'b'); c.set(20, 'c');
    c.get(0);                 // 0 is now the newest
    c.set(30, 'd');
    expect(gone).toEqual(['b']);
    expect(c.has(0)).toBe(true);
    c.clear();
    expect(gone.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(c.size).toBe(0);
  });
  it('replacing a key revokes the old value', () => {
    const gone = [];
    const c = createFrameCache(5, (u) => gone.push(u));
    c.set(0, 'a'); c.set(0, 'b');
    expect(gone).toEqual(['a']);
  });
  it('defaults to PREVIEW_CACHE', () => {
    const c = createFrameCache();
    for (let i = 0; i < PREVIEW_CACHE + 5; i++) c.set(i, `u${i}`);
    expect(c.size).toBe(PREVIEW_CACHE);
  });
});

describe('borrowed thumbnails', () => {
  const R = 'movie/1/0/0';
  const hub = { id: 'hubcloud-0', thumbnails: { vtt: 'https://h/one.vtt' }, request: R };
  const castle = { id: 'castletv-0', thumbnails: null, request: R };
  it('a row without thumbnails borrows a same-title row\'s', () => {
    expect(thumbCandidates(castle, [castle, hub], R)).toEqual([{ row: hub, own: false }]);
  });
  it('a row loaded for another request, or with no label, is refused (rows carry no episode)', () => {
    const other = { ...hub, request: 'tv/1/1/2' };
    const unlabelled = { ...hub, request: undefined };
    expect(thumbCandidates(castle, [other], R)).toEqual([]);
    expect(thumbCandidates(castle, [unlabelled], R)).toEqual([]);
    expect(thumbCandidates(castle, [hub], null)).toEqual([]);
    expect(thumbCandidates(castle, [hub], R)).toHaveLength(1);
    expect(requestKeyOf('tv', 1, 1, 2)).toBe('tv/1/1/2');
    expect(requestKeyOf('movie', 1)).toBe(R);
  });
  it('a row\'s own thumbnails always win', () => {
    const own = { id: 'hubcloud-1', thumbnails: { vtt: 'https://h/two.vtt' } };
    expect(thumbCandidates(own, [hub, own])).toEqual([{ row: own, own: true }]);
  });
  it('a different episode is refused', () => {
    const ep1 = { ...castle, season: 1, episode: 1 };
    const ep2 = { ...hub, season: 1, episode: 2 };
    expect(sameEpisode(ep1, ep2)).toBe(false);
    expect(thumbCandidates(ep1, [ep2], R)).toEqual([]);
    expect(thumbCandidates(ep1, [{ ...ep2, episode: 1 }], R)).toHaveLength(1);
  });
  it('the same VTT is offered once', () => {
    expect(thumbCandidates(castle, [hub, { ...hub, id: 'hubcloud-9' }], R)).toHaveLength(1);
  });
  it('the VTT must end within THUMB_MATCH_S of the film', () => {
    const cues = [{ start: 0, end: 60 }, { start: 60, end: 7200 }];
    expect(vttMatches(cues, 7200)).toBe(true);
    expect(vttMatches(cues, 7290)).toBe(true);
    expect(vttMatches(cues, 7291)).toBe(false);   // another cut
    expect(vttMatches(cues, 3000)).toBe(false);   // another film
    expect(vttMatches(cues, 0)).toBe(false);      // length unknown
    expect(vttMatches([], 7200)).toBe(false);
  });
});

describe('pickPicture: own, frame, borrowed, held frame, sized box, time', () => {
  it('order', () => {
    const all = { ownTile: 'O', frame: 'F', borrowedTile: 'B', lastFrame: 'L', expectPicture: true };
    expect(pickPicture(all).kind).toBe('own');
    expect(pickPicture({ ...all, ownTile: null }).kind).toBe('frame');
    expect(pickPicture({ ...all, ownTile: null, frame: null }).kind).toBe('borrowed');
    expect(pickPicture({ lastFrame: 'L', expectPicture: true }).kind).toBe('stale');
    expect(pickPicture({ expectPicture: true }).kind).toBe('pending');
    expect(pickPicture({}).kind).toBe('time');
  });
  it('box height from the cue, else the video, else 16:9', () => {
    expect(boxHeight(160, { cue: { xywh: { w: 238, h: 132 } } })).toBe(89);
    expect(boxHeight(160, { aspect: 2.4 })).toBe(67);
    expect(boxHeight(240)).toBe(135);
  });
});

describe('grab pacing and the small-TV gate', () => {
  it('GRAB_GAP_MS: at most one grab start per 500 ms while a key is held', () => {
    expect(GRAB_GAP_MS).toBe(500);
    expect(grabWaitMs(true, 1000, null)).toBe(0);
    expect(grabWaitMs(true, 1200, 1000)).toBe(300);
    expect(grabWaitMs(true, 1600, 1000)).toBe(0);
    expect(grabWaitMs(false, 1600, 1000)).toBe(PREVIEW_REST_MS);
    expect(grabWaitMs(false, 1100, 1000)).toBe(400);
  });
  it('the hidden player on TV needs deviceMemory 4 or more; 2 is rounded and unknown counts as small', () => {
    expect(hiddenPlayerAllowed({ tv: true, deviceMemory: 2 })).toBe(false);
    expect(hiddenPlayerAllowed({ tv: true, deviceMemory: undefined })).toBe(false);
    expect(hiddenPlayerAllowed({ tv: true, deviceMemory: 4 })).toBe(true);
    expect(hiddenPlayerAllowed({ tv: true, deviceMemory: 8 })).toBe(true);
    expect(hiddenPlayerAllowed({ tv: false, deviceMemory: undefined })).toBe(true);
  });
  it('never in a hidden page', () => {
    const base = { started: true, waiting: false, aheadS: 30, remainingS: 600 };
    expect(grabAllowed(base)).toBe(true);
    expect(grabAllowed({ ...base, pageHidden: true })).toBe(false);
  });
});

describe('rows of another request', () => {
  it('keepRequest keeps only rows labelled for the new request', () => {
    const rows = [{ id: 'a', request: 'tv/1/1/1' }, { id: 'b', request: 'tv/1/1/2' }, { id: 'c' }];
    expect(keepRequest(rows, 'tv/1/1/2').map((r) => r.id)).toEqual(['b']);
    expect(keepRequest(null, 'tv/1/1/2')).toEqual([]);
  });
  it('playableFor refuses a row labelled for another request', () => {
    expect(playableFor({ request: 'tv/1/1/1' }, 'tv/1/1/2')).toBe(false);
    expect(playableFor({ request: 'tv/1/1/2' }, 'tv/1/1/2')).toBe(true);
    expect(playableFor({}, 'tv/1/1/2')).toBe(true);
  });
  it('the small-TV gate also reads the device: ?tv=0 on a 2 GB TV runs no hidden player', () => {
    expect(hiddenPlayerAllowed({ tv: false, device: true, deviceMemory: 2 })).toBe(false);
    expect(hiddenPlayerAllowed({ tv: false, device: true, deviceMemory: 8 })).toBe(true);
    expect(hiddenPlayerAllowed({ tv: false, device: false, deviceMemory: 2 })).toBe(true);
  });
});

