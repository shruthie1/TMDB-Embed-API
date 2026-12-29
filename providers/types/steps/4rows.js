'use strict';
// Part B of the shared engine (moves/w4-design/INTERFACE.md section 6): what a row carries.
// Small rules, each opt-in by one record key. Helpers beside this file (rows*.js) hold the rules;
// this file only connects them to the call points. Languages come from link.plan (part C), never here.

const { rowHeaders, withKeepAlive, HOP_BY_HOP } = require('./rowsHeaders');
const { codecFromMaster, masterSubtitleFiles, answerSubtitles, durationFrom, withDuration, DURATION_SOURCES } = require('./rowsMedia');
const { probeContainer, fileUrlSuffix, containerFromUrl } = require('./rowsKind');
const { filesOf, filesProblems, gateReason, sizeText, at: atPath } = require('./rowsAnswer');
const { sameFileKey, groupSameFile } = require('./rowsPick');
const { qualityFrom, listedHeight, READERS, widthFirstTier } = require('./rowsQuality');
const { rowTextProblems, usesFilm, filmOf, withText } = require('./rowsText');
const { mpdUrlOf } = require('./proofMpd');
const mpdRoute = require('../../../lib/media/routes/mpdRoute');
const inlineRoute = require('../../../lib/media/routes/inlineRoute');
const tagged = require('../../../lib/media/masterRow');
const hls = require('../../../lib/media/hlsManifest');
const { knownLanguage } = require('../../../utils/streamSchema');
const { createDropAccount, attach, record: recordDrops } = require('../../../lib/selfheal/dropAccount');
// jsonSourceBlocks is required when used: it loads the step registry, which loads this part.
const hostOf = (s) => require('../jsonSourceBlocks').hostOf(s);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const at = (o, ...names) => names.reduce((v, n) => (isObj(v) ? v[n] : undefined), o);
const DURATION_EVIDENCE = ['mp4Head', 'mpd', 'mediaPlaylist'];
const PROBE_FALLBACKS = ['mp4', 'mkv', 'hls'];
const KIND_WORD = /^[a-z0-9]{1,10}$/;
// The length the plan's own evidence read (part C), by its source name, as a durationFrom evidence name.
const PLAN_EVIDENCE = Object.fromEntries(Object.entries(DURATION_SOURCES).filter(([n]) => n !== 'mediaPlaylist').map(([n, src]) => [src, n]));
// One container probe per source (old: one per answer), and whether that answer listed files.
const sourceProbes = new WeakMap();

const GATE_KEYS = ['flags', 'urlPattern', 'urls', 'notListedWhenAll', 'noUrl'];
const NAME_PATH = /^[A-Za-z_][A-Za-z0-9_]{0,39}(\.[A-Za-z0-9_]{1,40}){0,3}$/;
const URL_PATH = /^[A-Za-z0-9_]+(\[\]\.[A-Za-z0-9_]+)?$/;

/**
 * media.route: `{ mpdToHls: true | { fallbackOwnTag: { <mpd code>: <language> }, fromEvidence: true } }` or `{ inlinePlaylist: { path, names } }`.
 * fromEvidence: a master link whose MPD the proof evidence read (languages.oneClaimWins.evidence.mpd) plays from that MPD.
 */
function routeOf(route) {
    if (!isObj(route)) return { mpdToHls: false, ownTags: null, fromEvidence: false, inline: null };
    const m = route.mpdToHls;
    return { mpdToHls: m === true || isObj(m), ownTags: isObj(m) ? m.fallbackOwnTag || null : null, fromEvidence: isObj(m) && m.fromEvidence === true,
        inline: isObj(route.inlinePlaylist) ? route.inlinePlaylist : null };
}

function settingsOf(source) {
    const playback = isObj(source.playback) ? source.playback : null;
    const route = routeOf(at(source, 'media', 'route'));
    const probe = at(source, 'media', 'containerProbe');
    const fs = at(source, 'finish', 'subtitles');
    const s = {
        playback,
        mpdToHls: route.mpdToHls,
        ownTags: route.ownTags || null,
        evidenceMpd: route.fromEvidence ? at(source, 'languages', 'oneClaimWins', 'evidence', 'mpd') || null : null,
        inline: route.inline,
        rowText: at(source, 'fields', 'rowText') || null,
        variant: variantOf(source),
        bare: at(source, 'fields', 'bareRows') === true,
        codecPattern: at(source, 'fields', 'codecPattern') || null,
        durationFrom: at(source, 'fields', 'durationFrom') || null,
        qualityFrom: at(source, 'fields', 'qualityFrom') || null,
        files: at(source, 'fields', 'files') || null,
        fileEntries: at(source, 'fields', 'fileEntries') || null,
        answerSubs: at(source, 'fields', 'subtitles') || null,
        subtitleFiles: at(source, 'subtitles', 'fromMasterFiles') || null,
        sameFile: at(source, 'pick', 'sameFile') || null,
        dropCodecs: at(source, 'pick', 'dropCodecs') || null,
        gated: at(source, 'pick', 'gated') || null,
        otherKinds: at(source, 'pick', 'countOtherKinds') || null,
        subsWhen: isObj(fs) && (fs.onlyWhenNone === true || fs.onAnsweringHost === true) ? { onlyWhenNone: fs.onlyWhenNone === true, onAnsweringHost: fs.onAnsweringHost === true } : null,
        probe: isObj(probe) ? { timeoutMs: probe.timeoutMs || 4000, fallback: probe.fallback || 'mp4', fallbackWhenListed: probe.fallbackWhenListed || null, urlSuffix: probe.urlSuffix === true } : null,
    };
    if (s.otherKinds) s.otherKinds = { ...s.otherKinds, list: at(source, 'fields', 'list'), kind: at(source, 'fields', 'kind'), want: String(source.fileKind || '').toLowerCase() };
    return Object.values(s).some((v) => v) ? s : null;
}

function checkRoute(route, c) {
    if (route === undefined) return;
    const keys = isObj(route) ? Object.keys(route) : [];
    const ok = keys.length === 1 && (route.mpdToHls === true || (isObj(route.mpdToHls) && checkMpdRoute(route.mpdToHls)) || (isObj(route.inlinePlaylist) && checkInline(route.inlinePlaylist)));
    if (!ok) c.err('source.media.route', '{ mpdToHls: true | { fallbackOwnTag: { code: language }, fromEvidence: true } } or { inlinePlaylist: { path, names } }');
}
const checkMpdRoute = (m) => Object.keys(m).length > 0 && Object.keys(m).every((k) => ['fallbackOwnTag', 'fromEvidence'].includes(k))
    && (m.fromEvidence === undefined || m.fromEvidence === true) && (m.fallbackOwnTag === undefined || checkOwnTags(m.fallbackOwnTag));
const checkOwnTags = (t) => isObj(t) && Object.keys(t).length > 0
    && Object.entries(t).every(([k, v]) => /^[a-z]{2,3}$/.test(k) && typeof v === 'string' && Boolean(knownLanguage(v)));
function checkInline(r) {
    if (Object.keys(r).some((k) => !['path', 'names'].includes(k)) || !(typeof r.path === 'string' && NAME_PATH.test(r.path))) return false;
    try { inlineRoute.namesRule(r.names); return true; } catch { return false; }
}

function checkGated(g, c) {
    const ok = isObj(g) && Object.keys(g).every((k) => GATE_KEYS.includes(k))
        && (g.flags === undefined || (Array.isArray(g.flags) && g.flags.every((f) => typeof f === 'string' && NAME_PATH.test(f))))
        && (g.urls === undefined || (Array.isArray(g.urls) && g.urls.every((u) => typeof u === 'string' && URL_PATH.test(u))))
        && (g.urlPattern === undefined || (typeof g.urlPattern === 'string' && g.urlPattern.length <= 120 && compiles(g.urlPattern)))
        && (g.notListedWhenAll === undefined || typeof g.notListedWhenAll === 'boolean')
        && (g.noUrl === undefined || g.noUrl === 'empty');
    if (!ok) c.err('source.pick.gated', "{ flags: [field], urlPattern, urls: [path], notListedWhenAll, noUrl: 'empty' }");
}
const compiles = (p) => { try { return Boolean(new RegExp(p)); } catch { return false; } };

function checkKeys(source, c) {
    const pb = source.playback;
    if (pb !== undefined) {
        if (!isObj(pb)) c.err('source.playback', '{ headers, keepAliveConnection }');
        else {
            for (const k of Object.keys(pb)) if (!['headers', 'keepAliveConnection'].includes(k)) c.err(`source.playback.${k}`, 'unknown field');
            if (pb.headers !== undefined && !isObj(pb.headers)) c.err('source.playback.headers', '{ name: text }');
            for (const k of Object.keys(isObj(pb.headers) ? pb.headers : {})) if (HOP_BY_HOP.test(k)) c.err(`source.playback.headers.${k}`, 'set by keepAliveConnection only');
            if (pb.keepAliveConnection !== undefined && typeof pb.keepAliveConnection !== 'boolean') c.err('source.playback.keepAliveConnection', 'true or false');
        }
    }
    checkRoute(at(source, 'media', 'route'), c);
    if (routeOf(at(source, 'media', 'route')).fromEvidence && !isObj(at(source, 'languages', 'oneClaimWins', 'evidence', 'mpd'))) {
        c.err('source.media.route.mpdToHls.fromEvidence', 'needs languages.oneClaimWins.evidence.mpd');
    }
    const rt = at(source, 'fields', 'rowText');
    if (rt !== undefined) for (const [p, text] of rowTextProblems(rt)) c.err(`source.fields.rowText${p}`, text);
    const vr = at(source, 'fields', 'variant');
    if (vr !== undefined && vr !== true && !(isObj(vr) && Object.keys(vr).join() === 'plainNamed' && NAME_PATH.test(String(vr.plainNamed)))) {
        c.err('source.fields.variant', 'true (the row carries its ask name) or { plainNamed: path }');
    } else if (isObj(vr) && !at(source, 'sources', 'askEach', 'plain')) c.err('source.fields.variant.plainNamed', 'needs sources.askEach.plain');
    const br = at(source, 'fields', 'bareRows');
    if (br !== undefined && br !== true) c.err('source.fields.bareRows', 'true or absent');
    const cp = at(source, 'fields', 'codecPattern');
    if (cp !== undefined && !(isObj(cp) && typeof cp.pattern === 'string' && (cp.codec === undefined || typeof cp.codec === 'string'))) c.err('source.fields.codecPattern', '{ pattern, codec }');
    const df = at(source, 'fields', 'durationFrom');
    if (df !== undefined && !(Array.isArray(df) && df.length && df.every((n) => DURATION_EVIDENCE.includes(n)))) c.err('source.fields.durationFrom', `list of ${DURATION_EVIDENCE.join(', ')}`);
    const qf = at(source, 'fields', 'qualityFrom');
    if (qf !== undefined && !(Array.isArray(qf) && qf.length && qf.every((n) => READERS[n]))) c.err('source.fields.qualityFrom', `list of ${Object.keys(READERS).join(', ')}`);
    const files = at(source, 'fields', 'files');
    if (files !== undefined) {
        for (const [p, text] of filesProblems(files, Object.keys(READERS))) c.err(`source.fields.files${p}`, text);
        if (source.output !== 'master') c.err('source.fields.files', "needs output 'master' (the files are built without a read)");
    }
    const fe = at(source, 'fields', 'fileEntries');
    if (fe !== undefined && !(isObj(fe) && Object.keys(fe).every((k) => ['kind', 'kinds', 'quality'].includes(k)) && typeof fe.kind === 'string' && NAME_PATH.test(fe.kind)
        && Array.isArray(fe.kinds) && fe.kinds.length && fe.kinds.every((k) => typeof k === 'string' && KIND_WORD.test(k))
        && (fe.quality === undefined || (typeof fe.quality === 'string' && NAME_PATH.test(fe.quality))))) {
        c.err('source.fields.fileEntries', '{ kind: field, kinds: [lower-case word], quality: field }');
    }
    if (fe !== undefined && source.output !== 'master') c.err('source.fields.fileEntries', "needs output 'master'");
    const subs = at(source, 'fields', 'subtitles');
    if (subs !== undefined && !(isObj(subs) && typeof subs.path === 'string' && NAME_PATH.test(subs.path)
        && Object.keys(subs).every((k) => ['path', 'url', 'lang', 'langDefault', 'id', 'idPrefix', 'urlString', 'spaces', 'noneLeavesOut'].includes(k))
        && (subs.noneLeavesOut === undefined || typeof subs.noneLeavesOut === 'boolean')
        && ['url', 'lang', 'id'].every((k) => subs[k] === undefined || (Array.isArray(subs[k]) && subs[k].length && subs[k].every((n) => typeof n === 'string' && NAME_PATH.test(n)))))) {
        c.err('source.fields.subtitles', '{ path, url: [field], lang: [field], langDefault, id: [field], idPrefix, urlString, spaces, noneLeavesOut }');
    }
    const asListed = at(source, 'subtitles', 'asListed');
    if (asListed !== undefined && typeof asListed !== 'boolean') c.err('source.subtitles.asListed', 'true or false');
    const sf = at(source, 'subtitles', 'fromMasterFiles');
    if (sf !== undefined && !(isObj(sf) && (sf.idPrefix === undefined || typeof sf.idPrefix === 'string'))) c.err('source.subtitles.fromMasterFiles', '{ idPrefix }');
    const same = at(source, 'pick', 'sameFile');
    if (same !== undefined && !(isObj(same) && ['sourceKey', 'pathNoQuery'].includes(same.key) && (same.suffixPattern === undefined || typeof same.suffixPattern === 'string')
        && (same.join === undefined || ['first', 'languages'].includes(same.join)))) {
        c.err('source.pick.sameFile', "{ key: 'sourceKey' | 'pathNoQuery', suffixPattern, join: 'first' | 'languages' }");
    }
    const dc = at(source, 'pick', 'dropCodecs');
    if (dc !== undefined && !(isObj(dc) && Array.isArray(dc.codecs) && dc.codecs.length && dc.codecs.every((x) => typeof x === 'string')
        && Object.keys(dc).every((k) => ['codecs', 'path', 'allDroppedRow'].includes(k)) && (dc.allDroppedRow === undefined || dc.allDroppedRow === 'sourceUrl'))) {
        c.err('source.pick.dropCodecs', "{ codecs: [codec], allDroppedRow: 'sourceUrl' }");
    }
    if (dc !== undefined && files === undefined) c.err('source.pick.dropCodecs', 'needs fields.files');
    const gated = at(source, 'pick', 'gated');
    if (gated !== undefined) checkGated(gated, c);
    const ok = at(source, 'pick', 'countOtherKinds');
    if (ok !== undefined && !(isObj(ok) && Object.keys(ok).every((k) => k === 'keep') && (ok.keep === undefined || (Array.isArray(ok.keep) && ok.keep.every((x) => typeof x === 'string'))))) {
        c.err('source.pick.countOtherKinds', '{ keep: [kind] }');
    }
    if (ok !== undefined && typeof at(source, 'fields', 'kind') !== 'string') c.err('source.pick.countOtherKinds', 'needs fields.kind');
    const fs = at(source, 'finish', 'subtitles');
    for (const k of ['onlyWhenNone', 'onAnsweringHost']) if (isObj(fs) && fs[k] !== undefined && typeof fs[k] !== 'boolean') c.err(`source.finish.subtitles.${k}`, 'true or false');
    const probe = at(source, 'media', 'containerProbe');
    if (probe !== undefined && !(isObj(probe) && (probe.timeoutMs === undefined || (Number.isInteger(probe.timeoutMs) && probe.timeoutMs >= 100 && probe.timeoutMs <= 10000))
        && ['fallback', 'fallbackWhenListed'].every((k) => probe[k] === undefined || PROBE_FALLBACKS.includes(probe[k]))
        && Object.keys(probe).every((k) => ['timeoutMs', 'fallback', 'fallbackWhenListed', 'urlSuffix'].includes(k)) && (probe.urlSuffix === undefined || typeof probe.urlSuffix === 'boolean'))) {
        c.err('source.media.containerProbe', `{ timeoutMs 100 to 10000, fallback and fallbackWhenListed ${PROBE_FALLBACKS.join(' | ')}, urlSuffix }`);
    }
}

/** The link's plan (part C), waited for when it is still being made, or null. */
async function planOf(link) {
    return (link.planWait ? await link.planWait : link.plan) || null;
}

/** The plan's language for a link, else the language the answer stated; never a guess. */
function languageFrom(plan, link) {
    if (plan) return plan.drop ? null : knownLanguage(plan.language) || null;
    return knownLanguage(link.language) || null;
}

/** The length the plan's evidence already read for this link (no request here), as durationFrom evidence. */
function planEvidence(plan) {
    const name = plan && plan.durationSec > 0 ? PLAN_EVIDENCE[plan.durationSource] : null;
    return name ? { [name]: plan.durationSec } : {};
}

/** The headers the engine gives this source's rows: the answer's own set (found.headers), else the page set. */
function pageHeaders(s, ctx, found) {
    if (isObj(found.headers)) return { ...found.headers };
    const src = s.rec.source || {};
    const own = at(src, 'sources', 'askEach', 'playbackHeaders', String(ctx.value));
    return { ...ctx.fillHeaders({ ...(isObj(own) ? own : src.playbackHeaders || {}) }) };
}

/** media.route.mpdToHls: an MPD link gets its route row from the MPD (no master read, no byte check). */
function mpdRow(s, ctx, link) {
    return (async () => {
        const res = await s.read(link.url, { headers: {} });
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} mpd HTTP ${res.status}`), { status: res.status });
        if (!mpdRoute.parseSignedUrl(link.url)) return null; // not a signed MPD: read as before
        return routeRow(s, ctx, link, link.url, mpdRoute.rememberMpd(link.url, String(res.text || '')));
    })();
}

/** mpdToHls.fromEvidence: the route row from the MPD the proof evidence already read (no read here), else null. */
function evidenceRow(s, ctx, link, mpdUrl) {
    return (async () => {
        await planOf(link);
        const kept = mpdRoute.cachedMpd(mpdUrl);
        return kept ? routeRow(s, ctx, link, mpdUrl, kept.parsed) : null;
    })();
}

/**
 * The route row of a parsed MPD: the plan's language (part C); in the plan's fallback the MPD's own tag wins when
 * the record maps it. The route serves its own playlists: no headers, never wrapped by the proxy (`__noProxy`).
 */
async function routeRow(s, ctx, link, mpdUrl, parsed) {
    if (!parsed || !(parsed.reps || []).some((r) => r.kind === 'video')) return null;
    const plan = await planOf(link);
    const own = plan && plan.fallback && ctx.settings.ownTags ? ownTag(parsed, ctx.settings.ownTags) : null;
    const language = own || (plan && !plan.drop && plan.language ? plan.language : null);
    const routeUrl = mpdRoute.masterUrl(mpdRoute.publicBase(), mpdUrl, language || '-');
    const row = tagged.rowFromMaster(mpdRoute.routeMaster(parsed, routeUrl), routeUrl, { provider: s.rec.id, display: s.label, headers: {}, subtitles: [] });
    if (!row) return null;
    await noteFacts(s, ctx, routeUrl, link, own ? null : plan);
    // The route master's one rendition names no language: it takes the row's language (as a stated master's lone
    // rendition does), and the route serves it as its own rendition, so it can be switched.
    const audio = (row.audio || []).map((a) => ({ ...a }));
    if (language && audio.length === 1 && !audio[0].language) Object.assign(audio[0], { language, languageCode: audio[0].languageCode || language });
    const out = { ...row, audio, selectableAudio: audio.length > 0, languages: language ? [language] : [], videoCodec: mpdRoute.statedVideoCodec(parsed) || row.videoCodec || null, dashDirect: true, __noProxy: true };
    return ctx.settings.durationFrom ? withDuration(out, durationFrom(ctx.settings.durationFrom.filter((n) => n === 'mpd'), { mpd: parsed.duration })) : out;
}

/** The MPD url a master link's proof evidence reads, or null. */
function evidenceMpdUrl(ctx, link) {
    const m = ctx.settings.evidenceMpd;
    return m && Array.isArray(m.signParams) ? mpdUrlOf(link.url, { host: m.host, signParams: m.signParams }) : null;
}

// ---- row text (fields.rowText): what each row's link said, kept by url for the sync points (rowOf, nameRow) ----
const urlKey = (url) => String(url || '').split('#')[0];

/** Keeps what the link said for the row at `url`, and waits for the title line when a template uses it. */
async function noteFacts(s, ctx, url, link, plan, extra = {}) {
    const rule = ctx.settings.rowText;
    if (!rule) return;
    const t = ctx.title;
    t.facts = t.facts || new Map();
    const listed = plan && plan.listed !== undefined ? plan.listed : link.language;
    t.facts.set(urlKey(url), { stated: link.language || (typeof link.statedRaw === 'string' ? link.statedRaw : null), listed: knownLanguage(listed) || null, drop: Boolean(plan && plan.drop),
        reason: (plan && plan.reason) || null, linkLabel: link.label || '', ...extra });
    if (usesFilm(rule)) await filmOf(s, ctx);
}

/** The row's name and title from the record templates; `byLanguages`: a relabel counts languages, not tracks. */
function textOf(s, ctx, row, byLanguages) {
    const t = ctx.title;
    const facts = t.facts ? t.facts.get(urlKey(row.url)) : null;
    return withText(ctx.settings.rowText, s, row, facts, t.film, byLanguages);
}

/** The language the MPD's own audio tag names, through the record's code table, or null. */
function ownTag(parsed, table) {
    const rep = (parsed.reps || []).find((r) => r.kind === 'audio' && r.lang);
    return rep ? table[String(rep.lang).toLowerCase()] || null : null;
}

/** media.route.inlinePlaylist: the answer's own playlist text served by the route, or null. */
function inlineUrlOf(s, ctx, item, entries) {
    const rule = ctx.settings.inline;
    const text = rule ? atPath(item, rule.path) : undefined;
    if (!rule || typeof text !== 'string' || !text || entries > 0) return { url: null, stated: false };
    const t = s.title;
    const url = inlineRoute.urlFor({ scope: s.rec.id, tmdbId: t.tmdbId, mediaType: t.type, season: t.season, episode: t.episode, variant: ctx.value == null ? 'default' : ctx.value },
        text, mpdRoute.publicBase(), { names: rule.names });
    if (!url) console.log(`${s.tag} inline playlist not usable for ${s.desc} (${ctx.value == null ? 'default' : ctx.value}); playing the stated url`);
    return { url, stated: true };
}

/** A file row's audio list: one entry for its language, none with fields.files.audioEntry false. */
const audioEntryOf = (ctx, language) => (ctx.settings.files && ctx.settings.files.audioEntry === false ? []
    : [{ language, name: language || 'Audio', channels: null, codec: null }]);

/**
 * One file row built without a read (fields.files, fields.fileEntries). `o.headers`: the source's row headers
 * (rowOf may replace them); `o.inline`: the route plays it; `o.ownLink`: the link is this file's own, so the
 * plan's length is this file's.
 */
async function fileRowOf(s, ctx, file, link, subtitles, o) {
    const plan = await planOf(link);
    const language = languageFrom(plan, link);
    const sized = Boolean(ctx.settings.files && ctx.settings.files.size) && Object.prototype.hasOwnProperty.call(file, 'size');
    const height = file.height || 0;
    const row = {
        name: `${s.label} | ${file.quality}`,
        title: `${s.label}${link.label ? ` · ${link.label}` : ''}${language ? ` (${language})` : ''}${sized ? `\n${file.quality} | ${sizeText(file.size)} | ${s.label}` : ''}`,
        url: file.url, provider: s.rec.id, quality: file.quality,
        container: o.inline ? 'hls' : file.container || containerFromUrl(file.url),
        languages: language ? [language] : [], audio: audioEntryOf(ctx, language), selectableAudio: false,
        levels: height ? [{ height, quality: file.quality, bandwidth: 0, codecs: null }] : [], subtitles: subtitles.map((x) => ({ ...x })), headers: { ...o.headers },
        ...(/^(h264|avc)/i.test(String(file.codec || '')) ? { videoCodec: 'avc' } : /^(h265|hevc)/i.test(String(file.codec || '')) ? { videoCodec: 'hevc' } : {}),
    };
    // fields.files.plainRow: a row states only what the answer said (no audio guess, no level, no codec).
    if (ctx.settings.files && ctx.settings.files.plainRow === true) plainFileRow(row, language);
    const subs = ctx.settings.answerSubs;
    if (!row.subtitles.length && subs && subs.noneLeavesOut) delete row.subtitles;
    await noteFacts(s, ctx, file.url, link, plan, { size: file.size, sized });
    const order = ctx.settings.durationFrom;
    return o.ownLink && order ? withDuration(row, durationFrom(order, planEvidence(plan))) : row;
}

function plainFileRow(row, language) {
    delete row.levels;
    delete row.videoCodec;
    if (!language) delete row.audio;
}

/** fields.files: the answer item's files replace the engine's one link; each row is built without a read. */
function withFiles(s, ctx, found) {
    const st = ctx.settings;
    const item = found.item;
    const tmpl = found.links[0];
    if (!isObj(item) || !tmpl) return found;
    const entries = atPath(item, st.files.path);
    const inline = inlineUrlOf(s, ctx, item, Array.isArray(entries) ? entries.length : 0);
    const { files, dropped } = filesOf(item, st.files, { values: ctx.values, inlineUrl: inline.url, autoSingle: inline.stated, dropRule: st.dropCodecs });
    const headers = pageHeaders(s, ctx, found);
    if (dropped) console.log(`${s.tag} ${dropped} ${st.dropCodecs.codecs.join('/')} quality(s) dropped for ${s.desc}`);
    const own = st.rowText && st.rowText.labelPath ? atPath(item, st.rowText.labelPath) : null;
    const label = tmpl.label || (typeof own === 'string' && own ? own : null);
    const links = files.map((f) => {
        const l = { url: f.url, language: tmpl.language, label, quality: f.quality };
        if (tmpl.plan) l.plan = tmpl.plan;
        if (tmpl.planWait) l.planWait = tmpl.planWait;
        l.rowWait = fileRowOf(s, ctx, f, l, found.subtitles || [], { headers, inline: Boolean(inline.url) && f.url === inline.url });
        return l;
    });
    return { ...found, links, listedFiles: Array.isArray(entries) && entries.length > 0 };
}

/** fields.fileEntries: a link whose answer entry states a file kind is a file row, built without a read. */
function withFileEntries(s, ctx, found) {
    const rule = ctx.settings.fileEntries;
    const headers = pageHeaders(s, ctx, found);
    for (const l of found.links) {
        if (l.rowWait || !isObj(l.entry)) continue;
        const kind = atPath(l.entry, rule.kind);
        if (kind === undefined || kind === null || !rule.kinds.includes(String(kind).toLowerCase())) continue;
        const height = listedHeight(rule.quality ? atPath(l.entry, rule.quality) : '');
        const file = { url: l.url, quality: height ? `${height}p` : 'Auto', codec: null, container: 'mp4', height };
        l.rowWait = fileRowOf(s, ctx, file, l, found.subtitles || [], { headers, ownLink: true });
    }
    return found;
}

/** pick.countOtherKinds: listed entries of a kind the record does not play, once per url per title. */
function countKinds(s, ctx, found) {
    const k = ctx.settings.otherKinds;
    const list = isObj(found.item) && k.list ? atPath(found.item, k.list) : null;
    const keep = new Set([k.want, ...(k.keep || [])].map((x) => String(x).toLowerCase()));
    const t = ctx.title;
    t.kindsSeen = t.kindsSeen || new Set();
    t.kinds = t.kinds || [];
    for (const e of Array.isArray(list) ? list : []) {
        const url = isObj(e) ? atPath(e, 'url') : null;
        const kind = isObj(e) ? atPath(e, k.kind) : null;
        if (!url || kind === undefined || kind === null || kind === '' || keep.has(String(kind).toLowerCase()) || t.kindsSeen.has(url)) continue;
        t.kindsSeen.add(url);
        t.kinds.push({ variant: ctx.value == null ? null : String(ctx.value), kind: String(kind).slice(0, 16) });
        console.log(`${s.tag} source kind ${String(kind).slice(0, 16)} not playable yet for ${s.desc}: counted as dropped`);
    }
}

/** The title's drop account for the counted kinds, on the rows (rows.drops), kept unless a trial. */
function kindsAccount(s, ctx, rows) {
    const counted = ctx.title.kinds || [];
    if (!counted.length || rows.drops) return rows;
    const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
    for (const r of rows) { acct.found(1); acct.keep(r); }
    for (const c of counted) { acct.found(1, c.variant); acct.drop('unsupported-kind', c.variant); }
    const summary = acct.summary(rows);
    return attach(rows, ctx.trial ? summary : recordDrops(summary));
}

/** media.route.mpdToHls: an MPD link, or with fromEvidence a master link whose MPD the evidence reads, gets its route row. */
function setRouteRow(s, ctx, l) {
    if (l.rowWait) return;
    if (/\.mpd(?=$|[?#])/i.test(String(l.url || ''))) { l.rowWait = mpdRow(s, ctx, l); return; }
    const mpdUrl = evidenceMpdUrl(ctx, l);
    if (mpdUrl) l.rowWait = evidenceRow(s, ctx, l, mpdUrl);
}

const noUrlEmpty = (st) => Boolean(st.gated && st.gated.noUrl === 'empty');

async function onAnswer(s, ctx, found) {
    const st = ctx.settings;
    const noLink = !found.links.length;
    if (st.otherKinds) countKinds(s, ctx, found);
    if (st.gated) {
        const why = gateReason(found.item, st.gated);
        if (why) {
            console.log(`${s.tag} ${ctx.value == null ? '' : `${ctx.value} `}answer gated (${why}) for ${s.desc}: no row`);
            ctx.title.gates = (ctx.title.gates || 0) + 1;
            // notListedWhenAll: a gated answer says "not here", so a title where every answer is gated is not listed.
            if (st.gated.notListedWhenAll) return { ...found, links: [], notListed: true, why: `gated (${why})` };
            return { ...found, links: [], dropped: { gated: 1 } };
        }
    }
    // found.item is not enumerable: the answer is changed in place until withFiles gives the new links.
    if (st.answerSubs && isObj(found.item)) found.subtitles = answerSubtitles(atPath(found.item, st.answerSubs.path), st.answerSubs);
    const out = st.files ? withFiles(s, ctx, found) : st.fileEntries ? withFileEntries(s, ctx, found) : found;
    // pick.gated.noUrl 'empty': an answer with no link that is not gated is plain no rows (counted, cached empty).
    if (noLink && !out.links.length && noUrlEmpty(st)) return { ...out, links: [], plainEmpty: true };
    // media.containerProbe: the source's one probe reads its first link, with the fallback for its answer shape.
    if (st.probe && out.links.length) sourceProbes.set(s, { url: out.links[0].url, listed: out.listedFiles === true, kind: null });
    delete out.listedFiles;
    if (st.mpdToHls) for (const l of out.links) setRouteRow(s, ctx, l);
    if (st.rowText && usesFilm(st.rowText)) filmOf(s, ctx);
    return out;
}

/**
 * finish.subtitles onAnsweringHost: the side call on the host that answered. onlyWhenNone: the rows wait for it only
 * when the answer has none; an answer with its own still asks it, and it joins late after them, no file twice.
 */
function askSubtitles(s, ctx, found) {
    const w = ctx.settings.subsWhen;
    if (!w) return null;
    const late = w.onlyWhenNone && Array.isArray(found.subtitles) && found.subtitles.length > 0;
    const raw = w.onAnsweringHost ? hostOf(s) : null;
    const base = typeof raw === 'string' && /^https:\/\/[^/]+$/i.test(raw.replace(/\/+$/, '')) ? raw.replace(/\/+$/, '') : null;
    if (late) return base ? { base, late: true } : { late: true };
    return base ? { base } : null;
}

/** playback: the record's row headers (a route row keeps none: the route serves its own playlists). */
function withPlayback(ctx, row, pb) {
    const filled = pb.headers ? rowHeaders(ctx.fillHeaders({ ...pb.headers })) : { ...(row.headers || {}) };
    return { ...row, headers: withKeepAlive(filled, pb) };
}

/** media.containerProbe: one 16-byte read through deps.fetch (content type and bytes), else s.read (bytes only). */
function probeFetch(s, probe) {
    if (s.d && typeof s.d.fetch === 'function') {
        return async (url, o) => {
            const r = await s.d.fetch(url, { method: 'GET', headers: o.headers, signal: AbortSignal.any([o.signal, ...(s.signal ? [s.signal] : [])]) });
            if (r.status !== 200 && r.status !== 206) { if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); throw new Error(`probe HTTP ${r.status}`); }
            return r;
        };
    }
    return async (url, o) => {
        const r = await s.read(url, { headers: o.headers, bytes: true, maxBytes: 16, timeoutMs: probe.timeoutMs });
        if (r.status !== 200 && r.status !== 206) throw new Error(`probe HTTP ${r.status}`);
        return { arrayBuffer: async () => r.bytes || Buffer.alloc(0), headers: { get: () => '' } };
    };
}

/** media.containerProbe: the source's container, from one probe of its first link (the row's own url without onAnswer). */
function sourceContainer(s, ctx, row) {
    const probe = ctx.settings.probe;
    let one = sourceProbes.get(s);
    if (!one) { one = { url: row.url, listed: false, kind: null }; sourceProbes.set(s, one); }
    if (!one.kind) {
        const fallback = (one.listed && probe.fallbackWhenListed) || probe.fallback;
        one.kind = probeContainer(one.url, row.headers || {}, { fallback, timeoutMs: probe.timeoutMs, fetchImpl: probeFetch(s, probe), log: (m) => console.log(`${s.tag} ${m}`) });
    }
    return one.kind;
}

// fields.variant: true = a row carries its ask name; { plainNamed } = the plain ask's rows carry the name its answer
// gives at that path (else the plain label).
function variantOf(source) {
    const v = at(source, 'fields', 'variant');
    if (v === true) return true;
    const plain = at(source, 'sources', 'askEach', 'plain');
    return isObj(v) && isObj(plain) ? { plainNamed: String(v.plainNamed), plainLabel: plain.label } : false;
}
function notePlainName(ctx, reply) {
    const v = ctx.settings.variant;
    if (!isObj(v) || ctx.value !== v.plainLabel || !reply || reply.status < 200 || reply.status > 299) return;
    let root; try { root = JSON.parse(String(reply.text || '')); } catch { return; }
    const name = atPath(root, v.plainNamed);
    if (typeof name === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(name)) ctx.title.plainName = name;
}
function variantName(ctx) {
    const v = ctx.settings.variant;
    if (isObj(v) && ctx.value === v.plainLabel && ctx.title && ctx.title.plainName) return ctx.title.plainName;
    return ctx.value == null ? 'default' : String(ctx.value);
}

// fields.bareRows: a row keeps the languages order the record gives (Telugu first: no audioTagsOnly) and a media
// playlist row takes the height its entry lists. The audio default the master states stays (review F6).
function bareMediaRow(row, text, link, entries) {
    if ((row.levels || []).length || !hls.isMedia(String(text || ''))) return row;
    const listed = entries && entries.quality && link && isObj(link.entry) ? atPath(link.entry, entries.quality) : null;
    const height = listedHeight(typeof listed === 'string' ? listed : '');
    if (!height) return row;
    const quality = tagged.tierOf({ height }) || 'Auto';
    return { ...row, quality, levels: [{ height, quality, bandwidth: 0, codecs: null }] };
}
function bareMarks(row) {
    const out = { ...row };
    delete out.audioTagsOnly;
    return out;
}

module.exports = {
    name: 'rows',
    owns: ['playback', 'media.route', 'media.containerProbe', 'fields.codecPattern', 'fields.bareRows', 'fields.durationFrom', 'fields.qualityFrom', 'fields.files', 'fields.fileEntries', 'fields.subtitles',
        'fields.rowText', 'fields.variant',
        'subtitles.fromMasterFiles', 'subtitles.asListed', 'pick.sameFile', 'pick.dropCodecs', 'pick.gated', 'pick.countOtherKinds', 'finish.subtitles.onlyWhenNone', 'finish.subtitles.onAnsweringHost'],
    checkKeys,
    settingsOf,
    keepsKinds: (src) => (at(src, 'fields', 'fileEntries') || {}).kinds || null,
    seesEmptyAnswer: (src) => at(src, 'pick', 'gated', 'noUrl') === 'empty',
    steps: {
        onReply: (s, ctx, reply) => { notePlainName(ctx, reply); return null; },
        onAnswer,
        askSubtitles,
        masterRead: async (s, ctx, { row, text, url, link }) => {
            const st = ctx.settings;
            let out = row;
            if (st.codecPattern) {
                const codec = codecFromMaster(text, url, st.codecPattern);
                if (codec) out = { ...out, videoCodec: codec };
            }
            if (st.subtitleFiles) out = { ...out, subtitles: masterSubtitleFiles(text, url, st.subtitleFiles) };
            if (st.rowText && link) await noteFacts(s, ctx, out.url, link, await planOf(link));
            if (st.durationFrom) out = withDuration(out, durationFrom(st.durationFrom, { mediaPlaylist: text, ...planEvidence(link ? await planOf(link) : null) }));
            if (st.bare) out = bareMediaRow(out, text, link, st.fileEntries);
            if (st.qualityFrom) {
                // Led by width: each level takes the same width-first tier as the row (a wide 3840x1600 level is 2160p).
                if (st.qualityFrom[0] === 'width' && Array.isArray(out.levels)) out = { ...out, levels: out.levels.map((l) => ({ ...l, quality: widthFirstTier(l) || l.quality })) };
                const top = (out.levels || []).reduce((a, b) => ((b.height || 0) > (a ? a.height || 0 : -1) ? b : a), null);
                // listed: the quality the answer gives for this link (fields.fileEntries.quality), else the row's own.
                const said = st.fileEntries && st.fileEntries.quality && link && isObj(link.entry) ? atPath(link.entry, st.fileEntries.quality) : null;
                out = { ...out, quality: qualityFrom(st.qualityFrom, { level: top, height: top && top.height, listed: typeof said === 'string' ? said : out.quality, url }, out.quality || 'Auto') };
            }
            return out;
        },
        rowOf: (s, ctx, row) => {
            const st = ctx.settings;
            let out = st.playback && !row.dashDirect ? withPlayback(ctx, row, st.playback) : row;
            if (st.variant) out = { ...out, variant: variantName(ctx) };
            if (st.bare) out = bareMarks(out);
            return st.rowText ? textOf(s, ctx, out, false) : out;
        },
        nameRow: (s, ctx, row) => (ctx.settings.rowText ? textOf(s, ctx, row, true) : row),
        checkRow: async (s, ctx, row) => {
            const { probe } = ctx.settings;
            if (!probe || row.container === 'hls' || /\.m3u8(?=$|[?#])/i.test(String(row.url || ''))) return row;
            const container = await sourceContainer(s, ctx, row);
            return { ...row, container, ...(probe.urlSuffix ? { url: fileUrlSuffix(row.url, container) } : {}) };
        },
        finishRows: async (s, ctx, rows) => {
            const rule = ctx.settings.sameFile;
            let out = rows;
            if (rule) {
                // join 'first' (M20): the first row of a file stays; 'languages' (C19): it also takes the others' languages, in order.
                const groups = groupSameFile(rows, (r) => sameFileKey(r.url, rule));
                out = groups.map((g) => {
                    if (rule.join !== 'languages') return g.first;
                    const langs = [];
                    for (const r of rows) if (sameFileKey(r.url, rule) === g.key) for (const l of r.languages || []) if (!langs.includes(l)) langs.push(l);
                    const joined = { ...g.first, languages: langs };
                    return ctx.settings.rowText ? textOf(s, ctx, joined, false) : joined;
                });
            }
            return ctx.settings.otherKinds ? kindsAccount(s, ctx, out) : out;
        },
    },
};
