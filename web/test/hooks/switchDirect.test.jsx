// Every path that builds a stream from a row keeps the row's web route
// (docs/diagnostics/2026-12-19-web-slow.md). A manual server switch used to
// rebuild the stream without webDirectUrl and webReferrer, so a vidrock or
// vidout pick went through the VM ts-proxy even though the row was web-direct.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';

const emit = { fn: null };
vi.mock('../../lib/backend', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveLive: (type, id, opts) => { emit.fn = opts; return () => {}; },
}));

const { useResolve } = await import('../../lib/player/useResolve');
const { planPlayUrl, markDirectFailed, _resetDirectFailures } = await import('../../lib/player/directRoute');
const { toSource } = await import('../../lib/backend');
const { advanceTarget } = await import('../../lib/player/switchFlow');
const { pairedStream } = await import('../../components/player/addAudioJourney');

const PROXY = (n) => `https://vm.example/m3u8-proxy?url=${n}`;
const proxyRow = toSource({ provider: 'hubcloud', url: PROXY('hub'), container: 'hls',
  route: { web: 'proxy', apk: 'proxy' }, languages: ['Telugu'] }, 0);
const vidrock = toSource({ provider: 'vidrock', url: PROXY('vr'), container: 'hls',
  directUrl: 'https://img1.hscow.com/a/master.m3u8', route: { web: 'direct', apk: 'direct' },
  languages: ['Telugu'] }, 1);
const vidout = toSource({ provider: 'vidout', url: PROXY('vo'), container: 'hls',
  directUrl: 'https://x.globalexportgoods.shop/a/master.m3u8',
  route: { web: 'direct', apk: 'direct', webReferrer: 'origin' }, languages: ['Telugu'] }, 2);

function harness() {
  const api = {};
  function Probe() { Object.assign(api, useResolve({ mediaType: 'movie', tmdbId: 1384528 })); return null; }
  render(<Probe />);
  return api;
}

beforeEach(() => { emit.fn = null; localStorage.clear(); _resetDirectFailures(); });

describe('one stream builder for every path', () => {
  it('initial play of a direct row goes direct', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...vidout, sources: [vidout, proxyRow] }));
    expect(planPlayUrl(api.stream)).toMatchObject({ mode: 'direct', url: vidout.webDirectUrl, referrerPolicy: 'origin' });
  });

  it('a manual switch to a direct row uses the direct url', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...proxyRow, sources: [proxyRow, vidrock, vidout] }));
    act(() => api.switchSource(vidrock));
    expect(planPlayUrl(api.stream)).toEqual({ url: vidrock.webDirectUrl, mode: 'direct', reason: 'config-direct' });
  });

  it('a manual switch to a webReferrer row uses the direct url and the origin referrer policy', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...proxyRow, sources: [proxyRow, vidout] }));
    act(() => api.switchSource(vidout));
    expect(planPlayUrl(api.stream)).toEqual({ url: vidout.webDirectUrl, mode: 'direct',
      reason: 'config-direct', referrerPolicy: 'origin' });
  });

  it('failover after an error to a direct row uses the direct url and referrer policy', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...proxyRow, sources: [proxyRow, vidout] }));
    // Player.jsx failSwitch: advanceTarget picks the next live row, then
    // switchSourceRef -> resolve.switchSource.
    const alt = advanceTarget(api.sources, new Set(), proxyRow, {});
    expect(alt.id).toBe(vidout.id);
    act(() => api.switchSource(alt));
    expect(planPlayUrl(api.stream)).toMatchObject({ mode: 'direct', url: vidout.webDirectUrl, referrerPolicy: 'origin' });
  });

  it('a proxy-only row still uses the proxy after a switch', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...vidrock, sources: [vidrock, proxyRow] }));
    act(() => api.switchSource(proxyRow));
    expect(planPlayUrl(api.stream)).toEqual({ url: proxyRow.masterUrl, mode: 'proxy', reason: 'config-proxy' });
  });

  it('a switch back to a row whose direct attempt failed goes to the proxy', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...proxyRow, sources: [proxyRow, vidrock] }));
    act(() => api.switchSource(vidrock));
    markDirectFailed(api.stream);
    act(() => api.switchSource(proxyRow));
    act(() => api.switchSource(vidrock));
    expect(planPlayUrl(api.stream)).toMatchObject({ mode: 'proxy', url: vidrock.masterUrl, reason: 'direct-failed-before' });
  });

  it('a revert to the snapshot of a direct stream stays direct', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...vidout, sources: [vidout, proxyRow] }));
    const snap = { ...api.stream, id: vidout.id, provider: vidout.provider, at: 30 };
    act(() => api.switchSource(proxyRow));
    act(() => api.switchSource(snap));
    expect(planPlayUrl(api.stream)).toMatchObject({ mode: 'direct', referrerPolicy: 'origin' });
  });

  it('a paired (hybrid) master never borrows the video row direct url', () => {
    const api = harness();
    act(() => emit.fn.onDone({ ...vidrock, sources: [vidrock, proxyRow] }));
    act(() => api.switchSource(pairedStream(vidrock, proxyRow, { url: PROXY('pair') })));
    expect(planPlayUrl(api.stream)).toEqual({ url: PROXY('pair'), mode: 'proxy', reason: 'config-proxy' });
  });
});
