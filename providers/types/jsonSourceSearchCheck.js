'use strict';
/**
 * Checks and settings for the engine 3 wave 3 keys (jsonSourceSearch.js).
 * checkKeys adds errors to c; settingsOf gives the run settings for one side (null when none is set).
 */
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const PATH = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/;
const pathOk = (v) => typeof v === 'string' && PATH.test(v);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const SIDES = Object.freeze(['server', 'device', 'both']);
const RETRY_ON = Object.freeze(['reset', 'network', '5xx', 'empty']);
const KIND_WORD = /^[a-z0-9 _-]{1,20}$/;
const SEASON_WORD = /^[A-Za-z]{1,20}$/;

const stepNames = (source) => (Array.isArray(source.requests) ? source.requests.filter(isObj).map((r) => r.name) : []);

function checkKeys(source, c, { partial = false } = {}) {
    if (!isObj(source)) return;
    const f = (k) => `source.${k}`;
    const err = (field, msg) => c.err(field, msg);
    const inner = (field, v, keys) => { for (const k of Object.keys(v)) if (!keys.includes(k)) err(`${field}.${k}`, 'unknown field'); };
    const names = stepNames(source);
    const { find, decode, pageProof, ids, media, late } = source;
    if (isObj(source.heal) && has(source.heal, 'fields')) healFieldsCheck(source.heal.fields, f('heal.fields'), err);

    if (isObj(decode) && has(decode, 'body')) {
        if (decode.body !== true) err(f('decode.body'), 'true');
        const takes = typeof decode.hook === 'string' ? require('./jsonSourceHooks').blockTakes('decode', decode.hook) : null;
        if (takes && takes !== 'body') err(f('decode.hook'), 'decode.body needs a hook that reads the whole body');
        if (has(decode, 'field')) err(f('decode.body'), 'not with decode.field');
    } else if (isObj(decode) && typeof decode.hook === 'string' && require('./jsonSourceHooks').blockTakes('decode', decode.hook) === 'body') {
        err(f('decode.hook'), 'this hook reads the whole body: needs decode.body');
    }
    // find.retry.on as a list (the string 'reset' keeps its own check in jsonSourceBlocksCheck).
    if (isObj(find) && isObj(find.retry) && Array.isArray(find.retry.on)) {
        const rf = f('find.retry');
        if (!find.retry.on.length || find.retry.on.some((v) => !RETRY_ON.includes(v))) err(`${rf}.on`, `'reset' or a list of ${RETRY_ON.join(', ')}`);
        if (has(find.retry, 'growth') && find.retry.growth !== 'linear') err(`${rf}.growth`, "only 'linear'");
        if (has(find.retry, 'per')) err(`${rf}.per`, 'not with a list in on');
    } else if (isObj(find) && isObj(find.retry) && has(find.retry, 'growth')) err(f('find.retry.growth'), 'only with a list in on');
    if (isObj(find) && has(find, 'cacheMs')) {
        const cf = f('find.cacheMs'); const cm = find.cacheMs;
        if (!isObj(cm)) err(cf, 'an object { ms, steps }');
        else {
            inner(cf, cm, ['ms', 'steps']);
            if (!intIn(cm.ms, 1000, 3600000)) err(`${cf}.ms`, 'whole milliseconds 1000 to 3600000');
            if (!Array.isArray(cm.steps) || !cm.steps.length || cm.steps.some((n) => !names.includes(n))) err(`${cf}.steps`, 'names of steps in requests');
        }
    }
    const ts = isObj(find) && isObj(find.titleSearch) ? find.titleSearch : null;
    if (ts && has(ts, 'match')) {
        const mf = f('find.titleSearch.match'); const m = ts.match;
        if (!isObj(m)) err(mf, "an object { rule: 'closest', kind, kinds, emptyOn }");
        else {
            inner(mf, m, ['rule', 'kind', 'kinds', 'emptyOn']);
            if (m.rule !== 'closest') err(`${mf}.rule`, "only 'closest'");
            if (has(m, 'kind') && !pathOk(m.kind)) err(`${mf}.kind`, 'a dotted path');
            if (has(m, 'kinds')) {
                if (!isObj(m.kinds) || !has(m, 'kind')) err(`${mf}.kinds`, '{ movie, tv } lists of kind words, with kind');
                else for (const [k, v] of Object.entries(m.kinds)) {
                    if (!['movie', 'tv'].includes(k)) err(`${mf}.kinds.${k}`, 'unknown field');
                    else if (!Array.isArray(v) || !v.length || v.length > 8 || v.some((x) => typeof x !== 'string' || !KIND_WORD.test(x))) err(`${mf}.kinds.${k}`, '1 to 8 lower case kind words');
                }
            }
            if (has(m, 'emptyOn') && (!Array.isArray(m.emptyOn) || m.emptyOn.some((n) => !intIn(n, 400, 499)))) err(`${mf}.emptyOn`, 'a list of 4xx statuses');
        }
    }
    if (ts && has(ts, 'seasonWord') && (typeof ts.seasonWord !== 'string' || !SEASON_WORD.test(ts.seasonWord))) err(f('find.titleSearch.seasonWord'), 'one word of letters');
    for (const k of ['idCrossCheck', 'seasonName']) {
        if (!isObj(pageProof) || !has(pageProof, k)) continue;
        if (!isObj(pageProof[k]) || Object.keys(pageProof[k]).length) err(f(`pageProof.${k}`), 'an empty object');
        if (!partial && !(ts && has(ts, 'match'))) err(f(`pageProof.${k}`), 'needs find.titleSearch.match');
    }
    if (isObj(ids) && has(ids, 'absoluteEpisode')) {
        const af = f('ids.absoluteEpisode'); const a = ids.absoluteEpisode;
        if (!isObj(a)) err(af, 'an object { step, list, number }');
        else {
            inner(af, a, ['step', 'list', 'number']);
            if (!names.includes(a.step)) err(`${af}.step`, 'names a step in requests');
            else if (isObj(source.requests.find((r) => isObj(r) && r.name === a.step).choose)) err(`${af}.step`, 'that step has choose: absoluteEpisode picks the item');
            if (!pathOk(a.list)) err(`${af}.list`, 'a dotted path');
            if (!pathOk(a.number)) err(`${af}.number`, 'a dotted path');
        }
    }
    if (isObj(media) && has(media, 'noRead')) {
        const nf = f('media.noRead'); const n = media.noRead;
        if (!isObj(n)) err(nf, 'an object { label, kind, subtitles }');
        else {
            inner(nf, n, ['label', 'kind', 'subtitles']);
            for (const k of ['label', 'kind']) if (has(n, k) && !pathOk(n[k])) err(`${nf}.${k}`, 'a dotted path');
            if (has(n, 'subtitles')) {
                if (!isObj(n.subtitles)) err(`${nf}.subtitles`, 'an object { list, url, label }');
                else {
                    inner(`${nf}.subtitles`, n.subtitles, ['list', 'url', 'label']);
                    for (const k of ['list', 'url', 'label']) if (!pathOk(n.subtitles[k])) err(`${nf}.subtitles.${k}`, 'a dotted path');
                }
            }
            if (!partial && source.output !== 'files') err(nf, 'only with output files');
            for (const k of ['readHeaders', 'retry', 'mediaPlaylistRow']) if (has(media, k)) err(nf, `not with media.${k}`);
        }
    }
    if (late !== undefined) {
        if (!isObj(late)) err(f('late'), 'an object');
        else {
            for (const k of Object.keys(late)) {
                if (k === 'on') { if (!SIDES.includes(late.on)) err(f('late.on'), "one of 'server', 'device', 'both'"); } else if (k !== 'lastGood') err(f(`late.${k}`), 'unknown field');
            }
            if (has(late, 'lastGood')) {
                const lf = f('late.lastGood'); const lg = late.lastGood;
                if (!isObj(lg)) err(lf, 'an object { ms, max, retryMs, on }');
                else {
                    inner(lf, lg, ['ms', 'max', 'retryMs', 'on']);
                    if (!intIn(lg.ms, 1000, 86400000)) err(`${lf}.ms`, 'whole milliseconds 1000 to 86400000');
                    if (has(lg, 'max') && !intIn(lg.max, 1, 2000)) err(`${lf}.max`, '1 to 2000');
                    if (has(lg, 'retryMs') && !intIn(lg.retryMs, 0, 5000)) err(`${lf}.retryMs`, 'whole milliseconds 0 to 5000');
                    if (!Array.isArray(lg.on) || !lg.on.length || lg.on.some((x) => !intIn(x, 400, 599))) err(`${lf}.on`, 'a list of statuses');
                }
            }
        }
    }
}

const sideOn = (b, side) => {
    if (!isObj(b)) return false;
    const on = SIDES.includes(b.on) ? b.on : 'both';
    return !side || on === 'both' || on === side;
};

/** The wave 3 run settings for one side, or null when none is set. */
function settingsOf(source, { side = 'server' } = {}) {
    if (!isObj(source)) return null;
    const { find, decode, pageProof, ids, media, late } = source;
    const out = {};
    if (sideOn(decode, side) && decode.body === true) out.bodyDecode = true;
    if (sideOn(find, side) && isObj(find.retry) && Array.isArray(find.retry.on)) {
        out.retry = { on: [...find.retry.on], times: find.retry.times, delayMs: Number.isInteger(find.retry.delayMs) ? find.retry.delayMs : 100, growth: find.retry.growth === 'linear' ? 'linear' : null };
    }
    if (sideOn(find, side) && isObj(find.cacheMs)) out.cacheMs = { ms: find.cacheMs.ms, steps: [...find.cacheMs.steps] };
    const ts = sideOn(find, side) && isObj(find.titleSearch) ? find.titleSearch : null;
    if (ts && isObj(ts.match)) {
        out.match = { rule: 'closest', kind: ts.match.kind || null, kinds: isObj(ts.match.kinds) ? JSON.parse(JSON.stringify(ts.match.kinds)) : null,
            emptyOn: Array.isArray(ts.match.emptyOn) ? [...ts.match.emptyOn] : [] };
    }
    if (ts && typeof ts.seasonWord === 'string') out.seasonWord = ts.seasonWord;
    if (sideOn(pageProof, side) && isObj(pageProof.idCrossCheck)) out.idCrossCheck = true;
    if (sideOn(pageProof, side) && isObj(pageProof.seasonName)) out.seasonName = true;
    if (sideOn(ids, side) && isObj(ids.absoluteEpisode)) out.absoluteEpisode = { ...ids.absoluteEpisode };
    if (sideOn(media, side) && isObj(media.noRead)) out.noRead = JSON.parse(JSON.stringify(media.noRead));
    if (sideOn(late, side) && isObj(late.lastGood)) out.lastGood = lastGoodOf(late.lastGood);
    return Object.keys(out).length ? out : null;
}

const lastGoodOf = (lg) => ({ ms: lg.ms, max: Number.isInteger(lg.max) ? lg.max : 500, retryMs: Number.isInteger(lg.retryMs) ? lg.retryMs : 1000, on: [...lg.on] });

/** late.lastGood for the server, read from the record (null when off). */
function lastGoodSetting(rec) {
    const s = settingsOf(rec && rec.source, { side: 'server' });
    return s && s.lastGood ? s.lastGood : null;
}

// heal.fields: { <field>: { shape: 'origin' } }, 1 to 4. {heal.<field>} in a find request header is the
// record's config field (heal, then remote, then built-in, then the record's own config block); a value
// that fails the shape check is ignored for the record's own value (jsonSourceSearch.healedField).
const HEAL_SHAPES = ['origin'];
function healFieldsCheck(v, field, err) {
    if (!isObj(v) || !Object.keys(v).length || Object.keys(v).length > 4) return err(field, 'an object of 1 to 4 config fields');
    for (const [name, spec] of Object.entries(v)) {
        const ff = `${field}.${name}`;
        if (!/^[a-z][a-zA-Z0-9]{0,19}$/.test(name)) { err(ff, 'a config field name'); continue; }
        if (!isObj(spec)) { err(ff, "an object { shape: 'origin' }"); continue; }
        for (const k of Object.keys(spec)) if (k !== 'shape') err(`${ff}.${k}`, 'unknown field');
        if (!HEAL_SHAPES.includes(spec.shape)) err(`${ff}.shape`, "'origin'");
    }
}
/** The names {heal.<name>} may use: source.heal.fields keys. */
const healedNames = (source) => (isObj(source) && isObj(source.heal) && isObj(source.heal.fields) ? Object.keys(source.heal.fields) : []);

/** pageProof.idCrossCheck with a closest title search: the chosen row is proved by its IMDb id. */
const idProves = (source) => isObj(source) && isObj(source.pageProof) && isObj(source.pageProof.idCrossCheck)
    && isObj(source.find) && isObj(source.find.titleSearch) && isObj(source.find.titleSearch.match);

module.exports = { checkKeys, settingsOf, lastGoodSetting, idProves, healedNames, RETRY_ON };
