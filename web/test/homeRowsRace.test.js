import { describe, it, expect } from 'vitest';
import fixture from './fixtures/home-rows-2026-12-19.json';
import { homeRows, dedupeRows } from '../lib/homeRows';

// Real prod rows (default languages), title keys only. See
// docs/diagnostics/2026-12-19-home-missing-titles.md.
const RAMAYANA = 'movie:656908';
const toTitle = key => { const [mediaType, id] = key.split(':'); return { mediaType, tmdbId: Number(id) }; };
const rows = homeRows(fixture.langs);
const all = { continue: [], list: [],
  ...Object.fromEntries(Object.entries(fixture.rows).map(([kind, keys]) => [kind, keys.map(toTitle)])) };
const keys = out => Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v?.map(t => `${t.mediaType}:${t.tmdbId}`)]));
const holders = (out, key) => rows.map(r => r.kind).filter(kind => keys(out)[kind]?.includes(key));

// The page calls dedupeRows once per row arrival (app/page.jsx).
function arrive(order) {
  const data = { continue: [], list: [] };
  let out;
  for (const kind of order) { data[kind] = all[kind]; out = dedupeRows(rows, { ...data }); }
  return out;
}

describe('home dedupe follows plan order, not load order', () => {
  const planned = dedupeRows(rows, all);
  const kinds = rows.map(r => r.kind).filter(k => all[k] && k !== 'continue' && k !== 'list');

  it('plan-order result keeps Ramayana in top10', () => {
    expect(planned.top10.length).toBe(27); // 3 of its 30 are in recent/series above it
    expect(holders(planned, RAMAYANA)).toEqual(['top10']);
  });

  it('top10 answering last takes its titles back from later rows', () => {
    const late = arrive([...kinds.filter(k => k !== 'top10'), 'top10']);
    expect(late.top10.length).toBe(27);
    expect(holders(late, RAMAYANA)).toEqual(['top10']);
    expect(keys(late)).toEqual(keys(planned));
  });

  it('rows arriving in reverse plan order equal the plan-order result', () => {
    expect(keys(arrive([...kinds].reverse()))).toEqual(keys(planned));
  });

  it('every arrival order converges on the plan-order result', () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 20; i++) {
      const order = [...kinds].sort(() => rand() - 0.5);
      expect(keys(arrive(order))).toEqual(keys(planned));
    }
  });
});
