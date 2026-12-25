import { describe, it, expect } from 'vitest';
import { act } from '@testing-library/react';
import Hls from 'hls.js';
import { withoutHlsSubtitles, muteHlsSubtitles } from '../../lib/player/strayTracks';

/**
 * Owner report 2026-12-26: subtitles showed from the video with subtitles Off.
 * The HubCloud master for O.M 1384528 lists an English SUBTITLES rendition with
 * DEFAULT=YES; real hls.js selected it, fetched it and showed it. These tests
 * drive the REAL hls.js against the same master shape.
 */
const MASTER = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,URI="https://x/subs.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x804,CODECS="avc1.640028,mp4a.40.2",SUBTITLES="subs"
https://x/video.m3u8
`;
const MEDIA = (seg) => `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-TARGETDURATION:6
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:6.0,
${seg}
#EXT-X-ENDLIST
`;
const BODIES = {
  'https://x/master.m3u8': MASTER,
  'https://x/video.m3u8': MEDIA('https://x/v0.ts'),
  'https://x/subs.m3u8': MEDIA('https://x/s0.vtt'),
};

function makeLoader(seen) {
  return class FixtureLoader {
    constructor() {
      this.stats = { aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
        loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 } };
      this.context = null;
    }
    load(context, _config, callbacks) {
      this.context = context;
      seen.push(context.url);
      const data = BODIES[context.url];
      setTimeout(() => {
        if (data == null) { callbacks.onError({ code: 404, text: 'nf' }, context, null, this.stats); return; }
        const now = performance.now();
        Object.assign(this.stats.loading, { start: now, first: now, end: now });
        this.stats.loaded = this.stats.total = data.length;
        callbacks.onSuccess({ url: context.url, data }, this.stats, context, null);
      }, 0);
    }
    abort() { this.stats.aborted = true; }
    destroy() {}
  };
}

// jsdom has no MediaSource; hls.js drops every variant whose CODECS it cannot
// check, so answer "supported" for the codec probe only.
globalThis.MediaSource ||= class { static isTypeSupported() { return true; } };

async function play(config, mute) {
  const seen = [];
  const hls = new Hls({ ...config, loader: makeLoader(seen), enableWorker: false, debug: false });
  if (mute) muteHlsSubtitles(hls, Hls.Events);
  // No media attached: jsdom has no MediaSource. hls.js selects and loads
  // the subtitle rendition without media all the same (measured: the
  // control case below fetches it).
  hls.loadSource('https://x/master.m3u8');
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  const result = { seen, subtitleTrack: hls.subtitleTrack };
  hls.destroy();
  return result;
}

describe('hls.js never selects the master subtitle rendition', () => {
  it('control: default hls.js picks the DEFAULT=YES rendition and fetches it', async () => {
    const r = await play({}, false);
    expect(r.seen).toContain('https://x/video.m3u8');
    expect(r.seen).toContain('https://x/subs.m3u8');
    expect(r.subtitleTrack).toBe(0);
  });

  it('with our config, no rendition is selected and none is fetched', async () => {
    const r = await play(withoutHlsSubtitles({}), true);
    expect(r.seen).toContain('https://x/video.m3u8');
    expect(r.seen).not.toContain('https://x/subs.m3u8');
    expect(r.subtitleTrack).toBe(-1);
  });

  it('a viewer pick loads that rendition, and the guard keeps it', async () => {
    const seen = [];
    let wanted = -1;
    const hls = new Hls({ ...withoutHlsSubtitles({}), loader: makeLoader(seen), enableWorker: false });
    muteHlsSubtitles(hls, Hls.Events, () => wanted);
    hls.loadSource('https://x/master.m3u8');
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(seen).not.toContain('https://x/subs.m3u8');
    wanted = 0;
    hls.subtitleTrack = 0;
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(seen).toContain('https://x/subs.m3u8');
    expect(hls.subtitleTrack).toBe(0);
    hls.destroy();
  });
});
