import { describe, it, expect, beforeEach } from 'vitest';
import shipped from '../lib/providerRecords.json';
import {
  loadLiveProviders, mergeLive, providerRecord, providerLabel, providerGroup, providerOnWeb,
  providerStateOn, rowProviderOnWeb, rowNeverRaced, providerMuxedTs, providerIds, allProviders,
  _resetProviders,
} from '../lib/providers';
import { sourcesFromResponse } from '../lib/backend';
import { isMuxedSource } from '../lib/player/languageSources';
import { hedgeRows } from '../lib/player/startRace';
import { displayName } from '../lib/player/loadingModel';
import { videoLabels } from '../lib/player/trackChoices';
import { oneTouchRowsCached } from '../lib/clientPrewarm';
import { resolveOneTouchRows } from '../lib/oneTouchClient';
import { shouldAutoEmbed, vaEmbedRow } from '../lib/player/vaEmbed';

const okFetch = (providers) => async () => ({ ok: true, json: async () => ({ version: 1, providers }) });
const live = (id, patch) => ({ ...shipped.find((r) => r.id === id), ...patch });
const row = (provider, extra = {}) => ({ provider, url: `https://h.example/${provider}.m3u8`, ...extra });

beforeEach(() => _resetProviders());

describe('shipped values', () => {
  it('serves every shipped record before any live answer', () => {
    expect(allProviders().map((r) => r.id)).toEqual(shipped.map((r) => r.id));
    for (const r of shipped) expect(providerRecord(r.id)).toMatchObject({ label: r.label, group: r.group, state: r.state });
  });

  it('matches ids without case and never invents a label', () => {
    expect(providerLabel('vidrock')).toBe('VidRock');
    expect(providerLabel('CastleTV')).toBe('CastleTV');
    expect(providerLabel('multimovies')).toBe('VidBolt');
    expect(providerLabel('castletv+vidrock')).toBeNull();
    expect(providerLabel('somethingnew')).toBeNull();
    expect(providerGroup('vidrift')).toBe('Vidrift');
    expect(providerGroup('vidrock')).toBeNull();
    expect(providerIds('CastleTV+VidRock')).toEqual(['castletv', 'vidrock']);
  });

  it('keeps today\'s client flags', () => {
    expect(providerMuxedTs('castletv')).toBe(true);
    expect(providerMuxedTs('VidRock')).toBe(true);
    expect(providerMuxedTs('hubcloud')).toBe(false);
    expect(rowNeverRaced('NetMirror')).toBe(true);
    expect(rowNeverRaced('VaPlayer (embed)')).toBe(true);
    expect(rowNeverRaced('CastleTV')).toBe(false);
    expect(providerOnWeb('mapple')).toBe(false);
    expect(providerOnWeb('vaplayer')).toBe(false);
    expect(providerOnWeb('castletv')).toBe(true);
    expect(providerOnWeb('unknownone')).toBe(true);
  });

  it('drops APK-only rows and keeps the rest, as before', () => {
    const out = sourcesFromResponse({ streams: [row('mapple'), row('VaPlayer'), row('CastleTV'), row('newone')] });
    expect(out.map((s) => s.provider).sort()).toEqual(['CastleTV', 'newone']);
  });

  it('names rows from the record when the server sent none, and the server name wins', () => {
    expect(displayName({ provider: 'vidrock' })).toBe('VidRock');
    expect(displayName({ provider: 'multimovies', serverLabel: 'Vidrift' })).toBe('Vidrift');
    expect(displayName({ provider: 'a+b' })).toBe('a+b');
    expect(videoLabels([{ label: 'vidrock' }, { label: 'vidrock' }, { label: 'weird' }])).toEqual(['VidRock 1', 'VidRock 2', 'weird']);
  });

  it('keeps the newtv path out of the race', () => {
    const r = (id, provider, host) => ({ id, provider, masterUrl: `https://${host}/a.m3u8`, languages: ['Telugu'] });
    const rows = [r('h', 'CastleTV', 'a.example'), r('n', 'newtv', 'b.example'), r('m', 'NetMirror', 'c.example'), r('v', 'vidrock', 'd.example')];
    const ids = hedgeRows(rows).rows.map((x) => x.id);
    expect(ids).toContain('v');
    expect(ids).not.toContain('n');
    expect(ids).not.toContain('m');
  });
});

describe('live override', () => {
  it('lays valid live fields over the shipped values', async () => {
    const ok = await loadLiveProviders({ fetchImpl: okFetch([
      live('vidrock', { label: 'VidRock HD', group: 'Rock', client: { race: false, muxedTs: false } }),
      { id: 'brandnew', label: 'Brand New', state: 'on' },
    ]) });
    expect(ok).toBe(true);
    expect(providerLabel('vidrock')).toBe('VidRock HD');
    expect(providerGroup('vidrock')).toBe('Rock');
    expect(providerMuxedTs('vidrock')).toBe(false);
    expect(rowNeverRaced('vidrock')).toBe(true);
    expect(providerLabel('brandnew')).toBe('Brand New');
    expect(providerLabel('castletv')).toBe('CastleTV');
  });

  it('fetches once', async () => {
    let calls = 0;
    const f = async () => { calls += 1; return { ok: true, json: async () => ({ providers: [] }) }; };
    await Promise.all([loadLiveProviders({ fetchImpl: f }), loadLiveProviders({ fetchImpl: f })]);
    await loadLiveProviders({ fetchImpl: f });
    expect(calls).toBe(1);
  });
});

describe('off', () => {
  it('drops rows of a provider turned off live, joined names included', async () => {
    await loadLiveProviders({ fetchImpl: okFetch([live('castletv', { state: 'off' })]) });
    expect(providerStateOn('castletv')).toBe(false);
    expect(rowProviderOnWeb('castletv+vidrock')).toBe(false);
    const out = sourcesFromResponse({ streams: [row('CastleTV'), row('vidrock')] });
    expect(out.map((s) => s.provider)).toEqual(['vidrock']);
  });

  it('a web surface turned off drops the row too', async () => {
    await loadLiveProviders({ fetchImpl: okFetch([live('vidrock', { surfaces: { web: false, apk: true } })]) });
    expect(sourcesFromResponse({ streams: [row('vidrock')] })).toEqual([]);
  });

  it('OneTouchTV does not run in the browser when off', async () => {
    await loadLiveProviders({ fetchImpl: okFetch([live('onetouchtv', { state: 'testing' })]) });
    let asked = 0;
    const resolver = async () => { asked += 1; return [row('OneTouchTV')]; };
    expect(await oneTouchRowsCached({ type: 'movie', tmdbId: 1, resolver })).toEqual([]);
    expect(asked).toBe(0);
    let fetched = 0;
    expect(await resolveOneTouchRows({ type: 'movie', tmdbId: 1, fetchImpl: async () => { fetched += 1; } })).toEqual([]);
    expect(fetched).toBe(0);
  });

  it('the VaPlayer embed follows state only, not its web surface', async () => {
    const title = { imdbId: 'tt1234567', mediaType: 'movie' };
    const embed = vaEmbedRow(title);
    expect(embed).not.toBeNull();
    expect(shouldAutoEmbed({ embed, error: 'x', sources: [] })).toBe(true);
    await loadLiveProviders({ fetchImpl: okFetch([live('vaplayer', { state: 'off' })]) });
    expect(vaEmbedRow(title)).toBeNull();
    expect(shouldAutoEmbed({ embed, error: 'x', sources: [] })).toBe(false);
  });
});

describe('bad data', () => {
  it('reads the optional client flags: shipped value when missing or not a boolean', () => {
    expect(providerRecord('vidout').client).toMatchObject({ retryFirst404: true, rankLast: false, audioHalf: false });
    expect(providerRecord('vaplayer').client.rankLast).toBe(true);
    expect(providerRecord('castletv').client.audioHalf).toBe(true);
    expect(providerRecord('netmirror').client.audioHalf).toBe(true);
    expect(providerRecord('hubcloud').client).toMatchObject({ retryFirst404: false, rankLast: false, audioHalf: false });
    const map = mergeLive([
      live('vidout', { client: { race: true, muxedTs: false } }),
      live('vaplayer', { client: { race: false, muxedTs: false, rankLast: 'yes' } }),
      live('hubcloud', { client: { race: true, muxedTs: false, audioHalf: true, retryFirst404: 1 } }),
    ]);
    expect(map.get('vidout').client.retryFirst404).toBe(true);
    expect(map.get('vaplayer').client.rankLast).toBe(true);
    expect(map.get('hubcloud').client).toMatchObject({ audioHalf: true, retryFirst404: false });
  });

  it('keeps the shipped value for each bad or missing field', () => {
    const map = mergeLive([
      { id: 'vidrock', label: '', group: 7, state: 'maybe', surfaces: { web: 'yes' }, client: { race: 'no', muxedTs: false } },
      { id: 'castletv' },
      { id: 'Bad Id!', label: 'X', state: 'on' },
      { id: 'newbie', label: 'Newbie' },
      null, 'text',
    ]);
    const v = map.get('vidrock');
    expect(v).toMatchObject({ label: 'VidRock', group: null, state: 'on', surfaces: { web: true, apk: true }, client: { race: true, muxedTs: false } });
    expect(map.get('castletv')).toMatchObject({ label: 'CastleTV', state: 'on', client: { race: true, muxedTs: true } });
    expect(map.has('newbie')).toBe(false);
    expect([...map.keys()].some((k) => k.includes(' '))).toBe(false);
  });

  it('a providers field that is not a list keeps the shipped list', async () => {
    const ok = await loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => ({ providers: { vidrock: 1 } }) }) });
    expect(ok).toBe(false);
    expect(providerLabel('vidrock')).toBe('VidRock');
  });
});

describe('fetch failing', () => {
  it('a thrown fetch keeps the shipped values', async () => {
    expect(await loadLiveProviders({ fetchImpl: async () => { throw new Error('offline'); } })).toBe(false);
    expect(providerLabel('vidrock')).toBe('VidRock');
    expect(providerOnWeb('castletv')).toBe(true);
  });

  it('an HTTP error keeps the shipped values', async () => {
    expect(await loadLiveProviders({ fetchImpl: async () => ({ ok: false, status: 500 }) })).toBe(false);
    expect(providerStateOn('castletv')).toBe(true);
  });

  it('a body that is not JSON keeps the shipped values', async () => {
    expect(await loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } }) })).toBe(false);
    expect(providerMuxedTs('castletv')).toBe(true);
  });
});
