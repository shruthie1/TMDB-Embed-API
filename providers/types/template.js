'use strict';
// URL templates for the data types (docs/provider-architecture.md, section 9:
// "known placeholders only"). A record's URL comes from a template such as
// "{base}/embed/imdb/{imdb}". Only these placeholders exist:
//   {base} the record's configured address, inserted as written (no trailing /)
//   {tmdb} {imdb} {season} {episode} {key}, URL-encoded
//   {timestamp} (json-source only: Unix seconds now, a cache-buster) via `allowed`
// An unknown placeholder is an error when the record is loaded, so a typo in
// an admin's draft fails its test instead of fetching a wrong address.

const PLACEHOLDERS = Object.freeze(['base', 'tmdb', 'imdb', 'season', 'episode', 'key']);
const JSON_SOURCE_PLACEHOLDERS = Object.freeze([...PLACEHOLDERS, 'timestamp']);
const TOKEN = /\{([^{}]*)\}/g;

/** The placeholder names a template uses. Throws on an unknown one. */
function placeholders(template, allowed = PLACEHOLDERS) {
    if (typeof template !== 'string' || !template) throw new Error('template must be a non-empty string');
    const out = [];
    for (const m of template.matchAll(TOKEN)) {
        if (!allowed.includes(m[1])) throw new Error(`unknown placeholder {${m[1]}} in template ${template}`);
        if (!out.includes(m[1])) out.push(m[1]);
    }
    return out;
}

/** Throws unless every template in `templates` ({name: template}) is valid. */
function check(templates, where = 'template', allowed = PLACEHOLDERS) {
    for (const [name, t] of Object.entries(templates || {})) {
        try { placeholders(t, allowed); } catch (e) { throw new Error(`${where}.${name}: ${e.message}`); }
    }
}

const blank = (v) => v === null || v === undefined || v === '';

/** The template with its values. A used placeholder without a value throws (code TEMPLATE_VALUE). */
function fill(template, values = {}, encode = encodeURIComponent, encodeBase = false, allowed = PLACEHOLDERS) {
    placeholders(template, allowed);
    return template.replace(TOKEN, (_m, name) => {
        const v = values[name];
        if (blank(v)) throw Object.assign(new Error(`template needs {${name}}: ${template}`), { code: 'TEMPLATE_VALUE' });
        if (name !== 'base') return encode(String(v));
        const base = String(v).replace(/\/+$/, '');
        return encodeBase ? encode(base) : base;
    });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A regex source with placeholders: values are inserted as literal text. */
function fillPattern(pattern, values = {}) {
    return fill(pattern, values, escapeRe, true);
}

module.exports = { PLACEHOLDERS, JSON_SOURCE_PLACEHOLDERS, placeholders, check, fill, fillPattern };
