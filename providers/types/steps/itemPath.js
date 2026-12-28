'use strict';
// A dotted path whose step may pick a list item by a value: `data.episodes[id={v.episode}].tracks` reads the
// first item of `episodes` whose `id` (as text) equals the value `episode`. A plain path reads as before.
// Helper of the step parts (not a part: no number in the file name). No server names here.

const isObj = (v) => v !== null && typeof v === 'object';
const NAME = '[A-Za-z_][A-Za-z0-9_]*';
const STEP = `(?:${NAME}|[0-9]+)(?:\\[${NAME}=\\{v\\.[a-z][a-zA-Z0-9]{0,19}\\}\\])?`;
const ITEM_PATH = new RegExp(`^${NAME}(?:\\[${NAME}=\\{v\\.[a-z][a-zA-Z0-9]{0,19}\\}\\])?(?:\\.${STEP})*$`);
const PICK = /^([^[]+)(?:\[([^=]+)=\{v\.([^}]+)\}\])?$/;

/** True when `p` is a dotted path, with or without item picks. */
const isItemPath = (p) => typeof p === 'string' && p.length <= 200 && ITEM_PATH.test(p);

/** The value names an item path reads ([] for a plain path). */
const valuesOf = (p) => [...String(p).matchAll(/\{v\.([a-z][a-zA-Z0-9]{0,19})\}/g)].map((m) => m[1]);

/** Reads `p` in `root`; a pick with no value or no matching item gives undefined. */
function itemAt(root, p, values = {}) {
    let x = root;
    for (const step of String(p || '').split(/\.(?![^[]*\])/).filter(Boolean)) {
        const m = PICK.exec(step);
        if (!m || !isObj(x)) return undefined;
        x = x[m[1]];
        if (!m[2]) continue;
        const want = values[m[3]];
        if (!Array.isArray(x) || want === undefined || want === null) return undefined;
        x = x.find((it) => isObj(it) && it[m[2]] !== undefined && it[m[2]] !== null && String(it[m[2]]) === String(want));
    }
    return x;
}

module.exports = { isItemPath, valuesOf, itemAt };
