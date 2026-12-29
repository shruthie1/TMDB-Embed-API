'use strict';
// Helpers of part C (proof, 3proof.js): the small shared pieces, each source's own tag evidence and the
// language plan, row headers, the segment check and the languages on a master row. Not a step part
// (no number in the name): 3proof.js requires it. No server is named here.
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
const { tagLabel, applyTagLabel, claimFirst } = require('./proofTags');
const { at } = require('./proofItems');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const DEAD_TEXT = /^(middle )?segment (short|html|text)\b/;
const GUESS_MS = 6 * 3600 * 1000;
const FILE_TAGS_MS = 30 * 60 * 1000;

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

module.exports = {
    refKey, log, keyOf, stateOf, isLate, statedOf, hlsRow, fileKeyOf, fileTagBook, isFileLink, startEvidence, phasePlan, latePlan, turnPlan, planEntry, fetchOf, rowHeadersOf, segmentCheck, deadCheck, audioOf, tagOf, masterText,
};
