'use strict';
// Step part "catalogue" (wave 4 part D): catalogue search and late answers.
// Keys and checks: catalogueKeys.js. Points: findTitle (catalogueFind.js), sourceDone and
// finishRows (lateSteps.js, then the catalogue language note). Hook: decrypt.aesCbcSessionKey
// (body in, JSON out; key = session value + one config field, decode.keyPart).
// Contract: moves/w4-design/INTERFACE.md. No server names here.
const K = require('./catalogueKeys');
const { findTitle } = require('./catalogueFind');
const late = require('./lateSteps');
const rowLength = require('../../../lib/media/rowLength');
const { aesCbcSessionKey } = require('../hooks/aesCbcSessionKey');

/** The catalogue's first language, noted on each returned row (lengthProof.catalogueLanguage). */
function noteLanguage(ctx, rows) {
    const lang = ctx.title.catalogueLanguage;
    if (lang) for (const r of rows) if (r && r.url) rowLength.noteCatalogueLanguage(r.url, lang);
}

async function finishRows(s, ctx, rows) {
    const out = await late.finishRows(s, ctx, rows);
    if (!out.obsolete) noteLanguage(ctx, rows);
    return out;
}

module.exports = {
    name: 'catalogue',
    owns: ['find.titleSearch.catalogue', 'find.titleSearch.otherNames', 'find.seasonAsItem', 'pageProof.tieBreak',
        'decode.body.dataField', 'decode.body.bigIds', 'late.lateRows', 'lengthProof.catalogueLanguage'],
    checkKeys: (src, c) => K.checkKeys(src, c),
    settingsOf: (src) => K.settingsOf(src),
    valuesBefore: (src) => K.valuesBefore(src),
    queryValues: (src) => K.queryValues(src),
    provesTitle: (src) => K.provesTitle(src),
    hooks: { decode: { [K.HOOK]: { fn: aesCbcSessionKey, takes: 'body', about: 'AES-CBC body, key = session value + a config key part (decode.keyPart), iv = key' } } },
    steps: { findTitle, sourceDone: late.sourceDone, finishRows },
};
