// Seek-bar thumbnails: a WebVTT track whose cues are `url#xywh=x,y,w,h` tiles
// in one sprite (docs/api/thumbnails.md). The row names the upstream VTT; the
// browser reads it through /api/thumbs, which adds the Referer the video host
// needs and points every sprite at /api/thumbs/sprite.

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$/;
const MAX_CUES = 20000;

function seconds(text) {
  const m = TIME.exec(String(text).trim());
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

/** [{ start, end, url, xywh: {x,y,w,h} | null }], url absolute without fragment. Not WebVTT: []. */
export function parseVtt(text, baseUrl) {
  if (typeof text !== 'string') return [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!/^WEBVTT(?:[ \t].*)?$/.test(lines[0] || '')) return [];
  const cues = [];
  for (let i = 1; i < lines.length && cues.length < MAX_CUES; i++) {
    const arrow = lines[i].indexOf('-->');
    if (arrow < 0) continue;
    const start = seconds(lines[i].slice(0, arrow));
    const end = seconds(lines[i].slice(arrow + 3).trim().split(/\s+/)[0] || '');
    const payload = (lines[i + 1] || '').trim();
    if (start == null || end == null || !payload) continue;
    i++;
    let abs;
    try { abs = new URL(payload, baseUrl); } catch { continue; }
    const frag = /^#xywh=(\d+),(\d+),(\d+),(\d+)$/.exec(abs.hash);
    abs.hash = '';
    cues.push({ start, end, url: abs.href, xywh: frag ? { x: +frag[1], y: +frag[2], w: +frag[3], h: +frag[4] } : null });
  }
  return cues;
}

/** The cue for `t` seconds: the last that started by then. Null before the first. */
export function cueAt(cues, t) {
  if (!Array.isArray(cues) || !cues.length || !(t >= cues[0].start)) return null;
  let lo = 0, hi = cues.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cues[mid].start <= t) lo = mid; else hi = mid - 1;
  }
  return cues[lo];
}

/** Each sprite's full size: the max of x+w and y+h over its cues. */
export function sheetSizes(cues) {
  const out = new Map();
  for (const c of cues || []) {
    if (!c.xywh) continue;
    const s = out.get(c.url) || { w: 0, h: 0 };
    s.w = Math.max(s.w, c.xywh.x + c.xywh.w);
    s.h = Math.max(s.h, c.xywh.y + c.xywh.h);
    out.set(c.url, s);
  }
  return out;
}

/**
 * The sheets with `url` set to the loaded image's natural size. The cues stop
 * at the last tile's edge (O.M: 2399x2411 for a 2400x2412 JPEG), so scaling by
 * them drifts the crop by up to 1 px. No size: the same map.
 */
export function withSheetSize(sheets, url, w, h) {
  if (!(w > 0 && h > 0)) return sheets;
  const out = new Map(sheets);
  out.set(url, { w, h });
  return out;
}

const px = (n) => `${(-n === 0 ? 0 : n).toFixed(2)}px`;

/** CSS for one tile scaled to `width` px wide, or null when the cue has no tile. */
export function tileStyle(cue, sheets, width) {
  const sheet = cue?.xywh && sheets?.get(cue.url);
  if (!sheet || !cue.xywh.w) return null;
  const k = width / cue.xywh.w;
  return {
    width,
    height: Math.round(cue.xywh.h * k),
    backgroundImage: `url("${cue.url}")`,
    backgroundSize: `${px(sheet.w * k)} ${px(sheet.h * k)}`,
    backgroundPosition: `${px(-cue.xywh.x * k)} ${px(-cue.xywh.y * k)}`,
  };
}

/** Centre x of a box `box` px wide at `frac` of a bar `width` px wide, kept inside the bar. */
export function previewBox(frac, width, box) {
  const x = frac * width;
  if (width <= box) return width / 2;
  return Math.min(width - box / 2, Math.max(box / 2, x));
}

/** Our route for the row's VTT, or null when the row has none. */
export function thumbsVttUrl(source) {
  const vtt = source?.thumbnails?.vtt;
  if (typeof vtt !== 'string' || !/^https:\/\//i.test(vtt)) return null;
  return `/api/thumbs/vtt?u=${encodeURIComponent(vtt)}`;
}

/** The row field as the server sends it, or null. */
export function rowThumbnails(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.vtt !== 'string' || !/^https:\/\//i.test(raw.vtt)) return null;
  return { vtt: raw.vtt, ...(typeof raw.sprite === 'string' ? { sprite: raw.sprite } : {}) };
}
