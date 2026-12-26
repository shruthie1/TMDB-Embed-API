import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { toSource, rankSources } from '../lib/backend';
import { _resetFrozen, freezeForTitle, liftContext } from '../lib/player/weightedOrder';
import { loadLiveProviders, _resetProviders, allProviders } from '../lib/providers';

// Point 8 (2026-12-26): admin order set on the Providers page moves a custom
// server's rows in the web ranking, with the real ranking functions and rows
// shaped as the server sends them. The custom row's provider is its record id
// (providers/types/jsonSource2.js rowFromMaster { provider: s.rec.id }).
let n = 0;
const facts = { bad: 0, learned: 1, step: 3 };
const row = (provider, langs) => toSource({
  provider, display: provider === 'myjson' ? 'My Json' : 'CastleTV', url: `https://vm.example/m3u8-proxy?url=${provider}-${n++}`,
  quality: '1080p', languages: langs, container: 'hls', rankFacts: facts,
}, n);
const ids = (list) => list.map((s) => s.provider);
// The live /api/resolve-config `providers` list, as lib/providers/clientDoc.js publicRecord sends it.
const live = (providers) => loadLiveProviders({ fetchImpl: async () => ({ ok: true, json: async () => ({ providers }) }) });
const custom = (order) => ({ id: 'myjson', label: 'My Json', group: null, order, state: 'on', surfaces: { web: true, apk: true }, resolveOn: 'server' });
const shippedOrders = () => allProviders().filter((p) => p.order != null && p.id !== 'myjson').map((p) => p.id);

beforeEach(() => { _resetProviders(); _resetFrozen(); });
afterEach(() => { _resetProviders(); _resetFrozen(); });

describe('admin order in the web ranking', () => {
  it('a custom server moved to order 1 goes first among Telugu rows of equal quality', async () => {
    // Today's server order: CastleTV first.
    const list = () => [row('castletv', ['Telugu']), row('myjson', ['Telugu'])];
    await live([custom(null)]);
    _resetFrozen();
    expect(ids(rankSources(list()))).toEqual(['castletv', 'myjson']);

    _resetProviders();
    await live([custom(1)]);
    _resetFrozen();
    expect(liftContext().admin.get('myjson')).toBe(1);
    expect(ids(rankSources(list()))).toEqual(['myjson', 'castletv']);
    // The shipped list carries no other order today, so order 1 is the top share.
    expect(shippedOrders()).toEqual([]);
  });

  it('a title opened before the live list lands still gets the admin order once it lands', async () => {
    // The player freezes the title at once; the live list lands after.
    expect(freezeForTitle('movie:579974:0:0').admin.get('myjson')).toBeUndefined();
    await live([custom(1)]);
    expect(liftContext().admin.get('myjson')).toBe(1);
    expect(ids(rankSources([row('castletv', ['Telugu']), row('myjson', ['Telugu'])]))).toEqual(['myjson', 'castletv']);
    // The same title read again keeps that snapshot.
    expect(freezeForTitle('movie:579974:0:0').admin.get('myjson')).toBe(1);
  });

  it('rows ranked before the live list lands keep their order for the title', async () => {
    const list = () => [row('castletv', ['Telugu']), row('myjson', ['Telugu'])];
    freezeForTitle('movie:579974:0:0');
    expect(ids(rankSources(list()))).toEqual(['castletv', 'myjson']);
    await live([custom(1)]);
    expect(ids(rankSources(list()))).toEqual(['castletv', 'myjson']);
    freezeForTitle('movie:2:0:0');
    expect(ids(rankSources(list()))).toEqual(['myjson', 'castletv']);
  });

  it('a title opened after the live list landed keeps its snapshot', async () => {
    await live([custom(1)]);
    const ctx = freezeForTitle('movie:579974:0:0');
    expect(liftContext()).toBe(ctx);
  });

  it('an untagged row at order 1 stays below a Telugu row', async () => {
    await live([custom(1)]);
    _resetFrozen();
    const list = [row('castletv', ['Telugu']), row('myjson', [])];
    expect(ids(rankSources(list))).toEqual(['castletv', 'myjson']);
    const reversed = [row('myjson', []), row('castletv', ['Telugu'])];
    expect(ids(rankSources(reversed))).toEqual(['castletv', 'myjson']);
  });
});
