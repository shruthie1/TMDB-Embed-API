'use strict';
// Part B helper (not a part): the files of one answer item, built without a read.
// `fields.files`: a list of entries with their own url, else one url of the item; quality, codec drops,
// gated answers and the answer's subtitle list. Pure: the part gives the item and the values.

const { dropCodecs, filesOfAnswer, gateOf } = require('./rowsPick');
const { qualityFrom, liftAuto, entryNumberTier } = require('./rowsQuality');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const at = (o, path) => String(path).split('.').reduce((v, k) => (v !== null && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined), o);
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}(\.[A-Za-z0-9_]{1,40}){0,3}$/;
const FILE_TEXT = ['path', 'url', 'else', 'quality', 'codec', 'description', 'rank', 'height', 'size'];

/** Problems of a `fields.files` value, as [path, text] pairs. `readers`: the quality reader names. */
function filesProblems(f, readers) {
    if (!isObj(f)) return [['', '{ path, url, else, quality, codec, description, rank, height, size, qualityFrom, qualityDefault, audioEntry, plainRow }']];
    const out = [];
    for (const k of Object.keys(f)) if (![...FILE_TEXT, 'qualityFrom', 'qualityDefault', 'audioEntry', 'plainRow'].includes(k)) out.push([`.${k}`, 'unknown field']);
    // audioEntry false: a file row lists no audio entry (its languages carry the language).
    if (f.audioEntry !== undefined && f.audioEntry !== false) out.push(['.audioEntry', 'false (file rows list no audio entry)']);
    if (f.plainRow !== undefined && typeof f.plainRow !== 'boolean') out.push(['.plainRow', 'true or false']);
    for (const k of FILE_TEXT) if (f[k] !== undefined && !(typeof f[k] === 'string' && NAME.test(f[k]))) out.push([`.${k}`, 'a field path']);
    if (typeof f.path !== 'string') out.push(['.path', 'a field path']);
    if (f.qualityFrom !== undefined && !(Array.isArray(f.qualityFrom) && f.qualityFrom.length && f.qualityFrom.every((n) => readers.includes(n)))) out.push(['.qualityFrom', `list of ${readers.join(', ')}`]);
    const d = f.qualityDefault;
    if (d !== undefined && !(typeof d === 'string' && d.length <= 12) && !(isObj(d) && Object.keys(d).join() === 'value' && NAME.test(String(d.value)))) {
        out.push(['.qualityDefault', 'a label, or { value: <value name> } read as an entry number']);
    }
    return out;
}

/** The default label: a text, or a value read as an entry number (1 to 4), else `<value>p`. */
function defaultLabel(rule, values) {
    const d = rule.qualityDefault;
    if (isObj(d)) {
        const v = values ? values[d.value] : undefined;
        if (v === undefined || v === null || v === '') return 'Auto';
        return entryNumberTier(v) || `${v}p`;
    }
    return d || 'Auto';
}

/**
 * The files of one answer item. `inlineUrl`: the route url when the item's own playlist text is served
 * (then the one url plays as 'Auto'; `autoSingle` too: the item stated playlist text, served or not).
 * `dropRule`: pick.dropCodecs or null.
 * Returns { files: [{ url, quality, codec, entry, size? }], dropped } (size only with `rule.size`).
 */
function filesOf(item, rule, { values = {}, inlineUrl = null, autoSingle = false, dropRule = null } = {}) {
    const entries = Array.isArray(at(item, rule.path)) ? at(item, rule.path) : [];
    const urlName = rule.url || 'url';
    const fallback = defaultLabel(rule, values);
    const readOf = (e, url) => ({ listed: rule.quality ? at(e, rule.quality) : undefined, description: rule.description ? at(e, rule.description) : undefined,
        entryNumber: rule.rank ? at(e, rule.rank) : undefined, url });
    const qualityOfEntry = (e, url) => {
        const raw = rule.quality ? at(e, rule.quality) : undefined;
        const listed = raw === undefined || raw === null || raw === '' ? null : String(raw);
        return rule.qualityFrom ? qualityFrom(rule.qualityFrom, readOf(e, url), listed || fallback) : listed || 'Auto';
    };
    const own = filesOfAnswer(entries.filter(isObj).map((e) => ({ ...e, url: at(e, urlName) })), null, (e) => (rule.rank ? Number(at(e, rule.rank)) || 0 : 0));
    const elseUrl = inlineUrl || (rule.else ? at(item, rule.else) : null);
    const singleQuality = inlineUrl || autoSingle ? 'Auto' : rule.qualityFrom ? qualityFrom(rule.qualityFrom, readOf(item, elseUrl), fallback) : fallback;
    const sizeOf = (o) => (rule.size ? { size: at(o, rule.size) } : {});
    const single = { url: typeof elseUrl === 'string' && elseUrl ? elseUrl : null, quality: singleQuality, codec: null, entry: null, ...sizeOf(item) };
    // A listed entry plays its own url; the item's one url plays only when no entry has a url.
    const listed = own.map(({ entry, url }) => ({ url, quality: qualityOfEntry(entry, url), codec: rule.codec ? at(entry, rule.codec) : null, entry, ...sizeOf(entry) }));
    let files;
    let dropped = 0;
    if (dropRule) {
        const path = dropRule.path || 'codec';
        const r = dropCodecs(listed.map((f) => ({ ...f, [path]: f.codec })), single, dropRule);
        dropped = r.dropped;
        files = r.files.map((f) => listed.find((x) => x.url === f.url && x.quality === f.quality) || { ...single, url: f.url, quality: f.quality });
    } else files = listed.length ? listed : [single];
    files = files.filter((f) => f.url);
    const height = rule.height ? Number(at(item, rule.height)) : 0;
    if (files.length === 1) files = liftAuto(files, height);
    return { files, dropped };
}

/** A size in bytes as a title shows it: `1.50 GB` above 10^9, else `700 MB`; no positive number = `Unknown`. */
function sizeText(bytes) {
    if (typeof bytes !== 'number' || !(bytes > 0)) return 'Unknown';
    return bytes > 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(0)} MB`;
}

/** pick.gated: the first gate reason of an answer item, or null. */
function gateReason(item, rule) {
    return rule ? gateOf(item, rule) : null;
}

module.exports = { filesOf, filesProblems, defaultLabel, gateReason, sizeText, at };
