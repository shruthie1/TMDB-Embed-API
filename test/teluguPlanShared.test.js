'use strict';
// One Telugu label plan on server and app: the cases in
// fixtures/multimovies/telugu-plan-cases.json also drive the app's
// TeluguPlanSharedTest.kt. Review of app 1.2.110 (2026-12-26), fault 3:
// [[A 1080p, B 480p header tam], [C]] lost Telugu on all three rows once the
// tam file was taken out of the listing; at b2f8b37 A kept it.
const { test } = require('node:test');
const assert = require('node:assert');
const mm = require('../providers/multimovies');
const { sources, cases } = require('./fixtures/multimovies/telugu-plan-cases.json');

const urlOf = (id) => (sources[id].kind === 'mp4' ? `https://bcdnt.example/${id}.mp4?sign=x` : `https://proxy.vidbolt.test/m/${id}?f=.m3u8`);
const srcOf = (id) => ({ url: urlOf(id), ...sources[id] });

for (const c of cases) {
    test(`shared Telugu plan: ${c.name}`, () => {
        const lists = c.lists.map((l) => l.map(srcOf));
        const ev = new Map(Object.entries(c.evidence).map(([id, lang]) => [mm.masterKey(urlOf(id)), { ok: true, lang, header: 'mp4' }]));
        const plan = mm.mpdLanguagePlan(lists, ev);
        const got = Object.fromEntries(Object.keys(c.expect).map((id) => [id, plan.sources.get(mm.masterKey(urlOf(id))).language]));
        assert.deepStrictEqual(got, c.expect);
    });
}
