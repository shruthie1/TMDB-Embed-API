'use strict';
// Engine 3 block validation (providers/types/jsonSourceBlocksCheck.js) against the
// shared case file records3.json and the exact texts of the frozen SPEC,
// sections 2 and 4. Runtime behaviour is tested in engineShared.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonSource = require('../providers/types/json-source');
const { checkBlocks, builtBlocks } = require('../providers/types/jsonSourceBlocksCheck');
const STEPS = require('../providers/types/jsonSourceSteps');

const records3 = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/engine-shared/records3.json'), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const errorsOf = (record) => { const m = errorOf(record); return m === null ? [] : m.replace(`${record.id}: `, '').split('; '); };

test.describe('records3.json validation', () => {
    for (const c of records3.cases) {
        const blocks = [...(Array.isArray(c.expected) ? c.expected : [c.expected]), c.expectedDevice].filter(Boolean);
        const want = blocks.find((e) => e.outcome === 'invalid');
        test(c.name, () => {
            const msg = errorOf(c.record);
            if (!want) return assert.equal(msg, null, `${c.name} must be valid`);
            assert.ok(msg, `${c.name} must be invalid`);
            assert.ok(msg.includes(`${want.invalid.path}:`), `names ${want.invalid.path}: ${msg}`);
            if (want.invalid.contains) assert.ok(msg.includes(want.invalid.contains), msg);
        });
    }
});

// A small valid engine 3 master record to vary.
const base = (src = {}, rec = {}) => ({ id: 'fx3c', label: 'Fx3C', type: 'json-source', state: 'testing', checks: { runtime: true }, hostRoutes: [], ...rec,
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.t.example',
        requests: [{ name: 'page', url: '{base}/p/{tmdb}' }], pick: { item: '', titleId: 'id' }, output: 'master',
        fields: { list: 'masters', url: 'url' }, ...src } });
const only = (src, rec) => errorsOf(base(src, rec));

test('the base record is valid, and an empty built block is off', () => {
    assert.deepEqual(only(), []);
    for (const k of ['gate', 'ids', 'hosts', 'find', 'pageProof', 'lengthProof', 'heal']) assert.deepEqual(only({ [k]: {} }), [], k);
});

// Wave 0 fault 8: no hand-kept lists. An unbuilt block or key is an unknown field;
// source.find.mode and sources.mode race/phased keep "not built yet" (saved cases check them).
// Wave 4: a key a step part owns (providers/types/steps) is built by that part; these lists skip it.
const STEP_PARTS = require('../providers/types/jsonSourceSteps');
const partOwns = (p) => STEP_PARTS.ownerOf(p.replace(/^source\./, '')) !== null;
test('section 4: whole blocks and keys not built give "<path>: unknown field"', () => {
    // Wave 2 built languages, verify, finish, gate.episodeRequired, hosts.walk, pick.notHereWhen, decode.field (moves/wave2/keys.md).
    // Wave 3 built late, delegate, find.catalogueLink, pageProof.listedMarker (test/engine3Wave3Delegate.test.js).
    for (const k of ['session', 'throttle', 'playback'].filter((x) => !partOwns(x))) assert.deepEqual(only({ [k]: {} }), [`source.${k}: unknown field`], k);
    const cases = [
        [{ gate: { accepts: {} } }, 'source.gate.accepts'],
        [{ ids: { titleYear: 1 } }, 'source.ids.titleYear'], [{ ids: { otherNames: 1 } }, 'source.ids.otherNames'],
        [{ hosts: { list: [] } }, 'source.hosts.list'], [{ hosts: { pairs: 1 } }, 'source.hosts.pairs'],
        [{ hosts: { rediscover: 1 } }, 'source.hosts.rediscover'],
        [{ find: { steps: [] } }, 'source.find.steps'],
        [{ find: { catalogueFile: 1 } }, 'source.find.catalogueFile'], [{ find: { perItem: 1 } }, 'source.find.perItem'], [{ find: { seasonAsItem: 1 } }, 'source.find.seasonAsItem'],
        [{ decode: { hook: 'sealedPage', secretRef: 'x' } }, 'source.decode.secretRef'],
        [{ pick: { item: '', titleId: 'id', retryWhen: 1 } }, 'source.pick.retryWhen'],
        // pick.dropWhen left this list in wave 1 (K5, built).
        [{ pick: { item: '', titleId: 'id', dropCodecs: 1 } }, 'source.pick.dropCodecs'],
        [{ pick: { item: '', titleId: 'id', sourceKey: 1 } }, 'source.pick.sourceKey'],
        // Wave 3 built ids.absoluteEpisode, pageProof.idCrossCheck, seasonName and listedMarker.
        [{ pageProof: { tieBreak: 1 } }, 'source.pageProof.tieBreak'],
        [{ sources: { mode: 'all', learnOrder: true } }, 'source.sources.learnOrder'], [{ sources: { mode: 'all', sourceCoolDown: 1 } }, 'source.sources.sourceCoolDown'],
        [{ lengthProof: { runtime: 1 } }, 'source.lengthProof.runtime'],
        ...['host', 'key', 'path', 'headerProfile', 'catalogue', 'device'].map((k) => [{ heal: { [k]: 1 } }, `source.heal.${k}`]),
    ];
    for (const [src, p] of cases.filter(([, x]) => !partOwns(x))) assert.ok(only(src).includes(`${p}: unknown field`), `${p}: ${only(src)}`);
    for (const [src, p] of [[{ ids: { absoluteEpisode: 1 } }, 'source.ids.absoluteEpisode'], [{ pageProof: { idCrossCheck: 1 } }, 'source.pageProof.idCrossCheck'], [{ pageProof: { seasonName: 1 } }, 'source.pageProof.seasonName']]) {
        assert.ok(only(src).some((m) => m.startsWith(`${p}:`) && !m.includes('unknown field')), `${p}: ${only(src)}`);
    }
    assert.deepEqual(only({ hosts: { followMove: { sameNamePattern: 'x' } } }), ['source.hosts.followMove: an empty object']);
    for (const [src, p] of [[{ find: { mode: 'x' } }, 'source.find.mode'], [{ sources: { mode: 'race' } }, 'source.sources.mode'], [{ sources: { mode: 'phased' } }, 'source.sources.mode']].filter(([src]) => !(src.sources && STEP_PARTS.modeOwner(src.sources.mode)))) {
        assert.ok(only(src).includes(`${p}: not built yet`), `${p}: ${only(src)}`);
    }
    assert.deepEqual(only({ gate: { nope: 1 } }), ['source.gate.nope: unknown field']);
});

test('engine 2 is unchanged: a block is an unknown field there', () => {
    const rec = base({ engine: 2, gate: { coolDown: {} } });
    assert.deepEqual(errorsOf(rec), ['source.gate: unknown field']);
    const pick = base({ engine: 2, pick: { item: '', titleId: 'id', answerOk: 'ok' } });
    assert.deepEqual(errorsOf(pick), ['source.pick.answerOk: unknown field']);
});

test('section 2 exact texts', () => {
    // Without a step part, as today (a loaded part may own some of these keys).
    const undo = STEPS._use([]);
    try {
        const cases = [
            [{ sources: { mode: 'all', on: 'phone' } }, "source.sources.on: one of 'server', 'device', 'both'"],
            [{ gate: { coolDown: 5 } }, 'source.gate.coolDown: an object { maxSec }'],
            [{ gate: { coolDown: { maxSec: 86401 } } }, 'source.gate.coolDown.maxSec: whole seconds 1 to 86400'],
            [{ ids: { imdb: { required: true, optional: true } } }, 'source.ids.imdb: one of { required: true } or { optional: true, fallback }'],
            [{ ids: { imdb: { optional: true } } }, 'source.ids.imdb.fallback: required with optional'],
            [{ ids: { imdb: { optional: true, fallback: 'x-{title}' } } }, 'source.ids.imdb.fallback: only {tmdb} {season} {episode}'],
            [{ ids: { imdb: { required: true, waitMs: 0 } } }, 'source.ids.imdb.waitMs: whole milliseconds 1 to 4000'],
            [{ accepts: { movie: true, tv: false, id: 'imdb' }, requests: [{ name: 'page', url: '{base}/p/{imdb}' }], ids: { imdb: { optional: true, fallback: 'tmdb-{tmdb}' } } },
                'source.ids.imdb.optional: not with accepts.id imdb: the title id must exist'],
            [{ find: { retry: 1 } }, 'source.find.retry: an object { on, times, delayMs }'],
            [{ find: { retry: { on: 'timeout', times: 1 } } }, "source.find.retry.on: only 'reset'"],
            [{ find: { retry: { on: 'reset', times: 1, delayMs: 1001 } } }, 'source.find.retry.delayMs: whole milliseconds 0 to 1000'],
            [{ hosts: { followMove: { a: 1 } } }, 'source.hosts.followMove: an empty object'],
            [{ hosts: { relays: { from: 'r', list: ['https://a.example'] } } }, 'source.hosts.relays: { from, max } or { list }'],
            [{ hosts: { relays: { from: 'r', max: 5 } } }, 'source.hosts.relays.max: 1 to 4'],
            [{ hosts: { relays: { list: ['https://a.example:8443'] } } }, 'source.hosts.relays.list: 1 to 4 https origins with no path'],
            [{ hosts: { relays: { list: ['https://a.example'] }, badHostMs: -1 } }, 'source.hosts.badHostMs: whole milliseconds 0 to 86400000'],
            [{ requests: [{ name: 'page', url: '{base}/p/{tmdb}', extract: { from: 'html' } }] }, "source.requests.0.extract.from: one of 'json', 'next-rsc', 'pattern', 'script'"],
            [{ requests: [{ name: 'page', url: '{base}/p/{tmdb}', extract: { from: 'script', names: {} } }] }, 'source.requests.0.extract.names: 1 to 3 { valueName: NAME }'],
            [{ decode: { hook: 'sealedPage', into: 'a.b' } }, 'source.decode.into: one field name'],
            [{ decode: { hook: 'sealedPage', maxIterations: 0 } }, 'source.decode.maxIterations: 1 to 1000000'],
            [{ pick: { item: '', titleId: 'id', answerOk: 'a..b' } }, 'source.pick.answerOk: a dotted path'],
            [{ pick: { item: '' }, pageProof: { idOnPage: { path: 'id', whenPresent: [] } } }, 'source.pageProof.idOnPage.whenPresent: 1 to 3 dotted paths'],
            [{ pageProof: { episodeOnPage: { episode: 'e' } } }, 'source.pageProof.episodeOnPage.season: required'],
            [{ pageProof: { sameTitle: { yearSlack: 2 } } }, 'source.pageProof.sameTitle.yearSlack: 0 or 1'],
            [{ pageProof: { sameTitle: {} } }, 'source.pageProof.sameTitle: needs find.titleSearch on the same side'],
            [{ pageProof: { sameTitle: { minScore: 1 } } }, 'source.pageProof.sameTitle.minScore: unknown field'],
            [{ find: { titleSearch: { step: 'nope', list: 'l', title: 't' } }, pageProof: { sameTitle: {} } }, 'source.find.titleSearch.step: names a step in requests'],
            [{ find: { titleSearch: { step: 'page', list: 'l', title: 't' } }, pageProof: { sameTitle: {} } }, 'source.find.titleSearch.step: its url needs {title}'],
            [{ requests: [{ name: 'page', url: '{base}/s?q={title}', choose: { list: 'l', where: [{ path: 'id', equals: '{tmdb}' }] } }],
                find: { titleSearch: { step: 'page', list: 'l', title: 't' } }, pageProof: { sameTitle: {} } },
            'source.find.titleSearch.step: that step has choose: titleSearch picks the item'],
            [{ find: { titleSearch: { step: 'page', list: 'l', title: 't', otherNames: true } }, pageProof: { sameTitle: {} } }, 'source.find.titleSearch.otherNames: unknown field'],
            [{ sources: { mode: 'fast' } }, "source.sources.mode: one of 'all', 'inTurn', 'hedge'"],
            [{ output: 'files', fields: { list: 'f', url: 'u' }, sources: { mode: 'all' } }, 'source.sources.mode: only with output master or sources.askEach'],
            [{ sources: { mode: 'all', afterMs: 500 } }, 'source.sources.afterMs: only with mode hedge'],
            [{ requests: [{ name: 'page', url: '{base}/p/{tmdb}', take: { src: 'x' } }, { name: 'more', url: '{base}/m/{v.src}' }],
                sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'more' } } }, 'source.sources.askEach.as: a value name not taken by a step'],
            [{ sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'nope' } } }, 'source.sources.askEach.fromStep: names a step in requests after the titleSearch step'],
            [{ sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'page', plain: true } } }, 'source.sources.askEach.plain: unknown field'],
            [{ fields: { list: 'masters', url: 'url', thumbs: { sprite: 's' } } }, 'source.fields.thumbs.vtt: required'],
            [{ lengthProof: { pageRuntime: ['a', 'b', 'c'] } }, 'source.lengthProof.pageRuntime: 1 to 2 dotted paths'],
            [{ lengthProof: { perSource: 'yes' } }, 'source.lengthProof.perSource: true or false'],
            [{ hosts: { followMove: {} }, heal: { redirectMove: { a: 1 } } }, 'source.heal.redirectMove: an empty object'],
        ];
        for (const [src, text] of cases) assert.ok(only(src).includes(text), `${text}\n  got: ${only(src).join(' | ')}`);
        const hooked = { hooks: { find: 'x' } };
        const c = { errs: [], err(p, m) { this.errs.push(`${p}: ${m}`); } };
        checkBlocks({ ...hooked, find: { retry: { on: 'reset', times: 1 } }, hosts: { followMove: {} }, sources: { mode: 'all' } }, c);
        for (const t of ['source.find.retry: not with hooks.find', 'source.hosts.followMove: not with hooks.find', 'source.sources: not with hooks.find']) assert.ok(c.errs.includes(t), t);
    } finally { undo(); }
});

test('decode.secrets counts a secret as used; idOnPage is series proof', () => {
    const rec = base({ accepts: { movie: true, tv: true, id: 'tmdb' }, requests: [{ name: 'page', url: { movie: '{base}/p/{tmdb}', tv: '{base}/t/{tmdb}/{season}/{episode}' } },
    ], pick: { item: '' }, pageProof: { idOnPage: { path: 'id' } }, secrets: { seal: 'FX3C_SEAL' }, decode: { hook: 'sealedPage', secrets: ['seal'] } }, { resolveOn: 'server' });
    assert.deepEqual(errorsOf(rec), []);
    const noProof = clone(rec); delete noProof.source.pageProof;
    assert.ok(errorsOf(noProof).some((e) => e.startsWith('source.pick.titleId: a series needs proof')));
    const unused = clone(rec); delete unused.source.decode;
    assert.ok(errorsOf(unused).includes('source.secrets.seal: not used by any template or hook'));
});

test('builtBlocks: off by default, defaults filled, frozen, on per side', () => {
    const off = builtBlocks(base().source);
    assert.equal(off.gate.coolDown, null);
    assert.equal(off.ids.imdb, null);
    assert.equal(off.find.retry, null);
    assert.equal(off.hosts.followMove, false);
    assert.equal(off.hosts.relays, null);
    assert.equal(off.decode, null);
    assert.equal(off.sources, null);
    assert.equal(off.heal.redirectMove, false);
    assert.equal(off.lengthProof.perSource, false);
    assert.equal(off.fields.thumbs, null);
    assert.ok(Object.isFrozen(off) && Object.isFrozen(off.gate));

    const hc = records3.cases.find((c) => c.name === 'hc-rrr-v1-page').record.source;
    const b = builtBlocks(hc);
    assert.deepEqual(b.gate.coolDown, { maxSec: 86400, defaultSec: 60, dailyLimit: false, quotaSec: null, fromBody: false });
    assert.deepEqual(b.ids.imdb, { required: false, optional: true, fallback: 'tmdb-{tmdb}', waitMs: 1500 });
    assert.deepEqual(b.find.retry, { times: 3, delayMs: 100 });
    assert.deepEqual(b.hosts.relays, { from: 'decoded.relays', max: 3 });
    assert.equal(b.hosts.badHostMs, 43200000);
    assert.deepEqual(b.decode, { on: 'both', hook: 'sealedPage', into: 'decoded', secrets: ['seal', 'sealOld'], maxIterations: 1000000 });
    assert.equal(b.pick.answerOk, 'play.ok');
    assert.deepEqual(b.pageProof.idOnPage, { path: 'item.tmdb_id', required: true, whenPresent: ['movie.tmdb_id'] });
    assert.deepEqual(b.fields.thumbs, { vtt: 'thumbs.vtt', sprite: 'thumbs.sprite' });
    assert.deepEqual(b.scripts, { 0: { play: '__PA_PLAY__', sealKey: '__PA_SEAL_KEY__' } });
    assert.equal(b.sources.mode, 'inTurn');
    assert.equal(b.heal.redirectMove, true);

    const dev = builtBlocks(hc, { side: 'device' });
    assert.equal(dev.sources, null);
    assert.equal(dev.heal.redirectMove, false);
    assert.deepEqual(dev.gate.coolDown, { maxSec: 86400, defaultSec: 60, dailyLimit: false, quotaSec: null, fromBody: false });

    const mix = builtBlocks(records3.cases.find((c) => c.name === 'mix-titlesearch-hedge-relays').record.source);
    assert.deepEqual(mix.hosts.relays, { list: ['https://r1.mix.example'] });
    assert.deepEqual(mix.sources.askEach, { as: 'src', list: ['s1', 's2', 's3'], fromStep: 'sources', fromIndex: 1 });
    assert.equal(mix.sources.afterMs, 1500);
    assert.deepEqual(mix.find.titleSearch, { step: 'search', stepIndex: 0, list: 'results', title: 'name', year: 'year', spellings: null });
    assert.deepEqual(mix.pageProof.sameTitle, { yearSlack: 1 });
});
