import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { toSource, rankSources } from '../lib/backend';
import { _resetFrozen } from '../lib/player/weightedOrder';
import { loadLiveProviders, _resetProviders, providerRecord } from '../lib/providers';

// The record field client.rankLast (APK Ranking twin): a server's rows go after
// the other rows of their tier, and no lift (favourite, admin order, direct)
// moves them above a row without the flag. A missing flag keeps today's order.
let n = 0;
const facts = { bad: 0, learned: 1, step: 3 };
const row = (provider, langs, extra = {}) => toSource({
  provider, display: provider, url: `https://vm.example/m3u8-proxy?url=${provider}-${n++}`,
  quality: '1080p', languages: langs, container: 'hls', rankFacts: facts, ...extra,
}, n);
const ids = (list) => list.map((s) => s.provider);
const live = (providers) => loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => ({ providers }) }) });
const flag = (id, rankLast, more = {}) => ({ id, client: { race: true, muxedTs: false, rankLast }, ...more });

beforeEach(() => { _resetProviders(); _resetFrozen(); });
afterEach(() => { _resetProviders(); _resetFrozen(); });

describe('client.rankLast in the web ranking', () => {
  it('shipped records: no server the web runs ranks last, order is the server order', () => {
    expect(providerRecord('castletv').client.rankLast).toBe(false);
    expect(providerRecord('silverline').client.rankLast).toBe(false);
    const list = [row('castletv', ['Telugu']), row('silverline', ['Telugu'])];
    expect(ids(rankSources(list))).toEqual(['castletv', 'silverline']);
  });

  it('a served record with rankLast puts its row after the other rows of the same tier', async () => {
    await live([flag('castletv', true)]);
    const list = [row('castletv', ['Telugu']), row('silverline', ['Telugu'])];
    expect(ids(rankSources(list))).toEqual(['silverline', 'castletv']);
  });

  it('a favourite does not lift a rankLast row above a row without the flag', async () => {
    await live([flag('castletv', true, { favourite: true })]);
    _resetFrozen();
    const list = [row('silverline', ['Telugu']), row('castletv', ['Telugu'])];
    expect(ids(rankSources(list))).toEqual(['silverline', 'castletv']);
  });

  it('a rankLast row keeps its tier: Telugu stays above another language', async () => {
    await live([flag('castletv', true)]);
    const list = [row('silverline', ['Tamil']), row('castletv', ['Telugu'])];
    expect(ids(rankSources(list))).toEqual(['castletv', 'silverline']);
  });

  it('a served record with rankLast false keeps the server order', async () => {
    await live([flag('castletv', false)]);
    const list = [row('castletv', ['Telugu']), row('silverline', ['Telugu'])];
    expect(ids(rankSources(list))).toEqual(['castletv', 'silverline']);
  });
});
