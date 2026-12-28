'use strict';
// Part B helper (not a part): a row's quality label from an ordered list of
// readers (`fields.quality.from`), then a default. Pure. Each reader returns a
// label or null; the first label wins.

const { heightToTier } = require('../../../lib/media/hlsManifest');

const LISTED_TIER = /\b(2160|1440|1080|720|480|360)p\b/i;
const KNOWN_HEIGHTS = new Set([240, 360, 480, 540, 576, 720, 1080, 1440, 2160]);
const ENTRY_NUMBER = Object.freeze({ 1: '480p', 2: '720p', 3: '1080p', 4: '4K' });

const knownHeight = (v) => { const n = Number(v); return Number.isFinite(n) && KNOWN_HEIGHTS.has(n); };

/** Width first: 1920x800 is a letterboxed 1080p encode; height alone would say 720p. */
function widthFirstTier(level) {
    const w = Number(level && level.width) || 0;
    const h = Number(level && level.height) || 0;
    if (w >= 3200 || h >= 2000) return '2160p';
    if (w >= 2400 || h >= 1400) return '1440p';
    if (w >= 1800 || h >= 1000) return '1080p';
    if (w >= 1200 || h >= 700) return '720p';
    if (w >= 800 || h >= 460) return '480p';
    if (w > 0 || h > 0) return '360p';
    return null;
}

/** The tier word in the listed quality text, as written ("1080p"). */
function listedTier(text) {
    const m = LISTED_TIER.exec(String(text || ''));
    return m ? m[0] : null;
}

/** The listed height as a number, 0 when the text names none. */
function listedHeight(text) {
    const m = LISTED_TIER.exec(String(text || ''));
    return m ? Number(m[1]) : 0;
}

/** A stated pixel height snapped to the nearest tier. */
function heightTier(height) {
    return heightToTier(height);
}

/** A description such as "FHD 1080p" or "4K". */
function descriptionTier(text) {
    if (!text) return null;
    const s = String(text);
    const m = /(?:SD|HD|FHD|UHD|4K)?\s*(\d{3,4})\s*p?/i.exec(s.trim());
    if (m && knownHeight(m[1])) return `${m[1]}p`;
    return /4k|uhd/i.test(s) ? '4K' : null;
}

/** A height folder before the file name (".../480/index.m3u8"). */
function pathHeightTier(url) {
    if (!url) return null;
    const m = /\/(\d{3,4})\/[^/]*$/.exec(String(url).split('?')[0]);
    return m && knownHeight(m[1]) ? `${m[1]}p` : null;
}

/** An entry's resolution number (1 to 4). */
function entryNumberTier(n) {
    return ENTRY_NUMBER[Number(n)] || null;
}

/** The first known height token in the url ("_720_", "-1080p."). */
function urlTokenTier(url) {
    if (!url) return null;
    const tokens = String(url).match(/[^/a-z](?:(\d{3,4})\s*p?)[^a-z]/gi) || [];
    for (const t of tokens) {
        const m = /(\d{3,4})/i.exec(t);
        if (m && knownHeight(m[1])) return `${m[1]}p`;
    }
    return null;
}

/** Readers by name. `input`: { level, listed, height, description, url, entryNumber }. */
const READERS = Object.freeze({
    width: (i) => widthFirstTier(i.level),
    field: (i) => listedTier(i.listed),
    listedHeight: (i) => { const h = listedHeight(i.listed); return h ? `${h}p` : null; },
    height: (i) => heightTier(i.height),
    description: (i) => descriptionTier(i.description),
    pathHeight: (i) => pathHeightTier(i.url),
    entryNumber: (i) => entryNumberTier(i.entryNumber),
    urlTokens: (i) => urlTokenTier(i.url),
});

/** The first reader of `from` that gives a label, else `fallback`. */
function qualityFrom(from, input, fallback = 'Auto') {
    const i = input || {};
    for (const name of from || []) {
        const read = READERS[name];
        if (!read) throw new Error(`rows quality: unknown reader ${name}`);
        const q = read(i);
        if (q) return q;
    }
    return fallback;
}

/** One stream listed 'Auto' with a stated height takes the height's tier. */
function liftAuto(rows, height) {
    if (rows.length !== 1 || rows[0].quality !== 'Auto' || !(Number(height) > 0)) return rows;
    return [{ ...rows[0], quality: heightTier(height) || 'Auto' }];
}

module.exports = {
    READERS, qualityFrom, liftAuto, widthFirstTier, listedTier, listedHeight, heightTier,
    descriptionTier, pathHeightTier, entryNumberTier, urlTokenTier,
};
