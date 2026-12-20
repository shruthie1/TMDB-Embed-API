import { describe, it, expect } from 'vitest';
import { parseVtt, cueAt, sheetSizes, tileStyle, thumbsVttUrl, previewBox, withSheetSize } from '../lib/player/seekThumbs';
import { toSource } from '../lib/backend';

// The shape /api/thumbs/vtt returns for O.M (178 cues, 60 s, 10x18 tiles of 238x132).
const SPRITE = '/api/thumbs/sprite?u=https%3A%2F%2Fneopulse.vip%2Frange%2Ftok.html';
const VTT = ['WEBVTT', '',
  '00:00:00.000 --> 00:01:00.000', `${SPRITE}#xywh=1,1,238,132`, '',
  '00:01:00.000 --> 00:02:00.000', `${SPRITE}#xywh=241,1,238,132`, '',
  '02:57:00.000 --> 02:57:02.443', `${SPRITE}#xywh=1681,2279,238,132`, ''].join('\n');

describe('WebVTT thumbnail track', () => {
  it('parses times, the sprite URL and the xywh fragment', () => {
    const cues = parseVtt(VTT, 'http://localhost:3200/api/thumbs/vtt?u=x');
    expect(cues).toHaveLength(3);
    expect(cues[0]).toEqual({ start: 0, end: 60, url: `http://localhost:3200${SPRITE}`, xywh: { x: 1, y: 1, w: 238, h: 132 } });
    expect(cues[2].start).toBe(10620);
    expect(cues[2].end).toBeCloseTo(10622.443, 3);
    expect(parseVtt('<html>', 'http://x/')).toEqual([]);
    expect(parseVtt('WEBVTT\n\n00:01.000 --> 00:02.000\nrel.jpg\n', 'https://h.example/t/a.vtt')[0])
      .toEqual({ start: 1, end: 2, url: 'https://h.example/t/rel.jpg', xywh: null });
  });

  it('finds the cue by time and holds the last one at the end', () => {
    const cues = parseVtt(VTT, 'http://x/');
    expect(cueAt(cues, 0).xywh.x).toBe(1);
    expect(cueAt(cues, 60).xywh.x).toBe(241);
    expect(cueAt(cues, 119.9).xywh.x).toBe(241);
    expect(cueAt(cues, 20000).xywh.x).toBe(1681);
    expect(cueAt(cues, -1)).toBeNull();
    expect(cueAt([], 5)).toBeNull();
  });

  it('sizes the sheet from the cues and scales the tile into the box', () => {
    const cues = parseVtt(VTT, 'http://x/');
    const sheets = sheetSizes(cues);
    expect(sheets.get(cues[0].url)).toEqual({ w: 1919, h: 2411 });
    const s = tileStyle(cueAt(cues, 10621), sheets, 160);
    const k = 160 / 238;
    expect(s.width).toBe(160);
    expect(s.height).toBe(Math.round(132 * k));
    expect(s.backgroundImage).toBe(`url("${cues[0].url}")`);
    expect(s.backgroundPosition).toBe(`-${(1681 * k).toFixed(2)}px -${(2279 * k).toFixed(2)}px`);
    expect(s.backgroundSize).toBe(`${(1919 * k).toFixed(2)}px ${(2411 * k).toFixed(2)}px`);
    expect(tileStyle({ ...cues[0], xywh: null }, sheets, 160)).toBeNull();
  });

  // Live O.M (2026-12-20): 178 tiles of 238x132 in a 2400x2412 JPEG (1 px border, 2 px gap).
  it('draws the box at the tile aspect and scales the real sprite by the same factor', () => {
    const cues = parseVtt(VTT, 'http://x/');
    const sheets = withSheetSize(sheetSizes(cues), cues[0].url, 2400, 2412);
    expect(sheets.get(cues[0].url)).toEqual({ w: 2400, h: 2412 });
    for (const width of [140, 160, 240]) {
      const s = tileStyle(cueAt(cues, 10621), sheets, width);
      expect(s.width / s.height).toBeCloseTo(238 / 132, 1);
      const [bw, bh] = s.backgroundSize.split(' ').map(parseFloat);
      expect(bw / 2400).toBeCloseTo(width / 238, 4);
      expect(bh / 2412).toBeCloseTo(width / 238, 4);
    }
    expect(withSheetSize(sheets, cues[0].url, 0, 0)).toBe(sheets);
  });

  it('keeps the preview box inside the bar', () => {
    expect(previewBox(0, 1000, 160)).toBe(80);
    expect(previewBox(0.5, 1000, 160)).toBe(500);
    expect(previewBox(1, 1000, 160)).toBe(920);
    expect(previewBox(0.5, 100, 160)).toBe(50);
  });
});

describe('row field', () => {
  it('toSource keeps thumbnails and the VTT goes through our route', () => {
    const vtt = 'https://neopulse.vip/range/tok.css';
    const src = toSource({ url: '/m3u8-proxy?url=x', provider: 'hubcloud', container: 'hls',
      thumbnails: { vtt, sprite: 'https://neopulse.vip/range/tok.html', headers: { Referer: 'https://hdplay4u.tv/' } } });
    expect(src.thumbnails.vtt).toBe(vtt);
    expect(thumbsVttUrl(src)).toBe(`/api/thumbs/vtt?u=${encodeURIComponent(vtt)}`);
    expect(thumbsVttUrl(toSource({ url: 'https://a/b.m3u8', provider: 'x' }))).toBeNull();
    expect(thumbsVttUrl({ thumbnails: { vtt: 'javascript:1' } })).toBeNull();
  });
});
