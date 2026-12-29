'use strict';
// Part C (proof): one language plan over every answer of an ask phase, and the checks that a stream plays.
// Rules (CLAUDE.md rule 1): a wrong or lost language label is the worst fault. A slow check keeps the row and its
// audio (slow is not dead); only an error answer drops an audio track; a disguised or refused row sinks (byteCheck),
// it never vanishes; an encoder default tag (ignoreTags) never labels a row.
// Helpers beside this file: proofPlan, proofMpd, proofAudio, proofStated, proofSegment, proofGuess, proofTags,
// proofCold, proofItems; lib/media/mp4Head.js. No server is named here: hosts, codes and names come from the record.
const { knownLanguage } = require('../../../utils/streamSchema');
const hls = require('../../../lib/media/hlsManifest');
const { isMediaPlaylist } = require('./proofSegment');
const { packagerDefaults } = require('./proofTags');
const { coldFiles, startProbe, tsHeadReader, labelOf } = require('./proofCold');
const { itemLanguages, itemIds, defaultLanguage, sharedFile, at } = require('./proofItems');
const { splitValue } = require('./asksPlan');
const { itemAt, isItemPath } = require('./itemPath');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const strList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.trim());

// ---- which record keys this part holds ---------------------------------------------------------

const CLAIM_EXT = ['evidence', 'acrossAnswers', 'keepQualityTwins'];
const FILE_EXT = ['from', 'ignoreTags', 'defaultTagRule'];
const claimOn = (src) => isObj(src.languages) && isObj(src.languages.oneClaimWins) && CLAIM_EXT.some((k) => has(src.languages.oneClaimWins, k));
const statedOn = (src) => isObj(src.languages) && isObj(src.languages.stated);
const segmentOn = (src) => isObj(src.verify) && isObj(src.verify.firstSegment) && has(src.verify.firstSegment, 'on');
const fileOn = (src) => isObj(src.finish) && isObj(src.finish.fileLanguages)
    && (src.finish.fileLanguages.probe === 'mp4' || FILE_EXT.some((k) => has(src.finish.fileLanguages, k)));

function takes(src) {
    return [claimOn(src) && 'languages.oneClaimWins', statedOn(src) && 'languages.stated',
        segmentOn(src) && 'verify.firstSegment', fileOn(src) && 'finish.fileLanguages'].filter(Boolean);
}

// ---- checks -----------------------------------------------------------------------------------

function onlyKeys(c, path, obj, allowed) {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) c.err(`${path}.${k}`, `unknown field (${allowed.join(', ')})`);
}

function checkClaim(o, c) {
    const p = 'source.languages.oneClaimWins';
    onlyKeys(c, p, o, ['language', ...CLAIM_EXT]);
    if (typeof o.language !== 'string' || !knownLanguage(o.language)) c.err(`${p}.language`, 'a known language name or code, like Telugu or te');
    if (has(o, 'acrossAnswers') && o.acrossAnswers !== true) c.err(`${p}.acrossAnswers`, 'true');
    if (has(o, 'keepQualityTwins') && o.keepQualityTwins !== 'file') c.err(`${p}.keepQualityTwins`, "'file'");
    if (!has(o, 'evidence')) return;
    const e = o.evidence;
    if (!isObj(e)) return c.err(`${p}.evidence`, 'an object { mpd, mp4Head, timeoutMs }');
    onlyKeys(c, `${p}.evidence`, e, ['mpd', 'mp4Head', 'timeoutMs', 'lateHeaderMs']);
    if (has(e, 'timeoutMs') && !intIn(e.timeoutMs, 100, 15000)) c.err(`${p}.evidence.timeoutMs`, 'whole milliseconds 100 to 15000');
    // lateHeaderMs: the device reads a file header on to this time and re-plans the rows it gave (PhasedRun.replanLate).
    // This server waits for evidence by timeoutMs and has no late pass yet (app risk 1 gap, 2026-12-29).
    if (has(e, 'lateHeaderMs') && (!intIn(e.lateHeaderMs, (Number.isInteger(e.timeoutMs) ? e.timeoutMs : 2500) + 1, 60000) || e.mp4Head !== true)) {
        c.err(`${p}.evidence.lateHeaderMs`, 'whole milliseconds above timeoutMs, at most 60000, only with mp4Head true');
    }
    if (has(e, 'mp4Head') && typeof e.mp4Head !== 'boolean') c.err(`${p}.evidence.mp4Head`, 'true or false');
    if (has(e, 'mpd')) {
        const m = e.mpd;
        if (!isObj(m) || typeof m.host !== 'string' || !/^[a-z0-9.-]+$/i.test(m.host)) c.err(`${p}.evidence.mpd.host`, 'a host name');
        if (!isObj(m) || !strList(m.signParams)) c.err(`${p}.evidence.mpd.signParams`, 'a list of query names');
        if (isObj(m)) onlyKeys(c, `${p}.evidence.mpd`, m, ['host', 'signParams', 'codes']);
    }
    const codes = codesOf(o);
    if (!Object.keys(codes).length || Object.values(codes).some((v) => !knownLanguage(v))) c.err(`${p}.evidence.mpd.codes`, 'an object { code: known language }');
}

function checkSegment(v, c) {
    const p = 'source.verify.firstSegment';
    onlyKeys(c, p, v, ['on', 'disguised', 'refused', 'short', 'page', 'hostGuess', 'tracks', 'timeoutMs', 'fresh']);
    if (has(v, 'fresh') && typeof v.fresh !== 'boolean') c.err(`${p}.fresh`, 'true or false');
    if (!Array.isArray(v.on) || !v.on.length || v.on.some((x) => !['master', 'file'].includes(x))) c.err(`${p}.on`, "a list of 'master', 'file'");
    for (const k of ['disguised', 'refused']) if (has(v, k) && v[k] !== 'mark') c.err(`${p}.${k}`, "'mark' (sinks, never dropped)");
    for (const k of ['short', 'page']) if (has(v, k) && !['mark', 'nextSource'].includes(v[k])) c.err(`${p}.${k}`, "one of 'mark', 'nextSource'");
    if (has(v, 'tracks') && typeof v.tracks !== 'boolean') c.err(`${p}.tracks`, 'true or false');
    if (has(v, 'timeoutMs') && !intIn(v.timeoutMs, 100, 15000)) c.err(`${p}.timeoutMs`, 'whole milliseconds 100 to 15000');
    if (has(v, 'hostGuess') && !(isObj(v.hostGuess) && intIn(v.hostGuess.cacheMs, 1000, 7 * 86400000))) c.err(`${p}.hostGuess.cacheMs`, 'whole milliseconds 1000 to 7 days');
}

function checkFile(f, c) {
    const p = 'source.finish.fileLanguages';
    onlyKeys(c, p, f, ['probe', 'when', 'from', 'ignoreTags', 'defaultTagRule']);
    if (!['ts', 'mp4'].includes(f.probe)) c.err(`${p}.probe`, "one of 'ts', 'mp4'");
    if (has(f, 'from') && !['firstSegment', 'file'].includes(f.from)) c.err(`${p}.from`, "one of 'firstSegment', 'file'");
    if (has(f, 'when') && !['now', 'later', 'cachedNowElseLater'].includes(f.when)) c.err(`${p}.when`, "one of 'now', 'later', 'cachedNowElseLater'");
    if (has(f, 'ignoreTags') && (!strList(f.ignoreTags) || f.ignoreTags.some((x) => !knownLanguage(x)))) c.err(`${p}.ignoreTags`, 'a list of known languages');
    if (has(f, 'defaultTagRule') && f.defaultTagRule !== true) c.err(`${p}.defaultTagRule`, 'true');
    if (f.from === 'firstSegment' && f.probe !== 'ts') c.err(`${p}.from`, "'firstSegment' reads TS tags: probe 'ts'");
}

function checkKeys(src, c) {
    const L = src.languages || {};
    if (claimOn(src)) checkClaim(L.oneClaimWins, c);
    if (statedOn(src)) {
        const o = L.stated;
        onlyKeys(c, 'source.languages.stated', o, ['oneRendition']);
        const r = o.oneRendition;
        if (!isObj(r)) c.err('source.languages.stated.oneRendition', 'an object { genericNames, zeroRenditions }');
        else {
            onlyKeys(c, 'source.languages.stated.oneRendition', r, ['genericNames', 'zeroRenditions']);
            try { new RegExp(r.genericNames || '^$', 'i'); } catch { c.err('source.languages.stated.oneRendition.genericNames', 'a pattern'); }
            if (has(r, 'zeroRenditions') && r.zeroRenditions !== false) c.err('source.languages.stated.oneRendition.zeroRenditions', 'false');
        }
    }
    if (has(L, 'fromItems')) {
        const f = L.fromItems;
        if (!isObj(f) || !isItemPath(f.path) || !strList(f.id) || !strList(f.label)) c.err('source.languages.fromItems', 'an object { path, id: [paths], label: [paths], defaultFlag } (path: a step may pick an item, list[field={v.<name>}])');
        else {
            onlyKeys(c, 'source.languages.fromItems', f, ['path', 'id', 'label', 'defaultFlag', 'unmarked']);
            if (has(f, 'defaultFlag') && !(typeof f.defaultFlag === 'string' && f.defaultFlag.trim())) c.err('source.languages.fromItems.defaultFlag', 'a field path, like isDefault');
            if (has(f, 'unmarked') && f.unmarked !== true) c.err('source.languages.fromItems.unmarked', 'true (a listed label leaves languageSource unset)');
        }
    }
    const V = src.verify || {};
    if (has(V, 'audioRenditions') && !(isObj(V.audioRenditions) && intIn(V.audioRenditions.timeoutMs, 100, 15000))) c.err('source.verify.audioRenditions.timeoutMs', 'whole milliseconds 100 to 15000');
    if (segmentOn(src)) checkSegment(V.firstSegment, c);
    if (fileOn(src)) checkFile(src.finish.fileLanguages, c);
    const M = src.media || {};
    if (has(M, 'headerProfiles') && !(isObj(M.headerProfiles) && isObj(M.headerProfiles.alternate) && Object.keys(M.headerProfiles).length === 1)) {
        c.err('source.media.headerProfiles', 'an object { alternate: { header: value } }');
    }
    const F = src.fields || {};
    if (has(F, 'noReferrer') && !(isObj(F.noReferrer) && typeof F.noReferrer.path === 'string' && strList(F.noReferrer.keep))) {
        c.err('source.fields.noReferrer', 'an object { path, keep: [header names] }');
    }
}

// ---- settings ---------------------------------------------------------------------------------

function codesOf(claim) {
    const e = (claim && claim.evidence) || {};
    return isObj(e.mpd) && isObj(e.mpd.codes) ? e.mpd.codes : {};
}

function settingsOf(src) {
    const L = src.languages || {}; const V = src.verify || {}; const F = src.finish || {}; const M = src.media || {}; const Fi = src.fields || {};
    const claim = claimOn(src) ? L.oneClaimWins : null;
    const out = {
        claim: claim ? { language: knownLanguage(claim.language), twins: claim.keepQualityTwins === 'file', codes: codesOf(claim),
            mpd: claim.evidence && claim.evidence.mpd ? { host: claim.evidence.mpd.host, signParams: claim.evidence.mpd.signParams } : null,
            mp4Head: Boolean(claim.evidence && claim.evidence.mp4Head), timeoutMs: (claim.evidence && claim.evidence.timeoutMs) || 2500,
            entryQuality: isObj(Fi.fileEntries) && typeof Fi.fileEntries.quality === 'string' ? Fi.fileEntries.quality : null } : null,
        statedText: isObj(L.statedText) ? { none: (L.statedText.none || []).map((x) => String(x).toLowerCase()), subtitleWords: Boolean(L.statedText.noSubtitleWords) } : { none: [], subtitleWords: false },
        stated: statedOn(src) && isObj(L.stated.oneRendition) ? { genericNames: L.stated.oneRendition.genericNames || '^$' } : null,
        fromItems: isObj(L.fromItems) ? L.fromItems : null,
        audio: isObj(V.audioRenditions) ? { timeoutMs: V.audioRenditions.timeoutMs } : null,
        segment: segmentOn(src) ? { ...V.firstSegment, timeoutMs: V.firstSegment.timeoutMs || 5000 } : null,
        file: fileOn(src) ? { ...F.fileLanguages } : null,
        profiles: isObj(M.headerProfiles) ? M.headerProfiles : null,
        noReferrer: isObj(Fi.noReferrer) ? Fi.noReferrer : null,
    };
    return Object.values(out).some((v, i) => i !== 1 && v) ? out : null;
}

const {
    refKey, log, keyOf, stateOf, isLate, statedOf, hlsRow, fileKeyOf, fileTagBook, isFileLink, startEvidence,
    phasePlan, latePlan, turnPlan, planEntry, fetchOf, rowHeadersOf, segmentCheck, deadCheck, audioOf, tagOf,
    masterText,
} = require('./proofEvidence');

// ---- call points ------------------------------------------------------------------------------

async function askPlan(s, ctx, plan) {
    const st = stateOf(ctx);
    st.order = [...plan.list];
    const fi = ctx.settings.fromItems;
    if (fi) {
        const list = itemAt(plan.answer, fi.path, ctx.values || {});
        st.items = itemLanguages(list, fi);
        st.itemIds = itemIds(list, fi);
        st.itemDefault = fi.defaultFlag ? defaultLanguage(list, fi) : null;
    }
    return plan;
}

async function sourceDone(s, ctx, info) {
    if (info.late) return;
    const st = stateOf(ctx);
    // Arrival order: a failed source joins with no sources, so it adds no wait and no claim.
    if (!st.answers.has(info.value)) st.answers.set(info.value, info.ok ? [...info.links] : []);
    // Evidence starts here, before the phase can end on this source, so the plan never misses it.
    if (ctx.settings.claim && info.ok) for (const l of info.links) startEvidence(s, ctx, l, isFileLink(l, null));
}

async function onReply(s, ctx, reply) {
    const nr = ctx.settings.noReferrer;
    if (!nr || reply.status < 200 || reply.status > 299) return null;
    let root = null;
    try { root = JSON.parse(reply.text); } catch { return null; }
    if (at(root, nr.path) === true) stateOf(ctx).noRef.set(refKey(s, ctx), true);
    return null;
}

// noReferrer: the answer said its links refuse a Referer. found.headers (P0b C1) gives the engine the kept headers,
// so its own head read, master read, length reads, byte check and the rows send no other header.
function keptHeaders(s, ctx) {
    const nr = ctx.settings.noReferrer;
    if (!nr || !stateOf(ctx).noRef.get(refKey(s, ctx))) return null;
    // C5: the engine's filled page set for this source (askEach.playbackHeaders, else playbackHeaders).
    const page = ctx.pageHeaders();
    const kept = Object.fromEntries(Object.entries(page).filter(([k, v]) => v && nr.keep.some((x) => x.toLowerCase() === k.toLowerCase())));
    if (Object.keys(kept).length) return kept;
    log(s, `noReferrer for ${s.title.tmdbId}: no kept header in the page set, the engine reads stay as they are`);
    return null;
}

async function onAnswer(s, ctx, found) {
    const kept = keptHeaders(s, ctx);
    if (kept) found.headers = kept;
    const c = ctx.settings.claim;
    if (!c) return found;
    const st = stateOf(ctx);
    st.files = st.files || new Set();
    for (const l of found.links) if (isFileLink(l, found)) st.files.add(keyOf(l));
    const late = isLate(ctx);
    // A source with no phase (one source) or a late one is not in the answers yet.
    if (!ctx.phase && ctx.value == null) st.answers.set(`one${st.answers.size}`, [...found.links]);
    for (const l of found.links) startEvidence(s, ctx, l, st.files.has(keyOf(l)));
    let plan;
    if (late) plan = latePlan(s, ctx, found.links);
    else if (ctx.phase && !ctx.phase.parallel) plan = turnPlan(s, ctx);
    else plan = phasePlan(s, ctx);
    for (const l of found.links) l.planWait = plan.then((p) => planEntry(p, l, st.lengths));
    return found;
}

async function masterRead(s, ctx, m) {
    const st = stateOf(ctx);
    const row = m.row;
    st.mastered.add(row.url);
    row.headers = rowHeadersOf(s, ctx, row.headers, row.url);
    const seg = ctx.settings.segment;
    const segRead = seg && seg.on.includes('master') ? segmentCheck(s, ctx, row, m.text) : Promise.resolve(null);
    await audioOf(s, ctx, row, m.text, m.link);
    const v = await segRead;
    tagOf(s, ctx, row, m.link, v);
    if (ctx.settings.file && ctx.settings.file.defaultTagRule) tsTagsOf(s, ctx, row, m);
    return row;
}

// C20: the language the items name for this asked value (an item id, or an id crossed with a second list). A value
// no item names (the fallback ask) takes the default item's language, only with fromItems.defaultFlag.
function itemLabel(st, value) {
    if (!st.items || value == null) return null;
    const [id] = splitValue(value);
    for (const k of [String(value), id]) if (st.items.has(k)) return st.items.get(k);
    return st.itemIds.has(String(value)) || st.itemIds.has(id) ? null : st.itemDefault;
}

// C: a media playlist row's own TS tags, kept per title for the packager default rule (finishRows).
function tsTagsOf(s, ctx, row, m) {
    if (row.levels && row.levels.length) return;
    const st = stateOf(ctx);
    const listed = st.items ? itemLabel(st, ctx.value) : statedOf(ctx, m.link);
    const cached = s.d.tsCached ? s.d.tsCached(m.text, m.url) : undefined;
    st.tags.set(row.url, { listed: listed ? [listed] : [], text: m.text, url: m.url, headers: row.headers, tags: cached === undefined ? undefined : (cached && cached.languages) || null });
}

// C21 on file rows: a media playlist row built without a master read joins the packager default rule. Its tags
// come from the kept file tags now, else its playlist and first segment are read later (coldTsTags).
function fileTsTagsOf(ctx, row, listed) {
    const st = stateOf(ctx);
    if (st.tags.has(row.url)) return;
    const kept = ctx.trial ? undefined : fileTagBook(ctx).get(fileKeyOf(row.url));
    st.tags.set(row.url, { listed: listed ? [listed] : [], text: null, url: row.url, headers: row.headers, tags: kept, book: ctx.trial ? null : fileTagBook(ctx) });
}

// A row labelled from the items' list: languageSource 'record', or none with fromItems.unmarked.
function listedOn(ctx, row, languages) {
    row.languages = languages;
    if (ctx && ctx.settings.fromItems && ctx.settings.fromItems.unmarked === true) delete row.languageSource;
    else row.languageSource = 'record';
}

/** A file's cached mp4 tags: undefined = never probed. */
const cachedTagsOf = (s) => (u) => (s.d.cachedTags ? s.d.cachedTags(u) : require('../../../lib/media/mp4AudioProbe').cachedAudioTracks(u));

async function checkRow(s, ctx, row) {
    const st = stateOf(ctx);
    const out = { ...row };
    const label = itemLabel(st, ctx.value);
    if (label) {
        if (!st.byFile.has(out.url)) st.byFile.set(out.url, []);
        st.byFile.get(out.url).push(label);
        if (!out.languages.length) listedOn(ctx, out, [label]);
    }
    if (st.mastered.has(row.url)) {
        if (ctx.settings.segment) await deadCheck(s, ctx, out);
        return out;
    }
    out.headers = rowHeadersOf(s, ctx, out.headers, out.url);
    const seg = ctx.settings.segment;
    // An HLS row built without a master read gets the same dead first segment check as a master row.
    if (seg && hlsRow(out)) await deadCheck(s, ctx, out);
    if (seg && seg.on.includes('file')) await fileCheckOnce(s, ctx, st, out);
    const f = ctx.settings.file;
    if (f && f.defaultTagRule && hlsRow(out)) fileTsTagsOf(ctx, out, label || out.languages[0] || null);
    // The mp4 tag probe of a cold file starts with its source's rows, before the subtitle wait (finishRows reads it).
    if (f && f.probe === 'mp4' && !out.languages.length && !hlsRow(out) && cachedTagsOf(s)(out.url) === undefined) {
        startProbe(st.early, out.url, out.headers, s.d.probeTags);
    }
    return out;
}

// A file listed by several answers is read once per title; every row of it takes the first row's verdict.
async function fileCheckOnce(s, ctx, st, row) {
    if (!st.fileChecks) st.fileChecks = new Map();
    const first = st.fileChecks.get(row.url);
    if (!first) {
        const p = segmentCheck(s, ctx, row, null);
        st.fileChecks.set(row.url, { row, p });
        return p;
    }
    await first.p;
    if (first.row.byteCheck) row.byteCheck = { ...first.row.byteCheck };
    row.headers = { ...first.row.headers };
    return null;
}

// ---- once per title ---------------------------------------------------------------------------

// While a file of the title is still cold, a tag that contradicts its row's listed language waits: the cold files
// may show it is the packager default (one eng on Telugu, Tamil and Kannada files). The listed label stands until
// the later pass, which sees every file. A tag that agrees, or a row with nothing listed, labels now.
const contradicts = (p) => p.listed.length > 0 && !p.tags.some((t) => p.listed.includes(t));

// The listed languages a tag is checked against are the row's labels as they stand (after a shared file joined
// every item's language), else the item label kept with the tags. A file is its host and path: signed copies of
// one file are one file. (Checked with the item label alone, a Hindi tag on a file listed Tamil/Hindi/Telugu
// counted as a packager default and the file kept one item's label, e.g. Telugu.)
function applyDefaults(rows, tags, ctx) {
    const listedOf = (r) => (Array.isArray(r.languages) && r.languages.length ? [...r.languages] : tags.get(r.url).listed);
    const pairs = rows.filter((r) => tags.has(r.url) && Array.isArray(tags.get(r.url).tags)).map((r) => ({ row: r, listed: listedOf(r), file: fileKeyOf(r.url), tags: tags.get(r.url).tags }));
    const coldLeft = rows.some((r) => tags.has(r.url) && tags.get(r.url).tags === undefined);
    const defaults = packagerDefaults(pairs);
    for (const p of pairs) {
        if (defaults.has(p.row)) { if (p.listed.length) listedOn(ctx, p.row, p.listed); continue; }
        if (coldLeft && contradicts(p)) continue;
        if (p.tags.length) Object.assign(p.row, { languages: p.tags, languageSource: 'ts-pmt' });
    }
    return defaults.size;
}

async function finishRows(s, ctx, rows) {
    const st = stateOf(ctx);
    // A file several items gave names every item's language (C29).
    if (st.byFile.size) {
        const joined = sharedFile(st.byFile, st.items ? [...st.items.values()] : []);
        for (const r of rows) if (joined.has(r.url) && joined.get(r.url).length > 1) listedOn(ctx, r, joined.get(r.url));
    }
    const f = ctx.settings.file;
    if (f && f.defaultTagRule && st.tags.size) {
        const n = applyDefaults(rows, st.tags, ctx);
        if (n) log(s, `${n} file tag(s) are the packager default, listed languages kept`);
        const cold = rows.filter((r) => st.tags.has(r.url) && st.tags.get(r.url).tags === undefined);
        // On a host that finishes tags in the call (lib/media/tagHost), the read is waited for here.
        if (cold.length && s.d.later) await require('../../../lib/media/tagHost').awaitInCall(s, s.d.later(s.rec.id, s.title.tmdbId, () => coldTsTags(s, st, rows, cold, ctx)));
    }
    if (f && f.probe === 'mp4') {
        // The mp4 tag probe reads files only: an HLS row has no mp4 tags.
        const files = rows.filter((r) => !st.mastered.has(r.url) && !r.languages.length && !hlsRow(r));
        let pending = null;
        const n = coldFiles(files, { cached: cachedTagsOf(s),
            probe: s.d.probeTags, later: (work) => { pending = s.d.later(s.rec.id, s.title.tmdbId, work); return pending; }, shape: shapeTracks, early: st.early });
        if (n) log(s, `${n} cold file(s): tags probed in the background`);
        // Every mp4 file row (cold or read early): a JS read that ended unknown marks the row for the fallback host.
        const tagHost = require('../../../lib/media/tagHost');
        const waited = pending ? await tagHost.awaitInCall(s, pending) : null;
        tagHost.markUnread(s, files.map((row) => ({ row, url: row.url })), waited);
    }
    return rows;
}

// C21, C34: cold media playlist rows: each first segment's TS tags read in the background through deps.fetch, then
// the packager default rule over every file of the title (cached and new). Gives every row whose label changed, so
// the overlay (lib/media/languagesLater) also corrects a row labelled at answer time. An unreadable file: no verdict.
async function coldTsTags(s, st, rows, cold, ctx) {
    const ts = require('../../../lib/media/tsLanguages');
    const before = new Map(rows.map((r) => [r, labelOf(r)]));
    const fetchHeadFn = tsHeadReader(fetchOf(s), ts.HEAD_BYTES);
    // One read per file: urls that differ only in their query (signed copies of one file) share the read.
    const reads = new Map();
    const readOnce = (e) => {
        const key = fileKeyOf(e.url);
        if (!reads.has(key)) reads.set(key, (async () => {
            const text = e.text != null ? e.text : await playlistOf(s, e).catch(() => null);
            return text ? ts.probeSegmentLanguages(text, e.url, e.headers || {}, { fetchHeadFn }).catch(() => null) : null;
        })());
        return reads.get(key);
    };
    await Promise.all(cold.map(async (r) => {
        const e = st.tags.get(r.url);
        const got = await readOnce(e);
        e.tags = (got && got.languages) || null;
        if (e.book && got) e.book.set(fileKeyOf(e.url), e.tags);
    }));
    applyDefaults(rows, st.tags, ctx);
    const changed = rows.filter((r) => before.get(r) !== labelOf(r));
    if (changed.length) log(s, `file tags read later for ${s.title.tmdbId}: ${changed.length} row(s) relabelled`);
    return changed;
}

// A file row's media playlist, read once through deps.fetch (5 s); its stated length is noted. null when not one.
async function playlistOf(s, e) {
    const r = await fetchOf(s)(e.url, { headers: e.headers || {}, signal: AbortSignal.timeout(5000) });
    if (r.status !== 200) { if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); return null; }
    const text = await r.text();
    if (!isMediaPlaylist(text)) return null;
    if (/^#EXT-X-ENDLIST\s*$/m.test(text)) require('../../../lib/media/rowLength').note(e.url, hls.parseDuration(text));
    return text;
}

function shapeTracks(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const audio = tracks.map((t) => ({ ...t, language: (t.language && knownLanguage(t.language)) || t.language || null }));
    return { audio, languages: [...new Set(audio.map((t) => t.language).filter(Boolean))] };
}

module.exports = {
    name: 'proof',
    owns: ['languages.oneClaimWins.evidence', 'languages.oneClaimWins.acrossAnswers', 'languages.oneClaimWins.keepQualityTwins',
        'languages.fromItems', 'verify.audioRenditions', 'verify.firstSegment.on', 'verify.firstSegment.disguised',
        'verify.firstSegment.hostGuess', 'verify.firstSegment.tracks', 'verify.firstSegment.fresh', 'finish.fileLanguages.from', 'finish.fileLanguages.ignoreTags',
        'finish.fileLanguages.defaultTagRule', 'media.headerProfiles', 'fields.noReferrer'],
    takes,
    checkKeys,
    settingsOf,
    steps: { askPlan, sourceDone, onReply, onAnswer, masterText, masterRead, checkRow, finishRows },
    _test: { phasePlan, isLate, rowHeadersOf, shapeTracks },
};
