'use strict';
// Part A: one request per title before the asks (session.request). Its values become {v.<name>};
// {v.url} is always the request address. Never stored. No server names here.

const at = (o, path) => path.split('.').reduce((x, k) => (x !== null && typeof x === 'object' ? x[k] : undefined), o);
const CONTROL = /[\x00-\x20\x7f]/;

/** A value from page text: the pattern's first group, JSON string decoded when asked, at most `max`, no control characters. */
function fromText(text, spec) {
    const m = new RegExp(spec.pattern, 'i').exec(text);
    if (!m || m[1] === undefined) return null;
    let v = m[1];
    if (spec.decode === 'jsonString') {
        try { v = JSON.parse(v); } catch { return null; }
        if (typeof v !== 'string') return null;
    }
    if (!v || v.length > (spec.max || 4096) || CONTROL.test(v)) return null;
    return v;
}

function valuesOf(text, set) {
    let root = null;
    if (set.read === 'json') { try { root = JSON.parse(text); } catch { root = undefined; } }
    const out = {};
    for (const [name, spec] of Object.entries(set.value)) {
        const v = typeof spec === 'string' ? (root ? at(root, spec) : undefined) : fromText(text, spec);
        if (v !== null && v !== undefined && v !== '') out[name] = String(v);
    }
    return { out, root };
}

const parseError = (text) => { try { JSON.parse(text); return ''; } catch (e) { return e.message; } };
const failed = (s, why, status) => Object.assign(new Error(`${s.label} session ${why}`), status ? { status } : {});
const isFail = (status, f) => status >= f.min && !f.except.includes(status);

/**
 * Runs the session request. Returns { values, text } (text: the page or answer, for a list read
 * from it), or throws the session's error. onError 'continue': a network error or the step time
 * gives { values: { url }, text: null }; a status in failOn still throws.
 */
async function runSession(s, ctx, set) {
    const tpl = typeof set.url === 'string' ? set.url : set.url[s.title.type === 'movie' ? 'movie' : 'tv'];
    if (typeof tpl !== 'string') return { values: {}, text: null, skipped: true };
    const url = ctx.fillHeaders({ url: tpl }).url;
    const headers = ctx.fillHeaders(set.headers);
    const timeoutMs = Math.max(1, Math.min(set.stepMs || ctx.leftMs(), ctx.leftMs()));
    let r;
    try { r = await s.read(url, { headers, timeoutMs }); } catch (e) {
        if (s.signal && s.signal.aborted) throw e;
        if (set.onError === 'continue') return { values: { url }, text: null, status: 0 };
        throw e;
    }
    const status = r.status;
    if (isFail(status, set.failOn)) throw failed(s, `HTTP ${status}`, status);
    if (status >= 400) return { values: { url }, text: null, status };
    const text = String(r.text == null ? '' : r.text);
    const { out, root } = valuesOf(text, set);
    // badAnswer 'noStatus': an answer that is no JSON, or fails okPath or the marker, is a changed answer from a host
    // that is up: the error carries no HTTP status, and a parse error keeps the parser's own words.
    const bad = set.badAnswer === 'noStatus';
    if (bad && root === undefined) throw failed(s, `answer is not JSON: ${parseError(text)}`);
    if (set.okPath && at(root, set.okPath) !== set.okValue) throw failed(s, `answer ${set.okPath} is ${JSON.stringify(at(root, set.okPath))}, not ${JSON.stringify(set.okValue)}`, bad ? null : 502);
    if (set.marker && !Object.keys(out).length && new RegExp(set.marker.pattern, 'i').test(text)) {
        throw failed(s, bad ? 'marker without a value' : `marker without a value (HTTP ${set.marker.status})`, bad ? null : set.marker.status);
    }
    return { values: { ...out, url }, text, status };
}

module.exports = { runSession, fromText, valuesOf };
