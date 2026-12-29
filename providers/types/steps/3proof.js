'use strict';
// Part C (proof): one language plan over every answer of an ask phase, and the checks that a stream plays.
// Rules (CLAUDE.md rule 1): a wrong or lost language label is the worst fault. A slow check keeps the row and its
// audio (slow is not dead); only an error answer drops an audio track; a disguised or refused row sinks (byteCheck),
// it never vanishes; an encoder default tag (ignoreTags) never labels a row.
// Helpers beside this file: proofPlan, proofMpd, proofAudio, proofStated, proofSegment, proofGuess, proofTags,
// proofCold, proofItems; lib/media/mp4Head.js. No server is named here: hosts, codes and names come from the record.
const { sourceKey } = require('../../../lib/providers/shared/sourceKey');
const { knownLanguage } = require('../../../utils/streamSchema');
const headerProfile = require('../../../lib/selfheal/headerProfile');
const hls = require('../../../lib/media/hlsManifest');
const { claimPlan } = require('./proofPlan');
const { mpdUrlOf, mpdTag } = require('./proofMpd');
const { mp4Head } = require('../../../lib/media/mp4Head');
const { parseMpd } = require('../../../lib/media/mpdHls');
const mpdRoute = require('../../../lib/media/routes/mpdRoute');
const { deadRenditions } = require('./proofAudio');
const { statedLanguage, renditionAudio } = require('./proofStated');
const { firstSegment, isMediaPlaylist, OK, DISGUISED } = require('./proofSegment');
const { hostGuess } = require('./proofGuess');
const { tagLabel, applyTagLabel, claimFirst, packagerDefaults } = require('./proofTags');
const { coldFiles, startProbe, tsHeadReader, labelOf } = require('./proofCold');
const { itemLanguages, itemIds, defaultLanguage, sharedFile, at } = require('./proofItems');
const { splitValue } = require('./asksPlan');
const { itemAt, isItemPath } = require('./itemPath');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const strList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.trim());
const DEAD_TEXT = /^(middle )?segment (short|html|text)\b/;
const GUESS_MS = 6 * 3600 * 1000;
const FILE_TAGS_MS = 30 * 60 * 1000;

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
    onlyKeys(c, `${p}.evidence`, e, ['mpd', 'mp4Head', 'timeoutMs']);
    if (has(e, 'timeoutMs') && !intIn(e.timeoutMs, 100, 15000)) c.err(`${p}.evidence.timeoutMs`, 'whole milliseconds 100 to 15000');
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

// The source a noReferrer answer belongs to: its ask value (the same in every call point of it), else its state.
const refKey = (s, ctx) => (ctx.value != null ? `v:${ctx.value}` : s);

// ---- small shared pieces ----------------------------------------------------------------------

const log = (s, m) => console.log(`${s.tag} ${m}`);
// Every read goes through deps.fetch (https only, the address guard on every hop). No other fetch is used.
const fetchOf = (s) => s.d.fetch;
const keyOf = (link) => (link && link.url ? sourceKey(link.url) : null);
const hostOf = (u) => { try { return new URL(u).host; } catch { return '?'; } };

function stateOf(ctx) {
    const t = ctx.title;
    if (!t.proof) t.proof = { order: [], answers: new Map(), evidence: new Map(), planP: null, mastered: new Set(), early: new Map(), guesses: new Map(), noRef: new Map(), items: null, byFile: new Map(), tags: new Map(), lengths: new Map() };
    return t.proof;
}

// Is this source's answer late: the phase ended and cut it before it answered.
function isLate(ctx) {
    const ph = ctx.phase;
    if (!ph || ctx.value == null || ph.why() === null) return false;
    const info = ph.info(ph.names.indexOf(ctx.value));
    return Boolean(info && info.cut);
}

// A check's time limit: its own, never past the title budget; a late answer has no budget left to keep.
const capOf = (ctx, ms) => (isLate(ctx) ? ms : Math.min(ms, ctx.leftMs()));

const statedOf = (ctx, link) => statedLanguage(link && link.language, ctx.settings.statedText);
const fileUrl = (u) => { try { return /\.(mp4|mkv)$/i.test(new URL(u).pathname); } catch { return false; } };
// An HLS row: its container, else its address.
const hlsRow = (row) => row.container === 'hls' || /\.m3u8(?=$|[?#])/i.test(String(row.url || ''));
const fileKeyOf = (u) => { try { const x = new URL(u); return `${x.hostname}${x.pathname}`; } catch { return String(u); } };
const fileTagBook = (ctx) => ctx.books.book('fileTags', { ttlMs: FILE_TAGS_MS, max: 2000 });
const isFileLink = (link, found) => Boolean(link && (/^(mp4|file)$/i.test(String(link.kind || '')) || (found && found.kind === 'files') || fileUrl(link.url)));

// A file entry's own quality (fields.fileEntries.quality) when the link has none (output master).
const entryQuality = (c, l) => (c.entryQuality && l && isObj(l.entry) ? at(l.entry, c.entryQuality) || null : null);

function planOpts(ctx, files) {
    const c = ctx.settings.claim;
    return { language: c.language, codes: c.codes, twins: c.twins, keyOf, statedOf: (l) => statedOf(ctx, l),
        isFile: (l) => files.has(keyOf(l)) || isFileLink(l, null), qualityOf: (l) => l.quality || entryQuality(c, l) };
}

// ---- evidence: each source's own tag, started at its answer, never holding the reads -----------

// The MPD's stated length for mpdTag (B8). B9: the route store keeps an MPD it can serve, so the route
// row needs no second read. An MPD it cannot keep still gives its length. Never throws, so the evidence result is the same as without it.
const mpdLength = (url, text) => {
    try { return mpdRoute.rememberMpd(url, text); } catch { /* not one the route serves */ }
    try { return { duration: parseMpd(text).duration }; } catch { return null; }
};

function startEvidence(s, ctx, link, file) {
    const c = ctx.settings.claim;
    const st = stateOf(ctx);
    const k = keyOf(link);
    if (!k || st.evidence.has(k)) return;
    const cap = Math.max(1, capOf(ctx, c.timeoutMs));
    // The evidence reads send the headers its row will send: the page set (noReferrer: the kept ones), the link's own on top.
    const page = typeof ctx.pageHeaders === 'function' ? ctx.pageHeaders() || {} : {};
    const headers = rowHeadersOf(s, ctx, { ...page, ...(link.headers || {}) }, link.url);
    const mpd = c.mpd ? mpdUrlOf(link.url, c.mpd) : null;
    // B8: the length the evidence read states (MPD duration, mp4 mvhd) goes on the plan; no extra request.
    const length = (sec, source) => { if (sec > 0) st.lengths.set(k, { durationSec: sec, durationSource: source }); };
    if (mpd) {
        st.evidence.set(k, mpdTag(mpd, { fetch: fetchOf(s), headers: { ...page }, timeoutMs: cap, remember: mpdLength })
            .then((m) => { if (m && m.ok) length(m.durationSec, 'mpd'); return m; }));
    } else if (c.mp4Head && file && statedOf(ctx, link) === c.language) {
        // Only a code in the table is evidence; anything else leaves no entry (no evidence, never a guess).
        st.evidence.set(k, mp4Head(link.url, { fetch: fetchOf(s), headers, timeoutMs: cap })
            .then((h) => { length(h.durationSec, 'mp4-mvhd'); return h.lang && c.codes[h.lang] ? { ok: true, lang: h.lang, header: 'file' } : null; }));
    }
}

async function evidenceNow(st) {
    const got = new Map();
    await Promise.all([...st.evidence].map(async ([k, p]) => { const v = await p; if (v) got.set(k, v); }));
    return got;
}

function logPlan(s, plan) {
    for (const [k, d] of plan.sources) {
        if (d.drop) log(s, `language claim ${k} listed ${d.listed}: ${d.reason === 'tag' ? `own tag ${d.tag || '?'} disagrees` : plan.winner ? `kept ${plan.winner}` : 'claims never listed together, none kept'}, unlabelled`);
        else if (d.language !== d.listed) log(s, `language ${k} listed ${d.listed || '-'}, tag ${d.tag || '-'} -> ${d.language}`);
    }
    log(s, `language plan claims=${plan.claims} proven=${plan.proven} fixed=${plan.fixed} fallback=${plan.fallback ? 1 : 0}${plan.why ? ` (${plan.why})` : ''}`);
}

const listsOf = (st) => [...st.answers.values()];

// The phase plan: every answer of the phase, then every source's evidence (each on its own time limit).
function phasePlan(s, ctx) {
    const st = stateOf(ctx);
    if (!st.planP) {
        st.planP = Promise.resolve(ctx.phase ? ctx.phase.ended : null).then(() => evidenceNow(st)).then((got) => {
            const plan = claimPlan(listsOf(st), got, planOpts(ctx, st.files || new Set()));
            logPlan(s, plan);
            return plan;
        });
    }
    return st.planP;
}

// A late answer: the phase plan with its sources added. With no tag proof and a claim already in the phase, a late
// claim is not stamped (the duplicate rule), never a second guess.
async function latePlan(s, ctx, links) {
    const st = stateOf(ctx);
    const base = await phasePlan(s, ctx);
    const got = await evidenceNow(st);
    const opts = planOpts(ctx, st.files || new Set());
    const plan = claimPlan([...listsOf(st), links], got, opts);
    if (plan.fallback && base.claims > 0) {
        for (const l of links) {
            const d = plan.sources.get(keyOf(l));
            const tag = got.get(keyOf(l));
            if (d && d.listed === opts.language && !d.drop && !(tag && opts.codes[tag.lang] === opts.language)) Object.assign(d, { language: null, drop: true, reason: 'duplicate' });
        }
    }
    return plan;
}

// One-after-another modes: the next source never starts while this one waits, so the plan covers the answers so far.
async function turnPlan(s, ctx) {
    const st = stateOf(ctx);
    const plan = claimPlan(listsOf(st), await evidenceNow(st), planOpts(ctx, st.files || new Set()));
    logPlan(s, plan);
    return plan;
}

const planEntry = (plan, link, lengths) => {
    const d = plan.sources.get(keyOf(link));
    // fallback: the plan had a claim with no tag proof; part B then lets an MPD's own tag win (REVIEW finding 10).
    // B8: durationSec and durationSource ('mpd' or 'mp4-mvhd') when this link's evidence read stated a length.
    const len = lengths && lengths.get(keyOf(link));
    return d ? { language: d.language, drop: d.drop, reason: d.reason, listed: d.listed, fallback: plan.fallback === true, ...(len || {}) } : null;
};

// ---- headers ----------------------------------------------------------------------------------

function altOf(ctx) {
    const p = ctx.settings.profiles;
    return p ? ctx.fillHeaders({ ...p.alternate }) : null;
}

// The headers a row's checks and player use: the answer's noReferrer keeps only the listed headers; a learned
// header profile for the host (lib/selfheal/headerProfile) starts with the set that worked.
function rowHeadersOf(s, ctx, headers, url = null) {
    let h = { ...(headers || {}) };
    const nr = ctx.settings.noReferrer;
    if (nr && stateOf(ctx).noRef.get(refKey(s, ctx))) h = Object.fromEntries(Object.entries(h).filter(([k]) => nr.keep.some((x) => x.toLowerCase() === k.toLowerCase())));
    const alt = altOf(ctx);
    if (alt && url && !ctx.trial) h = headerProfile.headerBook().apply(url, h, alt);
    return h;
}

// ---- the segment check ------------------------------------------------------------------------

function guessOf(s, ctx, url, check) {
    const g = ctx.settings.segment.hostGuess;
    if (!g) return null;
    const book = ctx.books.book('hostGuess', { ttlMs: g.cacheMs || GUESS_MS, max: 500 });
    return hostGuess(book, stateOf(ctx).guesses, url, check, (m) => log(s, m));
}

const mark = (row, reason) => { row.byteCheck = { ok: false, reason }; };

// The first segment read of a master starts when its text is in hand (masterText), not after the language plan:
// a phase that ends late must not leave the read no time. segmentCheck takes it when the row's headers are the same.
function masterText(s, ctx, m) {
    const seg = ctx.settings.segment;
    if (!seg || !seg.on.includes('master') || m.text == null) return;
    const st = stateOf(ctx);
    if (!st.segEarly) st.segEarly = new Map();
    if (st.segEarly.has(m.url)) return;
    const cap = capOf(ctx, seg.timeoutMs);
    if (cap <= 0) return;
    const headers = rowHeadersOf(s, ctx, m.headers, m.url);
    const tracks = Boolean(seg.tracks || (ctx.settings.file && ctx.settings.file.from === 'firstSegment'));
    const read = firstSegment({ text: m.text, url: m.url, headers: headers || {}, altHeaders: altOf(ctx), capMs: cap, fetch: fetchOf(s), tracks,
        ...(ctx.trial ? { book: headerProfile.createHeaderBook() } : {}) });
    st.segEarly.set(m.url, { headers: JSON.stringify(headers || {}), read });
}

function takeEarly(ctx, row) {
    const st = stateOf(ctx);
    const e = st.segEarly && st.segEarly.get(row.url);
    if (!e) return null;
    st.segEarly.delete(row.url);
    return e.headers === JSON.stringify(row.headers || {}) ? e.read : null;
}

// One read of the first segment (master) or the first bytes (file); its verdict marks the row, never drops it.
async function segmentCheck(s, ctx, row, text) {
    const seg = ctx.settings.segment;
    const cap = capOf(ctx, seg.timeoutMs);
    const tracks = Boolean(seg.tracks || (ctx.settings.file && ctx.settings.file.from === 'firstSegment'));
    const early = text != null ? takeEarly(ctx, row) : null;
    if (!early && cap <= 0) { log(s, `first segment unchecked for ${s.title.tmdbId}: no time left (${hostOf(row.url)}), row unmarked`); return null; }
    const read = early || firstSegment({ text, url: row.url, headers: row.headers || {}, altHeaders: altOf(ctx), capMs: cap, fetch: fetchOf(s), tracks,
        ...(ctx.trial ? { book: headerProfile.createHeaderBook() } : {}) });
    const top = text != null ? (hls.parseLevels(text, row.url)[0] || {}).url : null;
    const guess = top ? guessOf(s, ctx, top, () => read.then((v) => (v.verdict === DISGUISED ? true : v.verdict === OK ? false : null))) : null;
    if (guess === true && seg.disguised === 'mark') { mark(row, 'disguised'); log(s, `segments disguised on ${hostOf(top)} (host guess), row sinks`); }
    const v = await read;
    if (v.headers) { row.headers = v.headers; log(s, `header-heal ${hostOf(row.url)} for ${s.title.tmdbId}: row headers now ${v.profile}`); }
    if (v.verdict === OK) row.byteCheck = { ok: true };
    else if (v.verdict === DISGUISED && seg.disguised === 'mark') { mark(row, 'disguised'); log(s, `segments disguised as images (${hostOf(row.url)}), row sinks`); }
    else if (typeof v.verdict === 'number' && seg.refused === 'mark') { mark(row, `segment http ${v.verdict}`); log(s, `first bytes refused: http ${v.verdict} (${hostOf(row.url)}), row sinks`); }
    else if (v.verdict === undefined) log(s, `first segment unchecked for ${s.title.tmdbId}: no answer in ${cap}ms (${hostOf(row.url)}), row unmarked`);
    return v;
}

// short/page 'nextSource': a dead first segment (short, html, text) fails this source, so the next one is asked.
async function deadCheck(s, ctx, row) {
    const seg = ctx.settings.segment;
    if (!['short', 'page'].some((k) => seg[k])) return;
    // fresh: one new read per call, never a verdict an earlier call kept.
    const o = seg.fresh === true ? { fresh: true } : undefined;
    const v = await Promise.resolve().then(() => s.d.verifyBytes({ url: row.url, headers: row.headers || {}, container: 'hls', provider: s.rec.id }, o)).catch(() => null);
    if (!v || v.ok !== false || !DEAD_TEXT.test(String(v.reason || ''))) return;
    const kind = /short/.test(v.reason) ? 'short' : 'page';
    if (seg[kind] === 'nextSource') throw Object.assign(new Error(`${s.label}: dead segments (${v.reason}); source dropped, next source asked`), { deadSegment: true });
    if (seg[kind] === 'mark') mark(row, v.reason);
}

// ---- languages on a master row ----------------------------------------------------------------

const planLanguage = (ctx, link) => (link.plan ? (link.plan.drop ? null : knownLanguage(link.plan.language)) : statedOf(ctx, link));

// uris: the rendition address of each audio entry, so an entry joins the master's own entry for that rendition
// (a dropped rendition must not shift the others onto the wrong address).
function setLanguages(row, audio, uris = []) {
    const c = (l) => knownLanguage(l) || l;
    const own = (i) => (uris[i] ? row.audio.find((x) => x.uri === uris[i]) : row.audio[i]) || {};
    row.audio = audio.map((a, i) => ({ ...own(i), ...a, language: a.language ? c(a.language) : null }));
    row.languages = claimFirst([...new Set(row.audio.map((a) => a.language).filter(Boolean))], { language: 'Telugu' });
    // A rendition of its own (uri) can be chosen, tagged or not (masterRow trackName 'raw', the old servers).
    if (row.audio.some((x) => x.uri)) row.selectableAudio = true;
}

async function audioOf(s, ctx, row, text, link) {
    const a = ctx.settings.audio;
    const renditions = hls.parseMedia(text, row.url, 'AUDIO');
    let dead = null;
    if (a && renditions.length) {
        dead = await deadRenditions(renditions.map((m) => m.url), { fetch: fetchOf(s), headers: row.headers || {}, timeoutMs: Math.max(1, capOf(ctx, a.timeoutMs)), log: (m) => log(s, m) });
    }
    if (ctx.settings.stated && !isMediaPlaylist(text)) {
        const kept = renditions.filter((m) => !(dead && m.url && dead.has(m.url))).map((m) => m.url || null);
        setLanguages(row, renditionAudio(text, row.url, { dead, stamp: planLanguage(ctx, link), genericNames: ctx.settings.stated.genericNames }), kept);
        row.languageSource = row.languages.length ? 'record' : row.languageSource;
    } else if (dead && dead.size) {
        const gone = new Set(renditions.filter((m) => dead.has(m.url)).map((m) => m.url));
        row.audio = row.audio.filter((x) => !(x.uri && gone.has(x.uri)));
        row.languages = row.languages.filter((l) => row.audio.some((x) => x.language === l));
    }
}

function tagOf(s, ctx, row, link, v) {
    const f = ctx.settings.file;
    if (!f || f.from !== 'firstSegment' || !v || !v.tracks) return;
    const c = ctx.settings.claim;
    const claim = link.plan && link.plan.drop ? { listed: statedOf(ctx, link), reason: link.plan.reason } : null;
    const r = tagLabel(row, v.tracks, { language: c ? c.language : 'Telugu', codes: c ? c.codes : {}, ignore: f.ignoreTags || [], claim });
    if (r && r.languages) { applyTagLabel(row, r.languages); log(s, `segment tag ${r.languages.join('/')} labels an untagged ${row.quality || ''} row`); }
    else if (r && r.why) log(s, `segment tag left off: ${r.why}`);
}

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
