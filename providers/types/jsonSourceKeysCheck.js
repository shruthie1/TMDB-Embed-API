'use strict';
/**
 * Checks and settings for the engine 3 wave 2 keys (moves/wave2/keys.md W1-W27).
 * checkKeys adds errors to c; settingsOf gives the run settings (null when none is set).
 */
const { knownLanguage } = require('../../utils/streamSchema');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const PATH = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/;
const pathOk = (v) => typeof v === 'string' && PATH.test(v);
const VALUE_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const httpsOrigin = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && u.pathname === '/' && !u.search && !u.hash && !u.username ? u.origin : null; } catch { return null; } };

const FIELD_KEYS = Object.freeze(['entries', 'qualityRule', 'mastersMax', 'alsoLink']);
const MASTER_FIELD_KEYS = Object.freeze(['codec', 'kind']);
const SUB_KEYS = Object.freeze(['rootList', 'filesOnly', 'bareLabel', 'fromMaster']);
const VERDICTS = Object.freeze(['short', 'page', 'dead']);

/** The engine 2 view of fields and subtitles: wave 2 keys out, so the engine 2 check sees only its own keys. */
function view(source, out) {
    let changed = false;
    if (isObj(source.fields)) {
        const master = source.output === 'master';
        const f = Object.fromEntries(Object.entries(source.fields).filter(([k]) => !FIELD_KEYS.includes(k) && !(master && MASTER_FIELD_KEYS.includes(k))));
        if (Array.isArray(f.url) && f.url.length) f.url = f.url[0];
        if (has(source.fields, 'entries') && f.list === undefined) delete f.label;
        if (Object.keys(f).length !== Object.keys(source.fields).length || f.url !== source.fields.url) { out.fields = f; changed = true; }
    }
    if (isObj(source.subtitles) && SUB_KEYS.some((k) => has(source.subtitles, k))) {
        const sb = Object.fromEntries(Object.entries(source.subtitles).filter(([k]) => !SUB_KEYS.includes(k)));
        if (source.subtitles.rootList === true && sb.list === undefined) sb.list = 'root';
        out.subtitles = sb; changed = true;
    }
    return changed;
}

function checkKeys(source, c, { partial = false } = {}) {
    if (!isObj(source)) return;
    const f = (k) => `source.${k}`;
    const err = (field, text) => c.err(field, text);
    const keys = (field, v, allowed) => { for (const k of Object.keys(v)) if (!allowed.includes(k)) err(`${field}.${k}`, 'unknown field'); };
    const bool = (field, v) => { if (v !== undefined && typeof v !== 'boolean') err(field, 'true or false'); };
    const trueOnly = (field, v) => { if (v !== undefined && v !== true) err(field, 'true or absent'); };
    const paths = (field, v, max) => { if (!(Array.isArray(v) ? v.length >= 1 && v.length <= max && v.every(pathOk) : pathOk(v))) err(field, `a dotted path or a list of 1 to ${max}`); };
    const master = source.output === 'master';
    const fields = isObj(source.fields) ? source.fields : {};
    const pickHook = isObj(source.hooks) && Boolean(source.hooks.pick);

    // W17 gate.episodeRequired
    if (isObj(source.gate) && has(source.gate, 'episodeRequired')) {
        if (!isObj(source.gate.episodeRequired) || Object.keys(source.gate.episodeRequired).length) err(f('gate.episodeRequired'), 'an empty object');
    }
    // W12 hosts.walk, W26 relays flags
    const hosts = isObj(source.hosts) ? source.hosts : null;
    if (hosts && has(hosts, 'walk')) {
        const w = hosts.walk; const wf = f('hosts.walk');
        if (!isObj(w)) err(wf, 'an object { list }');
        else {
            keys(wf, w, ['list']);
            if (!Array.isArray(w.list) || w.list.length < 1 || w.list.length > 4 || !w.list.every(httpsOrigin)) err(`${wf}.list`, '1 to 4 https origins');
        }
        if (has(hosts, 'followMove')) err(wf, 'not with hosts.followMove');
    }
    if (hosts && isObj(hosts.relays)) {
        for (const k of ['perHostHeaders', 'onlyListedOrigins']) {
            if (!has(hosts.relays, k)) continue;
            trueOnly(f(`hosts.relays.${k}`), hosts.relays[k]);
            if (!Array.isArray(hosts.relays.list)) err(f(`hosts.relays.${k}`), 'only with list');
        }
    }
    // W11 extract.assign
    (Array.isArray(source.requests) ? source.requests : []).forEach((s, i) => {
        if (!isObj(s) || !isObj(s.extract) || !has(s.extract, 'assign')) return;
        const af = `${f('requests')}.${i}.extract.assign`;
        if (!['window', 'any'].includes(s.extract.assign)) err(af, "one of 'window', 'any'");
        if (s.extract.from !== 'script') err(af, "only with from 'script'");
    });
    // W2 decode.field
    if (isObj(source.decode) && has(source.decode, 'field')) {
        if (source.decode.field !== 'url') err(f('decode.field'), "only 'url'");
        if (has(source.decode, 'into')) err(f('decode.into'), 'not with decode.field');
    }
    if (isObj(source.decode) && typeof source.decode.hook === 'string') {
        const takes = require('./jsonSourceHooks').blockTakes('decode', source.decode.hook);
        if (takes === 'value' && !has(source.decode, 'field')) err(f('decode.hook'), 'this hook reads one field value: needs decode.field');
        if (takes === 'root' && has(source.decode, 'field')) err(f('decode.hook'), 'this hook reads the root: not with decode.field');
    }
    // W13 pick.notHereWhen, pick.answerHasOne
    if (isObj(source.pick)) {
        const p = source.pick;
        if (has(p, 'notHereWhen')) {
            const nf = f('pick.notHereWhen'); const n = p.notHereWhen;
            if (!isObj(n)) err(nf, 'an object { path, is, unlessAny }');
            else {
                keys(nf, n, ['path', 'is', 'unlessAny']);
                if (!pathOk(n.path)) err(`${nf}.path`, 'a dotted path of field names, like data.items');
                if (n.is !== 'null') err(`${nf}.is`, "only 'null'");
                if (n.unlessAny !== undefined && !(Array.isArray(n.unlessAny) && n.unlessAny.length >= 1 && n.unlessAny.length <= 4 && n.unlessAny.every(pathOk))) err(`${nf}.unlessAny`, '1 to 4 dotted paths');
            }
            if (pickHook) err(nf, 'not with hooks.pick');
        }
        if (has(p, 'answerHasOne')) {
            const af = f('pick.answerHasOne');
            if (!(Array.isArray(p.answerHasOne) && p.answerHasOne.length >= 1 && p.answerHasOne.length <= 4 && p.answerHasOne.every(pathOk))) err(af, '1 to 4 dotted paths');
            if (pickHook) err(af, 'not with hooks.pick');
        }
    }
    // W1, W16, W20, W23, W24, W25 fields
    if (has(fields, 'entries')) {
        const ef = f('fields.entries'); const e = fields.entries;
        if (!isObj(e)) err(ef, 'an object { at, keyAs, noneIs }');
        else {
            keys(ef, e, ['at', 'keyAs', 'noneIs']);
            // noneIs (wave 2 C5): what an answer with no entry at all means. Absent = not listed.
            if (e.noneIs !== undefined && e.noneIs !== 'dropped') err(`${ef}.noneIs`, "'dropped' or absent");
            if (e.at !== undefined && !pathOk(e.at)) err(`${ef}.at`, 'a dotted path of field names, like data.items');
            if (e.keyAs !== undefined && !(typeof e.keyAs === 'string' && VALUE_NAME.test(e.keyAs))) err(`${ef}.keyAs`, 'a value name: a letter, then up to 19 letters or digits');
        }
        if (has(fields, 'list')) err(ef, 'not with fields.list');
        if (!partial && !master) err(ef, 'only with output master');
        if (has(fields, 'label') && !has(fields, 'list')) paths(f('fields.label'), fields.label, 3);
    }
    if (Array.isArray(fields.url)) paths(f('fields.url'), fields.url, 3);
    if (master && has(fields, 'codec')) paths(f('fields.codec'), fields.codec, 1);
    if (master && has(fields, 'kind')) {
        paths(f('fields.kind'), fields.kind, 1);
        if (!partial && source.fileKind === undefined) err(f('fields.kind'), 'needs fileKind');
    }
    if (has(fields, 'mastersMax') && !intIn(fields.mastersMax, 1, 32)) err(f('fields.mastersMax'), '1 to 32');
    if (has(fields, 'qualityRule') && !['height', 'widthOrHeight'].includes(fields.qualityRule)) err(f('fields.qualityRule'), "one of 'height', 'widthOrHeight'");
    if (has(fields, 'alsoLink')) {
        const lf = f('fields.alsoLink'); const a = fields.alsoLink;
        if (!isObj(a)) err(lf, 'an object { url, fallback, codec, subtitles, label }');
        else {
            keys(lf, a, ['url', 'fallback', 'codec', 'subtitles', 'label']);
            if (a.url === undefined) err(`${lf}.url`, 'required');
            for (const k of ['url', 'fallback', 'codec', 'subtitles']) if (a[k] !== undefined && !pathOk(a[k])) err(`${lf}.${k}`, 'a dotted path of field names, like data.items');
            if (a.label !== undefined && !(typeof a.label === 'string' && a.label.trim().length >= 1 && a.label.length <= 20)) err(`${lf}.label`, '1 to 20 characters');
        }
        if (!partial && !(master && has(fields, 'list'))) err(lf, 'only with output master and fields.list');
    }
    // W9, W27 subtitles
    if (isObj(source.subtitles)) {
        const sb = source.subtitles;
        for (const k of SUB_KEYS) trueOnly(f(`subtitles.${k}`), sb[k]);
        if (sb.rootList === true && has(sb, 'list')) err(f('subtitles.rootList'), 'not with list');
        if (sb.rootList === true && !has(sb, 'request')) err(f('subtitles.rootList'), 'needs subtitles.request');
    }
    // W21 sources.partialOn
    if (isObj(source.sources) && has(source.sources, 'partialOn') && !['any', 'transient'].includes(source.sources.partialOn)) err(f('sources.partialOn'), "one of 'any', 'transient'");
    // W19 lengthProof.fromAnswerOnly
    if (isObj(source.lengthProof) && has(source.lengthProof, 'fromAnswerOnly')) {
        trueOnly(f('lengthProof.fromAnswerOnly'), source.lengthProof.fromAnswerOnly);
        if (source.lengthProof.perSource !== true) err(f('lengthProof.fromAnswerOnly'), 'needs perSource');
    }
    // W5, W18 media
    const media = isObj(source.media) ? source.media : {};
    if (has(media, 'retry')) {
        const rf = f('media.retry'); const r = media.retry;
        if (!isObj(r)) err(rf, 'an object { on, times, delayMs }');
        else {
            keys(rf, r, ['on', 'times', 'delayMs']);
            if (!(Array.isArray(r.on) && r.on.length >= 1 && r.on.length <= 4 && r.on.every((x) => intIn(x, 400, 599)))) err(`${rf}.on`, '1 to 4 statuses 400 to 599');
            if (!intIn(r.times, 1, 2)) err(`${rf}.times`, '1 to 2');
            if (!intIn(r.delayMs, 0, 2000)) err(`${rf}.delayMs`, 'whole milliseconds 0 to 2000');
        }
        if (!partial && !master) err(rf, 'only with output master');
    }
    // media.timeoutMs (wave 2 C7): the time limit of one master read; other reads keep limits.stepTimeoutMs.
    if (has(media, 'timeoutMs')) {
        if (!intIn(media.timeoutMs, 500, 15000)) err(f('media.timeoutMs'), 'whole milliseconds 500 to 15000');
        if (!partial && !master) err(f('media.timeoutMs'), 'only with output master');
    }
    if (has(media, 'mediaPlaylistRow')) {
        trueOnly(f('media.mediaPlaylistRow'), media.mediaPlaylistRow);
        if (!partial && !master) err(f('media.mediaPlaylistRow'), 'only with output master');
    }
    // W4, W14, W15, W22 languages
    if (isObj(source.languages)) {
        const L = source.languages;
        if (has(L, 'stated') && !['any', 'hint', 'oneRendition'].includes(L.stated)) err(f('languages.stated'), "one of 'any', 'hint', 'oneRendition'");
        if (has(L, 'trackName') && !['none', 'languageOnly', 'raw'].includes(L.trackName)) err(f('languages.trackName'), "one of 'none', 'languageOnly', 'raw'");
        if (has(L, 'oneClaimWins')) {
            const o = L.oneClaimWins;
            if (!isObj(o) || Object.keys(o).some((k) => k !== 'language') || typeof o.language !== 'string' || !knownLanguage(o.language)) err(f('languages.oneClaimWins.language'), 'a known language name or code, like Telugu or te');
        }
        if (has(L, 'statedText')) {
            const sf = f('languages.statedText'); const st = L.statedText;
            if (!isObj(st)) err(sf, 'an object { after, dropParenthesis, none, noSubtitleWords, keepUnknown }');
            else {
                keys(sf, st, ['after', 'dropParenthesis', 'none', 'noSubtitleWords', 'keepUnknown']);
                if (st.after !== undefined && !(typeof st.after === 'string' && [...st.after].length === 1)) err(`${sf}.after`, 'one character');
                if (st.none !== undefined && !(Array.isArray(st.none) && st.none.length >= 1 && st.none.length <= 8 && st.none.every((w) => typeof w === 'string' && /^[A-Za-z]{1,20}$/.test(w)))) err(`${sf}.none`, '1 to 8 words');
                for (const k of ['dropParenthesis', 'noSubtitleWords', 'keepUnknown']) bool(`${sf}.${k}`, st[k]);
            }
        }
        if (has(L, 'aliases')) {
            const a = L.aliases;
            if (!isObj(a) || Object.keys(a).length < 1 || Object.keys(a).length > 16
                || !Object.entries(a).every(([k, v]) => /^[a-z]{1,20}$/.test(k) && typeof v === 'string' && knownLanguage(v))) err(f('languages.aliases'), '1 to 16 { word: known language }');
        }
    }
    // W6 verify.firstSegment
    if (isObj(source.verify) && has(source.verify, 'firstSegment')) {
        const vf = f('verify.firstSegment'); const v = source.verify.firstSegment;
        if (!isObj(v)) err(vf, 'an object { short, page, dead, secondLook }');
        else {
            keys(vf, v, [...VERDICTS, 'secondLook']);
            for (const k of VERDICTS) if (v[k] !== undefined && !['drop', 'mark'].includes(v[k])) err(`${vf}.${k}`, "one of 'drop', 'mark'");
            bool(`${vf}.secondLook`, v.secondLook);
        }
        if (!partial && !master) err(vf, 'only with output master');
    }
    // W7, W8 finish
    if (isObj(source.finish)) {
        const fl = source.finish.fileLanguages;
        if (fl !== undefined) {
            const ff = f('finish.fileLanguages');
            if (!isObj(fl)) err(ff, 'an object { probe, when }');
            else {
                keys(ff, fl, ['probe', 'when']);
                if (fl.probe !== 'ts') err(`${ff}.probe`, "only 'ts'");
                if (!['now', 'later'].includes(fl.when)) err(`${ff}.when`, "one of 'now', 'later'");
            }
            if (!partial && media.mediaPlaylistRow !== true) err(ff, 'needs media.mediaPlaylistRow');
        }
        const fs = source.finish.subtitles;
        if (fs !== undefined) {
            const sf = f('finish.subtitles');
            if (!isObj(fs)) err(sf, 'an object { waitMs, keepLate }');
            else {
                keys(sf, fs, ['waitMs', 'keepLate']);
                if (!intIn(fs.waitMs, 0, 2000)) err(`${sf}.waitMs`, 'whole milliseconds 0 to 2000');
                bool(`${sf}.keepLate`, fs.keepLate);
            }
            if (!partial && !(isObj(source.subtitles) && source.subtitles.request)) err(sf, 'needs subtitles.request');
        }
    }
}

/** The run settings of the wave 2 keys, or null when the record sets none. */
function settingsOf(source) {
    const s = isObj(source) ? source : {};
    const fields = isObj(s.fields) ? s.fields : {};
    const L = isObj(s.languages) ? s.languages : {};
    const media = isObj(s.media) ? s.media : {};
    const fin = isObj(s.finish) ? s.finish : {};
    const sub = isObj(s.subtitles) ? s.subtitles : {};
    const relays = isObj(s.hosts) && isObj(s.hosts.relays) ? s.hosts.relays : {};
    const out = {
        episodeRequired: isObj(s.gate) && isObj(s.gate.episodeRequired),
        walk: isObj(s.hosts) && isObj(s.hosts.walk) && Array.isArray(s.hosts.walk.list) ? s.hosts.walk.list.map(httpsOrigin).filter(Boolean) : null,
        perHostHeaders: relays.perHostHeaders === true,
        onlyListedOrigins: relays.onlyListedOrigins === true,
        decodeField: isObj(s.decode) && s.decode.field === 'url' ? { hook: s.decode.hook, secrets: Array.isArray(s.decode.secrets) ? [...s.decode.secrets] : [] } : null,
        notHereWhen: isObj(s.pick) && isObj(s.pick.notHereWhen) ? { path: s.pick.notHereWhen.path, unlessAny: s.pick.notHereWhen.unlessAny || [] } : null,
        answerHasOne: isObj(s.pick) && Array.isArray(s.pick.answerHasOne) ? [...s.pick.answerHasOne] : null,
        entries: isObj(fields.entries) ? { at: fields.entries.at || null, keyAs: fields.entries.keyAs || 'key', noneIs: fields.entries.noneIs === 'dropped' ? 'dropped' : null } : null,
        urlPaths: Array.isArray(fields.url) ? [...fields.url] : null,
        codec: s.output === 'master' && typeof fields.codec === 'string' ? fields.codec : null,
        kind: s.output === 'master' && typeof fields.kind === 'string' ? { path: fields.kind, want: String(s.fileKind || '').toLowerCase() } : null,
        mastersMax: Number.isInteger(fields.mastersMax) ? fields.mastersMax : null,
        qualityRule: fields.qualityRule === 'widthOrHeight' ? 'widthOrHeight' : null,
        alsoLink: isObj(fields.alsoLink) ? { ...fields.alsoLink } : null,
        rootList: sub.rootList === true,
        fromMaster: sub.fromMaster === true,
        partialOn: isObj(s.sources) && s.sources.partialOn === 'transient' ? 'transient' : null,
        fromAnswerOnly: isObj(s.lengthProof) && s.lengthProof.fromAnswerOnly === true,
        retry: isObj(media.retry) ? { on: [...media.retry.on], times: media.retry.times, delayMs: media.retry.delayMs } : null,
        mediaPlaylistRow: media.mediaPlaylistRow === true,
        mediaTimeoutMs: Number.isInteger(media.timeoutMs) ? media.timeoutMs : null,
        stated: ['hint', 'oneRendition'].includes(L.stated) ? L.stated : null,
        trackName: ['languageOnly', 'raw'].includes(L.trackName) ? L.trackName : null,
        statedText: isObj(L.statedText) ? { ...L.statedText } : null,
        aliases: isObj(L.aliases) ? { ...L.aliases } : null,
        oneClaimWins: isObj(L.oneClaimWins) ? L.oneClaimWins.language : null,
        firstSegment: isObj(s.verify) && isObj(s.verify.firstSegment) ? { ...s.verify.firstSegment } : null,
        fileLanguages: isObj(fin.fileLanguages) ? { ...fin.fileLanguages } : null,
        finishSubtitles: isObj(fin.subtitles) ? { waitMs: fin.subtitles.waitMs, keepLate: fin.subtitles.keepLate === true } : null,
    };
    const any = Object.values(out).some((v) => v !== null && v !== false);
    return any ? out : null;
}

module.exports = { checkKeys, settingsOf, view, FIELD_KEYS, SUB_KEYS };
