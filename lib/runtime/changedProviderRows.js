'use strict';
// Rows to keep when some providers' config changed during an aggregate
// lookup (apiServer /api/streams). Review 2026-12-19 finding 7: the old
// filter blanked every row when hybrid streams were on, and matched by
// substring (`castletvx` fell with `castletv`; a HubCloud child of a changed
// MultiMovies stayed). Now a row is dropped only when one of its ids equals a
// changed provider: its `provider`, its `providerGroup`, or a part of a
// hybrid `a+b` provider. Rows of unchanged providers always stay.

const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Registry names whose rows carry other provider names (review 2 2026-12-19
// N7): providers/Showbox.js emits 'Febbox Direct', 'Febbox FID' and 'PStream'.
const ROW_NAMES = { showbox: ['febboxdirect', 'febboxfid', 'pstream'] };

function rowIds(row) {
    const ids = String((row && row.provider) || '').split('+').map(norm).filter(Boolean);
    if (row && row.providerGroup) ids.push(norm(row.providerGroup));
    return ids;
}

/** rows minus those of `changed` providers. opts.hybrid is accepted and changes nothing. */
function dropChangedProviderRows(rows, changed, _opts = {}) {
    const gone = new Set((changed || []).map(norm).filter(Boolean));
    for (const name of [...gone]) for (const alias of ROW_NAMES[name] || []) gone.add(alias);
    if (!gone.size || !Array.isArray(rows)) return rows;
    return rows.filter((row) => !rowIds(row).some((id) => gone.has(id)));
}

module.exports = { dropChangedProviderRows, rowIds, ROW_NAMES };
