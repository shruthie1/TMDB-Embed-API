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

  // top10 is a chart (contract "ranked", 2026-12-20): never deduped, so the
  // rank badges are the real order. Its titles still claim every row below it.
  const top10Keys = fixture.rows.top10;
  const above = new Set([...(fixture.rows.recent || []), ...(fixture.rows.series || [])]);
  const below = rows.slice(rows.findIndex(r => r.kind === 'top10') + 1).map(r => r.kind);

  it('plan-order result keeps all of top10, in its own order', () => {
    expect(keys(planned).top10).toEqual(top10Keys);
    expect(top10Keys.filter(k => above.has(k)).length).toBe(3); // shown above AND in the chart
    expect(holders(planned, RAMAYANA)).toEqual(['top10']);
  });

  it('rows below top10 never repeat a top10 title; rows above are untouched by it', () => {
    const t10 = new Set(top10Keys);
    for (const kind of below) expect((keys(planned)[kind] || []).filter(k => t10.has(k))).toEqual([]);
    expect(keys(planned).recent).toEqual(fixture.rows.recent);
  });

  it('top10 answering last takes its titles back from later rows', () => {
    const late = arrive([...kinds.filter(k => k !== 'top10'), 'top10']);
    expect(keys(late).top10).toEqual(top10Keys);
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
