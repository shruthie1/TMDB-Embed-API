import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as flow from '../lib/player/switchFlow';

// 1322273 (2026-12-29): VidBolt and GD mirror Telugu rows on proxy.vidbolt.xyz refused every
// segment (403); the same server's untagged 2160p row on stray.vidbolt.xyz played. A failed hand
// pick went to another server (advanceTarget). Rule, as the APK's PlayPolicy.sameServerNext:
// the picked server's own next live row first, in the wanted language or untagged, never
// another language. `groupOf` stands in for the record group the Server menu shows.
const row = (id, provider, o = {}) => ({ id, provider, masterUrl: o.url || `https://h/${id}/master.m3u8`,
  languages: o.langs ?? ['Telugu'], quality: o.quality || '1080p', ...o.extra });
const groupOf = (s) => s.provider;

describe('a failed hand pick plays the picked server\'s own next row', () => {
  const hc = row('hc', 'hubcloud');
  const gdTe = row('gdTe', 'gdmirror', { url: 'https://proxy.vidbolt.xyz/d/master.m3u8' });
  const gdMaple = row('gdMaple', 'gdmirror', { url: 'https://maple6.darkbright6.top/f/master.m3u8' });
  const gd4k = row('gd4k', 'gdmirror', { langs: [], quality: '2160p', url: 'https://stray.vidbolt.xyz/e/master.m3u8' });
  const vbTe = row('vbTe', 'multimovies', { url: 'https://proxy.vidbolt.xyz/a/master.m3u8' });
  const vbHi = row('vbHi', 'multimovies', { langs: ['Hindi'] });
  const vb4k = row('vb4k', 'multimovies', { langs: [], quality: '2160p', url: 'https://stray.vidbolt.xyz/c/master.m3u8' });

  it('GD mirror: Telugu first, then untagged, never another server', () => {
    expect(typeof flow.sameServerNext).toBe('function');
    const all = [hc, gdTe, vbTe, gd4k, gdMaple];
    expect(flow.sameServerNext(all, new Set(['gdTe']), gdTe, { lang: 'Telugu', height: 1080 }, groupOf)?.id).toBe('gdMaple');
    expect(flow.sameServerNext(all, new Set(['gdTe', 'gdMaple']), gdMaple, { lang: 'Telugu', height: 1080 }, groupOf)?.id).toBe('gd4k');
    expect(flow.sameServerNext(all, new Set(['gdTe', 'gdMaple', 'gd4k']), gd4k, { lang: 'Telugu' }, groupOf)).toBeNull();
  });

  it('VidBolt: a refused row is skipped, another language is not played', () => {
    expect(typeof flow.sameServerNext).toBe('function');
    const vbTe2 = row('vbTe2', 'multimovies', { extra: { bytesRefused: true } });
    expect(flow.sameServerNext([hc, vbTe, vbTe2, vb4k], new Set(), vbTe, { lang: 'Telugu' }, groupOf)?.id).toBe('vb4k');
    expect(flow.sameServerNext([hc, vbTe, vbHi], new Set(), vbTe, { lang: 'Telugu' }, groupOf)).toBeNull();
  });

  it('Player failSwitch tries the picked server before advanceTarget', () => {
    const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
    const i = player.indexOf('failSwitchRef.current = (reason');
    const body = player.slice(i, player.indexOf('\n  };\n', i));
    const own = body.indexOf('sameServerNext(');
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThan(body.indexOf('advanceTarget('));
    expect(body).toMatch(/pickedIdRef\.current === failed\.id/);
  });
});
