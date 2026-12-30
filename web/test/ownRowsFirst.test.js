import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { toSource } from '../lib/backend';
import { ownSlot } from '../lib/player/ownRows';
import { nextAlive, deadKey } from '../lib/player/deadSources';

// R3 (fix3-own, 2026-12-30): an own row (the web host found it, `playRoute`) that lands
// after the server's row of the same server goes in front of that row, and the server's
// row stays behind it as the fallback. Nothing is removed, and the row playing keeps its id.
const vm = (id, extra = {}) => ({ id, provider: 'silverline', masterUrl: `https://vm.example/m3u8-proxy?url=${id}`, quality: '1080p', languages: ['Telugu'], ...extra });
const own = (id, extra = {}) => ({ ...vm(id), masterUrl: `https://media.example/${id}/master.m3u8`, playRoute: 'direct', ...extra });

describe('own rows lead the server rows of their server', () => {
  it('toSource keeps the host\'s own-row marker, and only on own rows', () => {
    expect(toSource({ provider: 'silverline', url: 'https://a/m.m3u8', playRoute: 'direct' }).playRoute).toBe('direct');
    expect('playRoute' in toSource({ provider: 'silverline', url: 'https://a/m.m3u8' })).toBe(false);
  });

  it('server first: the own row goes in front of its server row, which stays', () => {
    const list = [vm('castle', { provider: 'castletv' }), vm('s1')];
    expect(ownSlot(list, own('o1'))).toBe(1);
  });

  it('own row failed: the server row behind it is tried next', () => {
    const list = [vm('castle', { provider: 'castletv' }), vm('s1')];
    const o = own('o1');
    list.splice(ownSlot(list, o), 0, o);
    expect(nextAlive(list, new Set(['castle', deadKey(o)]), { lang: 'Telugu' })?.id).toBe('s1');
  });

  it('another language or quality is another row: appended as before', () => {
    expect(ownSlot([vm('s1')], own('o1', { languages: ['Tamil'] }))).toBe(-1);
    expect(ownSlot([vm('s1')], own('o1', { quality: '720p' }))).toBe(-1);
    expect(ownSlot([vm('s1')], vm('s2'))).toBe(-1);
  });

  it('onMore and onDone place new rows with ownSlot; a known row keeps its id (the row playing)', () => {
    const src = readFileSync(new URL('../lib/player/useResolve.js', import.meta.url), 'utf8');
    expect(src.match(/ownSlot\(merged, /g)?.length).toBe(2);
    expect(src).toContain('id: merged[at].id ?? entry.id');
  });
});
