'use strict';
// Engine 3 `extract: { from: "script", names }` (engine3 SPEC 2.7): values a
// page assigns as `window.NAME = <JSON object or string>`. Data only: the page
// and its JavaScript are never run. Engine rules by default: depth counts { and
// [, a JSON string literal is parsed, anything else is missing. The one copy:
// test/helpers/hubcloudPage.js assignment() calls it with its own `opts` (kept
// as they were). App twin: engine/PageScript.kt.

const DEPTH_MAX = 64;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const VALUE_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;

/** Thrown when an object nests deeper than 64: the answer shape changed. */
const depthError = () => Object.assign(new Error('page script nesting limit'), { code: 'SCRIPT_DEPTH' });

/**
 * The value of the first `window.<name> = ...` assignment in text, or undefined. Throws depthError past 64 levels.
 * opts (defaults are the engine rules): kind 'string' | 'object' | null (either);
 * skipComparisons (true): `==` and `=>` are not assignments; arrays (true): [ ] count
 * toward the depth; tooDeep: the error thrown past DEPTH_MAX.
 */
function scriptValue(text, name, opts = {}) {
    // assign 'any' (wave 2 W11): `var|let|const NAME =` or a bare `NAME =` count too, and an array value.
    const { kind = null, skipComparisons = true, arrays = true, tooDeep = depthError, assign = 'window' } = opts;
    if (typeof text !== 'string' || !NAME.test(String(name))) return undefined;
    // SPEC 10 R13: the first assignment; `=` that starts `==`, `===` or `=>` is a comparison
    // or an arrow (`!=`, `<=`, `>=` never match: their first character sits before the `=`).
    const lead = assign === 'any' ? '(?:^|[^A-Za-z0-9_$.]|window\\.)' : '\\bwindow\\.';
    const match = new RegExp(`${lead}${name}\\s*=${skipComparisons ? '(?![=>])' : ''}\\s*`).exec(text);
    if (!match) return undefined;
    const start = match.index + match[0].length;
    if (kind !== 'object' && text[start] === '"') {
        const lit = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(start));
        if (!lit) return undefined;
        try { return JSON.parse(lit[0]); } catch { return undefined; }
    }
    if (kind === 'string' || !(text[start] === '{' || (assign === 'any' && text[start] === '['))) return undefined;
    const opens = arrays ? '{[' : '{';
    const closes = arrays ? '}]' : '}';
    let depth = 0; let inString = false; let escape = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (escape) escape = false;
            else if (c === '\\') escape = true;
            else if (c === '"') inString = false;
            continue;
        }
        if (c === '"') inString = true;
        else if (opens.includes(c)) { if (++depth > DEPTH_MAX) throw tooDeep(); }
        else if (closes.includes(c)) {
            if (--depth === 0) {
                try { return JSON.parse(text.slice(start, i + 1)); } catch { return undefined; }
            }
        }
    }
    return undefined;
}

/** { valueName: value } for each name found; never null (a page with none gives {}). */
function scriptValues(text, names, opts = {}) {
    const out = {};
    for (const [key, name] of Object.entries(names || {})) {
        const v = scriptValue(text, name, opts);
        if (v !== undefined) out[key] = v;
    }
    return out;
}

module.exports = { scriptValue, scriptValues, DEPTH_MAX, NAME, VALUE_NAME };
