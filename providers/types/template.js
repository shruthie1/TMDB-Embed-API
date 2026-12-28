'use strict';
// URL templates for the data types (docs/provider-architecture.md, section 9:
// "known placeholders only"). A record's URL comes from a template such as
// "{base}/embed/imdb/{imdb}". Only these placeholders exist:
//   {base} the record's configured address, inserted as written (no trailing /)
//   {tmdb} {imdb} {season} {episode} {key}, URL-encoded
//   {timestamp} (json-source only: Unix seconds now, a cache-buster) via `allowed`
// An unknown placeholder is an error when the record is loaded, so a typo in
// an admin's draft fails its test instead of fetching a wrong address.
//
// json-source engine 2 (docs/provider-engine-spec.md section 3.3) adds {title} {year}
// {v.<name>} (a value taken from an earlier answer) and {secret.<name>} (a
// server-only key). scanV2 and fillV2 below handle them; the older functions
// keep their behaviour for every other type. P0b D7: {config.<field>.<key>} (a key of a
// config field the record declares in source.configFields, request addresses only).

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

// ---- json-source engine 2 -------------------------------------------------------

const V2_BUILTINS = Object.freeze([...JSON_SOURCE_PLACEHOLDERS.filter((n) => n !== 'key'), 'title', 'year']);
const V2_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
const CONFIG_NAME = /^[a-z][a-zA-Z0-9]{0,19}\.[a-z][a-zA-Z0-9]{0,19}$/;

/**
 * The placeholder names an engine 2 template uses, e.g. ['base', 'v.dir'].
 * opts: { builtins (allowed built-in names), values (allowed v.* names),
 * secrets (allowed secret.* names), healed (heal.*), configs (config.* as '<field>.<key>') }. Throws on an unknown or malformed one.
 */
function scanV2(t, { builtins = V2_BUILTINS, values = [], secrets = [], healed = [], configs = [], privates = [] } = {}) {
    if (typeof t !== 'string' || !t) throw new Error('template must be a non-empty string');
    if (/[{}]/.test(t.replace(TOKEN, ''))) throw new Error(`a lone { or } in template ${t}`);
    const out = [];
    for (const m of t.matchAll(TOKEN)) {
        const name = m[1];
        const dot = name.indexOf('.');
        const ok = dot < 0 ? builtins.includes(name)
            : name.startsWith('v.') ? V2_NAME.test(name.slice(2)) && values.includes(name.slice(2))
                : name.startsWith('secret.') ? V2_NAME.test(name.slice(7)) && secrets.includes(name.slice(7))
                    : name.startsWith('heal.') ? V2_NAME.test(name.slice(5)) && healed.includes(name.slice(5))
                        : name.startsWith('config.') ? CONFIG_NAME.test(name.slice(7)) && configs.includes(name.slice(7))
                            : name.startsWith('private.') ? V2_NAME.test(name.slice(8)) && privates.includes(name.slice(8)) : false;
        if (!ok) {
            const why = name.startsWith('v.') ? 'no earlier step takes this value' : name.startsWith('secret.') ? 'not named in source.secrets'
                : name.startsWith('heal.') ? 'not named in source.heal.fields (request headers only)'
                    : name.startsWith('config.') ? 'not declared in source.configFields (request addresses only)'
                        : name.startsWith('private.') ? 'not named in source.privateFields (request body fields and headers only)' : 'unknown placeholder';
            throw new Error(`${why}: {${name}} in template ${t}`);
        }
        if (!out.includes(name)) out.push(name);
    }
    return out;
}

/**
 * Fills an engine 2 template. lookup(name) gives a value; blank throws code
 * TEMPLATE_VALUE with .placeholder. mode:
 *   'url'  {base} raw (trailing / cut); a {v.*} that starts the template raw
 *          (it is an address taken from an answer); every other value
 *          encodeURIComponent
 *   'raw'  values as text (headers, JSON bodies, form values before encoding)
 *   'path' a pick path segment: a value holding '.' throws code PATH_VALUE
 */
function fillV2(t, lookup, mode = 'url') {
    return t.replace(TOKEN, (_m, name, offset) => {
        const v = lookup(name);
        if (blank(v) || (typeof v === 'string' && !v.trim())) {
            throw Object.assign(new Error(`template needs {${name}}: ${t}`), { code: 'TEMPLATE_VALUE', placeholder: name });
        }
        const text = name === 'base' ? String(v).replace(/\/+$/, '') : String(v);
        if (mode === 'path') {
            if (text.includes('.')) throw Object.assign(new Error(`{${name}} holds a dot`), { code: 'PATH_VALUE', placeholder: name });
            return text;
        }
        if (mode === 'raw' || name === 'base') return text;
        if (offset === 0 && name.startsWith('v.')) return text;
        return encodeURIComponent(text);
    });
}

module.exports = { PLACEHOLDERS, JSON_SOURCE_PLACEHOLDERS, placeholders, check, fill, fillPattern, V2_BUILTINS, scanV2, fillV2 };
