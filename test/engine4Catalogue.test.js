'use strict';
// Step part "catalogue" (wave 4 part D): helpers checked against the current code
// (providers/castletv.js, providers/multimovies.js) on the same inputs. That code was removed
// after 67612af: its answers are frozen (test/helpers/frozen.js). No key value appears here:
// the configured key part is read from the record.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

const hook = require('../providers/types/hooks/aesCbcSessionKey');
const M = require('../providers/types/steps/catalogueMatch');
const T = require('../providers/types/steps/catalogueTieBreak');
const S = require('../providers/types/steps/catalogueSeason');
const L = require('../providers/types/steps/lateRows');
const records = require('../lib/providers/records');
const frozen = require('./helpers/frozen')('engine4Catalogue');
const castle = {
    _deriveKey: (s) => frozen.call('castletv.deriveKey', s),
    _internal: {
        castleYear: (row) => frozen.call('castletv.castleYear', row),
        matchCastleRows: (rows, title, o) => frozen.call('castletv.matchCastleRows', rows, title, o),
    },
};
const books = require('../providers/types/jsonSourceBooks');
const tm = require('../utils/titleMatch');

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const seal = (text, key) => { const c = crypto.createCipheriv(`aes-${key.length * 8}-cbc`, key, key); return Buffer.concat([c.update(text, 'utf8'), c.final()]).toString('base64'); };
// Fixed, so the frozen answers of the old key derive can be looked up.
const SESSION = Buffer.from('c8-session-1').toString('base64');
const PART = 'abcdef'; // a made-up key part, not the configured one
const ctxOf = (body = {}, values = { session: SESSION }) => ({
    source: { decode: { hook: 'decrypt.aesCbcSessionKey', body, keyPart: { field: 'keyPart', bytes: 16 } } },
    values, config: (f) => { assert.strictEqual(f, 'keyPart'); return PART; },
});

// ---- C8: key derive and AES-128-CBC, iv = key ------------------------------------------------

test('C8: key bytes equal the current derive for the configured key part', () => {
    const keySuffix = records.get('castletv').config.keySuffix;
    for (const len of [4, 12, 16, 24]) {
        const s = Buffer.alloc(len, len * 7 + 1).toString('base64');
        assert.ok(hook.keyBytes(s, keySuffix).equals(castle._deriveKey(s)), `session of ${len} bytes`);
    }
});

test('C8: short key zero-padded, long key cut to 16', () => {
    assert.deepStrictEqual([...hook.keyBytes(Buffer.from([1, 2]).toString('base64'), 'ab')], [1, 2, 97, 98, ...Array(12).fill(0)]);
    assert.strictEqual(hook.keyBytes(crypto.randomBytes(30).toString('base64'), PART).length, 16);
});

test('C8: hook decrypts a whole-body cipher to JSON', () => {
    const key = hook.keyBytes(SESSION, PART);
    assert.deepStrictEqual(hook.aesCbcSessionKey(seal('{"code":200,"data":{"rows":[]}}', key), ctxOf()), { code: 200, data: { rows: [] } });
});

test('C8: wrong key is a key error, an HTML page is not ciphertext, no session value is a key error', () => {
    const other = hook.keyBytes(crypto.randomBytes(12).toString('base64'), PART);
    assert.throws(() => hook.aesCbcSessionKey(seal('{"a":1}', other), ctxOf()), (e) => e.keyError === true);
    assert.throws(() => hook.aesCbcSessionKey('<html>gone</html>', ctxOf()), (e) => e.notCiphertext === true);
    assert.throws(() => hook.aesCbcSessionKey('AAAA', ctxOf({}, {})), (e) => e.keyError === true && /session value/.test(e.message));
});

// ---- C10: cipher from data or raw; C7: big ids --------------------------------------------------

test('C10: data string vs raw body (dataField)', () => {
    const key = hook.keyBytes(SESSION, PART);
    const c = seal('{"x":1}', key);
    assert.deepStrictEqual(hook.aesCbcSessionKey(JSON.stringify({ code: 200, data: c }), ctxOf({ dataField: 'data' })), { x: 1 });
    assert.deepStrictEqual(hook.aesCbcSessionKey(` ${c}\n`, ctxOf({ dataField: 'data' })), { x: 1 });
    assert.strictEqual(hook.cipherOf('{"data":{"a":1}}', 'data'), '{"data":{"a":1}}', 'an object data field is not the cipher');
    assert.strictEqual(hook.cipherOf(JSON.stringify({ data: c }), null), JSON.stringify({ data: c }), 'no dataField: the body');
});

test('C7: 16+ digit id kept (bigIds), shorter numbers stay numbers', () => {
    const key = hook.keyBytes(SESSION, PART);
    const c = seal('{"id":9764423780573249,"n":[1234567890123456789],"small":123}', key);
    assert.deepStrictEqual(hook.aesCbcSessionKey(c, ctxOf({ bigIds: true })), { id: '9764423780573249', n: ['1234567890123456789'], small: 123 });
    assert.strictEqual(hook.aesCbcSessionKey(c, ctxOf({})).id, 9764423780573248, 'without bigIds the id loses its last digit');
});

// ---- C23, C35: year forms and catalogue match --------------------------------------------------

test('C35: row year equals the current reader on every form', () => {
    const forms = [1745971200000, '1745971200000', 1745971200, '1745971200', '2026', 2026, '2026-04-30T00:00:00Z', 'Apr 30 2026',
        '', null, undefined, 'soon', 0, -5, '1800', '3999', 12.5];
    for (const v of forms) assert.strictEqual(M.rowYear(v), castle._internal.castleYear({ publishTime: v }), `form ${JSON.stringify(v)}`);
});

const ROWS = [
    { id: '1', title: 'Jersey', publishTime: Date.UTC(2022, 3, 22) },
    { id: '2', title: 'Jersey', publishTime: Date.UTC(2019, 3, 19) },
    { id: '3', title: 'Jersey Boys', publishTime: Date.UTC(2014, 5, 1) },
    { id: '4', title: 'Dhoo tha', publishTime: Date.UTC(2023, 11, 1) },
];

test('C23: match with year slack 1 equals the current matcher (films, series, far year, joined words)', () => {
    const cases = [['Jersey', 2019, false], ['Jersey', 2020, false], ['Jersey', 2017, false], ['Jersey', null, false], ['Jersey', 2017, true], ['Dhootha', 2023, true], ['Nothing', 2020, false]];
    for (const [title, year, series] of cases) {
        const want = castle._internal.matchCastleRows(ROWS, title, { year, series }).map((r) => r.id);
        const got = M.matchRows(ROWS, title, { year, series, yearSlack: 1, yearPath: 'publishTime' }).map((r) => r.id);
        assert.deepStrictEqual(got, want, `${title} ${year} ${series}`);
    }
});

test('C23: a year-far exact title is reported, never taken', () => {
    assert.deepStrictEqual(M.matchRows(ROWS, 'Jersey', { year: 2016, yearPath: 'publishTime' }), []);
    const far = M.farYearRow(ROWS, 'Jersey', { year: 2016, yearPath: 'publishTime' });
    assert.strictEqual(far.row.id, '1');
    assert.strictEqual(far.year, 2022);
    assert.strictEqual(M.farYearRow(ROWS, 'Jersey', { year: 2016, yearPath: 'publishTime', series: true }), null);
});

test('C23: spellings asked in order, first non-empty answer wins', async () => {
    const asked = [];
    const r = await M.firstRows(['Ā one', 'A one', 'A one 2020'], async (k) => { asked.push(k); return k === 'A one' ? [{ title: 'A one' }] : []; });
    assert.deepStrictEqual(asked, ['Ā one', 'A one']);
    assert.strictEqual(r.spelling, 'A one');
    assert.deepStrictEqual(await M.firstRows(['x'], async () => []), { rows: [], spelling: null });
});

// ---- C24: other names ----------------------------------------------------------------------------

const TMDB_K = { title: 'Kara', original_title: 'கர', original_language: 'ta', release_date: '2026-04-30', production_countries: [{ iso_3166_1: 'IN' }],
    alternative_titles: { titles: [{ iso_3166_1: 'IN', title: 'Kara Thiruttu' }, { iso_3166_1: 'US', title: 'Kara' }] } };

test('C24: other-name search equals the current one (exact year first, then one off, row must state a year)', async () => {
    const rowsBy = { 'Kara Thiruttu': [{ id: 'a', title: 'Kara Thiruttu', publishTime: Date.UTC(2027, 0, 1) }, { id: 'b', title: 'Kara Thiruttu', publishTime: Date.UTC(2026, 4, 1) }, { id: 'c', title: 'Kara Thiruttu' }] };
    const search = async (n) => rowsBy[n] || [];
    const got = await M.byOtherNames(TMDB_K, 2026, search, { yearPath: 'publishTime' });
    // ['b'] is what the CastleTV matchByOtherNames gave at 67612af on these rows.
    assert.deepStrictEqual(got.matches.map((r) => r.id), ['b']);
    assert.strictEqual(got.name, 'Kara Thiruttu');
});

test('C24: names under 6 letters and English films search no other name', async () => {
    let asked = 0;
    const search = async () => { asked++; return []; };
    assert.strictEqual(await M.byOtherNames({ ...TMDB_K, alternative_titles: { titles: [{ iso_3166_1: 'IN', title: 'D54' }] } }, 2026, search, { yearPath: 'publishTime' }), null);
    assert.strictEqual(await M.byOtherNames({ ...TMDB_K, original_language: 'en' }, 2026, search, { yearPath: 'publishTime' }), null);
    assert.strictEqual(asked, 0);
    assert.deepStrictEqual(tm.otherNames({ ...TMDB_K, alternative_titles: { titles: [{ iso_3166_1: 'IN', title: 'D54' }] } }), []);
});

// ---- C25: tie break ------------------------------------------------------------------------------

const LEO_ROWS = [
    { id: '7223864306456576', title: 'Leo', countries: ['Australia', 'United States'] },
    { id: '7119084510617600', title: 'Leo', countries: ['India'] },
];
const LEO_DETAILS = {
    '7223864306456576': { countries: ['Australia', 'United States'], episodes: [{ id: 'a', duration: 6407 }] },
    '7119084510617600': { countries: ['India'], firstLanguage: 'Tamil', episodes: [{ id: 'b', duration: 9688 }] },
};
const LEO_TMDB = { title: 'Leo', release_date: '2023-09-18', runtime: 163, original_language: 'ta', production_countries: [{ name: 'India' }] };
const PATHS = { durationPath: 'episodes.0.duration', countriesPath: 'countries', languagePath: 'firstLanguage' };

test('C25: tie break picks the same row as the current code, details reused', async () => {
    const got = await T.pickSameTitle(LEO_ROWS, { detailsOf: async (r) => LEO_DETAILS[r.id], want: LEO_TMDB, paths: PATHS });
    // 7119084510617600 is the row the CastleTV pickSameTitle picked at 67612af.
    assert.strictEqual(got.row.id, '7119084510617600');
    assert.deepStrictEqual(got.details, LEO_DETAILS['7119084510617600']);
    assert.match(got.line, /picked 7119084510617600/);
});

test('C25: a tie keeps catalogue order; at most max details read', async () => {
    const same = { countries: ['India'], episodes: [{ duration: 9688 }] };
    const reads = [];
    const rows = [1, 2, 3, 4, 5, 6].map((n) => ({ id: String(n), title: 'Leo' }));
    const got = await T.pickSameTitle(rows, { detailsOf: async (r) => { reads.push(r.id); return same; }, want: LEO_TMDB, paths: PATHS, max: 4 });
    assert.strictEqual(got.row.id, '1');
    assert.deepStrictEqual(reads, ['1', '2', '3', '4']);
    assert.match(got.line, /tie, kept catalogue order \(1\)/);
});

test('C24/C25: requireEvidence: country alone gives null; a failed read with no evidence throws', async () => {
    const want = { ...LEO_TMDB, runtime: 60, original_language: 'xx' };
    const d = { countries: ['India'], episodes: [{ duration: 9688 }] };
    assert.strictEqual(await T.pickSameTitle([LEO_ROWS[1]], { detailsOf: async () => d, want, paths: PATHS, requireEvidence: true }), null);
    await assert.rejects(T.pickSameTitle([LEO_ROWS[1], LEO_ROWS[0]], { detailsOf: async (r) => { if (r.id === LEO_ROWS[0].id) throw new Error('HTTP 500'); return d; }, want, paths: PATHS, requireEvidence: true }), /HTTP 500/);
});

// ---- C26, C27: season as item, episode pick ------------------------------------------------------

test('C26: season entry names another item; same item goes on; missing season not listed only when listed', () => {
    const d = { seasons: [{ number: 1, movieId: 77 }, { number: 2, movieId: 88 }] };
    assert.deepStrictEqual(S.seasonPick(d, 2, {}, '77'), { itemId: '88' });
    assert.strictEqual(S.seasonPick(d, 1, {}, '77'), null);
    assert.match(S.seasonPick(d, 3, {}, '77').notListed, /season 3 not listed \(has 1,2\)/);
    assert.strictEqual(S.seasonPick({ seasons: [] }, 2, {}, '77'), null, 'empty season list goes on');
    assert.strictEqual(S.seasonPick({}, 2, {}, '77'), null);
});

test('C26/C27: movie gets the first episode whatever its number; series the number', () => {
    const eps = [{ id: 'e2', number: 2 }, { id: 'e1', number: 1 }];
    assert.strictEqual(S.episodePick(eps, { type: 'movie', episode: 1 }).id, 'e2');
    assert.strictEqual(S.episodePick(eps, { type: 'tv', episode: 1 }).id, 'e1');
    assert.strictEqual(S.episodePick(eps, { type: 'tv', episode: 9 }), null);
    assert.strictEqual(S.episodePick([{ number: 1 }], { type: 'movie' }), null, 'no id: none');
    assert.strictEqual(S.episodePick([], { type: 'movie' }), null);
});

// ---- M17, M66: late rows book ----------------------------------------------------------------------

test('M17: late rows kept per title with their time, evicted at titlesMax (oldest first)', () => {
    let now = 1000;
    const book = books._newBook({ ttlMs: 300000, max: 3, now: () => now });
    for (const t of ['a', 'b', 'c']) L.remember(book, t, [{ key: 'm1', row: { url: `u-${t}` }, source: 's1' }], 300000, now);
    L.remember(book, 'a', [{ key: 'm2', row: { url: 'u-a2' }, source: 's2' }], 300000, now); // a becomes newest
    L.remember(book, 'd', [{ key: 'm1', row: { url: 'u-d' }, source: 's1' }], 300000, now);
    assert.deepStrictEqual(book.keys(), ['c', 'a', 'd'], 'b (oldest written) left');
    assert.deepStrictEqual(L.rowsFor(book, 'a', 300000, now).map((e) => e.key), ['m1', 'm2']);
    now += 300001;
    assert.deepStrictEqual(L.rowsFor(book, 'a', 300000, now), [], 'expired');
});

test('M17: 500 titles: the 501st write drops the oldest', () => {
    const book = books._newBook({ ttlMs: 300000, max: 500 });
    for (let i = 0; i <= 500; i++) L.remember(book, `t${i}`, [{ key: 'k', row: { url: 'u' }, source: 's' }], 300000);
    assert.strictEqual(book.size(), 500);
    assert.strictEqual(book.has('t0'), false);
    assert.strictEqual(book.has('t500'), true);
});

test('M66: carried unless the key is in this answer or that source answered 2xx this time; copies', () => {
    const book = books._newBook({ ttlMs: 300000, max: 10 });
    L.remember(book, 't', [{ key: 'm1', row: { url: 'u1' }, source: 's1' }, { key: 'm2', row: { url: 'u2' }, source: 's2' }, { key: 'm3', row: { url: 'u3' }, source: 's3' }], 300000);
    const out = L.carry(book, 't', 300000, { seenKeys: new Set(['m3']), answeredOk: (src) => src === 's2' });
    assert.deepStrictEqual(out, [{ url: 'u1' }]);
    out[0].url = 'changed';
    assert.strictEqual(L.rowsFor(book, 't', 300000)[0].row.url, 'u1', 'the kept row is not the carried copy');
});

test('M67: partial heals only when every unheard source answered 2xx and nothing dropped', () => {
    assert.strictEqual(L.healsAll([true, true]), true);
    assert.strictEqual(L.healsAll([true, false]), false);
    assert.strictEqual(L.healsAll([true], 1), false);
    assert.strictEqual(L.healsAll([]), false);
});

// ==== Through the real engine flow (jsonSource.create(...).resolveTitle, a real local server) =========
// The part file steps/2catalogue.js runs with a stub session part (part A gives the session value in
// the real record). Answers are sealed with the made-up key part PART, never the configured one.
const http = require('node:http');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const CATALOGUE = require('../providers/types/steps/2catalogue');
const rowLength = require('../lib/media/rowLength');
const languagesLater = require('../lib/media/languagesLater');
const partialHeal = require('../lib/mmhub/partialHeal');
const classify = require('../lib/selfheal/classify');
const secretScrub = require('../lib/providers/secretScrub');
const J3 = require.resolve('../providers/types/jsonSourceBlocks');

const KEY = hook.keyBytes(SESSION, PART);
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';

/** A real local server: routes(host, path, query) gives { status, body, delayMs, raw }. The read maps https://<host> to it. */
async function localSource(routes) {
    const open = new Set();
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        const u = new URL(req.url, 'http://x');
        const r = routes(req.headers['x-host'], u.pathname, u.searchParams, req.url);
        if (r === 'hang') return;
        setTimeout(() => { if (!res.destroyed) { res.writeHead(r.status || 200); res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)); } }, r.delayMs || 0);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const seen = [];
    const read = async (url, o = {}) => {
        seen.push(url);
        const u = new URL(url);
        const signals = [AbortSignal.timeout(o.timeoutMs || 2500), ...(o.signal ? [o.signal] : []), ...(o.cancel ? [o.cancel] : [])];
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { method: o.method || 'GET', headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any(signals) });
        return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after'), url };
    };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, seen, close };
}

// The session value comes from part A in the real record; here a stub part gives it.
const SESSION_STUB = { name: 'sessionStub', owns: ['session'], checkKeys() {}, valuesBefore: (src) => (src.session ? ['session'] : []),
    settingsOf: (src) => (src.session ? {} : null), steps: { session: async () => ({ values: { session: SESSION } }) } };
const withParts = (...extra) => STEPS._use([SESSION_STUB, CATALOGUE, ...extra]);

/** A sealed answer: wrapped in { code, data: <cipher> } or the bare cipher (both forms the hook reads). */
const sealed = (obj, wrapped = true) => (wrapped ? { code: 200, data: seal(JSON.stringify(obj), KEY) } : seal(JSON.stringify(obj), KEY));
/** Sealed with digit runs kept as written (the hook must keep 16+ digit ids exact). */
const sealedText = (text) => ({ code: 200, data: seal(text, KEY) });

function catalogueRecord(id, extra = {}) {
    return { id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [], config: { keySuffix: 'record-default-unused' },
        source: { engine: 3, accepts: { movie: true, tv: true, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', session: {},
            requests: [
                { name: 'search', url: '{base}/search?c=1{v.keyword?}&t={title}', take: { rowTitle: 'title' } },
                { name: 'details', url: '{base}/details?id={v.item}', take: { answerCode: 'code' } },
                { name: 'video', url: '{base}/video?id={v.item}&ep={v.episode}' },
            ],
            find: { titleSearch: { step: 'search', list: 'rows', title: 'title',
                catalogue: { keyword: 'keyword', details: 'details', yearPath: 'publishTime', yearSlack: 1, unwrap: 'data', idPaths: ['id', 'redirectId'] },
                otherNames: { movieOnly: true } },
            seasonAsItem: { list: 'seasons', number: 'number', itemField: 'movieId', episodes: { list: 'episodes', number: 'number', id: 'id' } },
            cacheMs: { ms: 60000, steps: ['details'] } },
            pageProof: { sameTitle: {}, tieBreak: { max: 4, durationPath: 'episodes.0.duration', countriesPath: 'countries', languagePath: 'firstLanguage', movieOnly: true } },
            decode: { hook: 'decrypt.aesCbcSessionKey', body: { dataField: 'data', bigIds: true }, keyPart: { field: 'keySuffix', bytes: 16 } },
            lengthProof: { catalogueLanguage: { path: 'firstLanguage', movieOnly: true } },
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'videos', url: 'url' },
            ...extra } };
}
const depsFor = (read, details, more = {}) => ({ read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {},
    titleInfo: async () => ({ title: details.title || details.name || null, year: String(details.release_date || details.first_air_date || '').slice(0, 4) || null }),
    titleDetails: async () => details, healValue: (id, field, fb) => (field === 'keySuffix' ? PART : fb), ...more });
/** The video answer for an item and episode: one master, the answer id = the TMDB id (pick.titleId proof). */
const videoOf = (tmdb, q) => sealed({ data: { id: tmdb, videos: [{ url: `https://media.example/${q.get('id')}/${q.get('ep')}.m3u8` }] } });
const captured = async (fn) => {
    const lines = []; const keep = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = (...a) => lines.push(a.join(' '));
    try { return { out: await fn().then((v) => ({ v }), (e) => ({ e })), lines }; } finally { [console.log, console.warn, console.error] = keep; }
};
const searches = (seen) => seen.filter((u) => u.includes('/search')).map((u) => new URL(u).searchParams.get('keyword'));

test('C23, C7, C8, C10, C2: spellings in order, year slack 1, 16+ digit ids exact, both cipher forms, key part from config', async () => {
    const undo = withParts();
    const remake = '9764423780573249'; const film = '9764423780573251'; const ep = '5551234567890123457';
    const src = await localSource((host, p, q) => {
        if (host === 'media.example') return { body: MASTER };
        if (p === '/search') return q.get('keyword') === 'Jersey' ? { body: sealedText(`{"code":200,"data":{"rows":[{"id":${remake},"title":"Jersey","publishTime":${Date.UTC(2022, 3, 22)}},{"id":${film},"title":"Jersey","publishTime":${Date.UTC(2019, 3, 19)}}]}}`) } : { body: sealed({ code: 200, data: { rows: [] } }) };
        if (p === '/details') return { body: seal(`{"code":200,"data":{"episodes":[{"id":${ep},"number":1}]}}`, KEY) };
        if (p === '/video') return { body: videoOf('592898', q) };
        return { status: 404, body: '' };
    });
    try {
        const rec = catalogueRecord('fx4-cat-find');
        assert.equal(errorOf(rec), null);
        const { out, lines } = await captured(() => jsonSource.create(rec, { deps: depsFor(src.read, { title: 'Jersey', release_date: '2019-04-19', original_language: 'te' }) }).resolveTitle('592898', 'movie'));
        assert.ok(out.v, out.e && out.e.message);
        assert.deepEqual(out.v.map((r) => r.url), [`https://media.example/${film}/${ep}.m3u8`], 'the 2019 film (year slack 1 skips the 2022 remake), item and episode ids exact');
        assert.deepEqual(searches(src.seen), ['Jersey 2019', 'Jersey'], 'spellings asked in order, the first non-empty wins');
        assert.ok(src.seen.some((u) => u.includes('keyword=Jersey+2019')), 'the word goes in form encoded, as the server code sent it');
        assert.equal(src.seen.filter((u) => u.includes('/details')).length, 1, 'one details read, as today (the engine step reads the kept answer)');
        assert.ok(src.seen.some((u) => u.includes(`/details?id=${film}`)), 'the 2019 row, its 16+ digit id exact');
        assert.ok(!lines.join('\n').includes(PART) && !lines.join('\n').includes(SESSION), 'neither the key part nor the session value is logged');
        // Without bigIds the same answers lose the last digits of the ids (why the key exists).
        src.seen.length = 0;
        const plain = catalogueRecord('fx4-cat-find2');
        plain.source.decode = { ...plain.source.decode, body: { dataField: 'data' } };
        await captured(() => jsonSource.create(plain, { deps: depsFor(src.read, { title: 'Jersey', release_date: '2019-04-19' }) }).resolveTitle('592898', 'movie'));
        assert.ok(!src.seen.some((u) => u.includes(`/details?id=${film}`)));
    } finally { await src.close(); undo(); }
});

test('C2: decode.keyPart only with a body hook and a config field; the secret floor stays 8', () => {
    const undo = withParts();
    try {
        const rec = catalogueRecord('fx4-cat-kp');
        assert.equal(errorOf(rec), null);
        const without = { ...rec, source: { ...rec.source, decode: { hook: 'decrypt.aesCbc', keyPart: { field: 'keySuffix' } } } };
        assert.match(errorOf(without), /keyPart/);
        const otherHook = { ...rec, source: { ...rec.source, decode: { ...rec.source.decode, hook: 'decrypt.aesCbc' } } };
        assert.match(errorOf(otherHook), /dataField: only with decode\.hook decrypt\.aesCbcSessionKey/);
        assert.equal(secretScrub.MIN_LENGTH, 8);
    } finally { undo(); }
});

test('C25, C33: two same-title rows: details of each read, the one that fits TMDB wins, its first language noted; series take the first', async () => {
    const undo = withParts();
    rowLength._reset();
    const dets = { '7223864306456576': { countries: ['Australia', 'United States'], episodes: [{ id: 'a1', number: 1, duration: 6407 }] },
        '7119084510617600': { countries: ['India'], firstLanguage: 'Tamil', episodes: [{ id: 'b1', number: 1, duration: 9688 }], seasons: [] } };
    const src = await localSource((host, p, q) => {
        if (host === 'media.example') return { body: MASTER };
        if (p === '/search') return { body: sealed({ code: 200, data: { rows: [{ id: '7223864306456576', title: 'Leo', publishTime: Date.UTC(2023, 9, 1) }, { id: '7119084510617600', title: 'Leo', publishTime: Date.UTC(2023, 9, 19) }] } }) };
        if (p === '/details') return { body: sealed({ code: 200, data: dets[q.get('id')] }) };
        if (p === '/video') return { body: videoOf(q.get('id') === '7119084510617600' && q.get('ep') === 'b1' ? '949229' : '1', q) };
        return { status: 404, body: '' };
    });
    try {
        const rec = catalogueRecord('fx4-cat-tie');
        const leo = { title: 'Leo', release_date: '2023-10-19', runtime: 163, original_language: 'ta', production_countries: [{ name: 'India' }] };
        const { out } = await captured(() => jsonSource.create(rec, { deps: depsFor(src.read, leo) }).resolveTitle('949229', 'movie'));
        assert.ok(out.v, out.e && out.e.message);
        assert.deepEqual(out.v.map((r) => r.url), ['https://media.example/7119084510617600/b1.m3u8']);
        assert.deepEqual(src.seen.filter((u) => u.includes('/details')).map((u) => new URL(u).searchParams.get('id')).sort(), ['7119084510617600', '7223864306456576'],
            'each candidate read once; the pick reused (no third read)');
        assert.equal(rowLength.catalogueLanguageOf({ url: out.v[0].url }), 'Tamil', 'C33: the catalogue first language is noted on the row');
        // A series: no tie break, the first match, one details read; no language note.
        src.seen.length = 0;
        const tv = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-tie-tv'), { deps: depsFor(src.read, { name: 'Leo', first_air_date: '2023-10-19' }) }).resolveTitle('1', 'tv', 1, 1));
        assert.ok(tv.out.v, tv.out.e && tv.out.e.message);
        assert.deepEqual(src.seen.filter((u) => u.includes('/details')).map((u) => new URL(u).searchParams.get('id')), ['7223864306456576']);
        assert.equal(rowLength.catalogueLanguageOf({ url: tv.out.v[0].url }), null);
    } finally { await src.close(); undo(); rowLength._reset(); }
});

test('C24: no title match: the other name is searched, its row must prove itself; series never search other names', async () => {
    const undo = withParts();
    const kara = { title: 'Kara', original_title: 'கர', original_language: 'ta', release_date: '2026-04-30', runtime: 150, production_countries: [{ iso_3166_1: 'IN', name: 'India' }],
        alternative_titles: { titles: [{ iso_3166_1: 'IN', title: 'Kara Thiruttu' }] } };
    let evidence = 9000;
    const src = await localSource((host, p, q) => {
        if (host === 'media.example') return { body: MASTER };
        if (p === '/search') return { body: sealed({ code: 200, data: { rows: q.get('keyword') === 'Kara Thiruttu' ? [{ id: '31', title: 'Kara Thiruttu', publishTime: Date.UTC(2026, 4, 1) }] : [{ id: '9', title: 'Kara Boys', publishTime: Date.UTC(2026, 1, 1) }] } }) };
        if (p === '/details') return { body: sealed({ code: 200, data: { countries: ['India'], firstLanguage: 'Tamil', episodes: [{ id: 'k1', number: 1, duration: evidence }] } }) };
        if (p === '/video') return { body: videoOf('1300001', q) };
        return { status: 404, body: '' };
    });
    try {
        const run = (type) => captured(() => jsonSource.create(catalogueRecord('fx4-cat-other'), { deps: depsFor(src.read, type === 'tv' ? { ...kara, name: 'Kara', title: undefined, first_air_date: '2026-04-30' } : kara) })
            .resolveTitle('1300001', type, type === 'tv' ? 1 : null, type === 'tv' ? 1 : null));
        const { out } = await run('movie');
        assert.ok(out.v, out.e && out.e.message);
        assert.deepEqual(out.v.map((r) => r.url), ['https://media.example/31/k1.m3u8']);
        assert.deepEqual(searches(src.seen), ['Kara 2026', 'Kara Thiruttu']);
        src.seen.length = 0;
        const tv = await run('tv');
        assert.equal(tv.out.v.notListed, true);
        assert.ok(!searches(src.seen).includes('Kara Thiruttu'), 'series: no other-name search');
        // Country alone is no evidence for an other-name row: not listed. (Language off too.)
        src.seen.length = 0;
        evidence = 60;
        const weak = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-other2'), { deps: depsFor(src.read, { ...kara, original_language: 'xx' }) }).resolveTitle('1300002', 'movie'));
        assert.equal(weak.out.v.notListed, true);
    } finally { await src.close(); undo(); }
});

test('C26, C27: a season entry names its own item (second details read); a missing season is not listed only when seasons are listed', async () => {
    const undo = withParts();
    let seasons = [{ number: 1, movieId: 77 }, { number: 2, movieId: 88 }];
    const src = await localSource((host, p, q) => {
        if (host === 'media.example') return { body: MASTER };
        if (p === '/search') return { body: sealed({ code: 200, data: { rows: [{ id: '77', title: 'Dhootha', publishTime: Date.UTC(2023, 11, 1) }] } }) };
        if (p === '/details') return { body: sealed({ code: 200, data: q.get('id') === '77' ? { seasons, episodes: [{ id: 's1e3', number: 3 }] } : { episodes: [{ id: 'e1', number: 1 }, { id: 'e3', number: 3 }] } }) };
        if (p === '/video') return { body: videoOf('5000', q) };
        return { status: 404, body: '' };
    });
    const deps = depsFor(src.read, { name: 'Dhootha', first_air_date: '2023-12-01' });
    try {
        const s2 = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-season'), { deps }).resolveTitle('5000', 'tv', 2, 3));
        assert.ok(s2.out.v, s2.out.e && s2.out.e.message);
        assert.deepEqual(s2.out.v.map((r) => r.url), ['https://media.example/88/e3.m3u8']);
        assert.deepEqual(src.seen.filter((u) => u.includes('/details')).map((u) => new URL(u).searchParams.get('id')), ['77', '88'], 'two reads, as today');
        src.seen.length = 0;
        const s3 = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-season'), { deps }).resolveTitle('5000', 'tv', 3, 1));
        assert.equal(s3.out.v.notListed, true);
        assert.ok(!src.seen.some((u) => u.includes('/video')));
        seasons = [];
        const empty = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-season2'), { deps }).resolveTitle('5000', 'tv', 3, 3));
        assert.deepEqual(empty.out.v.map((r) => r.url), ['https://media.example/77/s1e3.m3u8'], 'an empty season list goes on with the item itself');
    } finally { await src.close(); undo(); }
});

test('C9: an HTTP error throws with its status, the same self-heal class as today; record limits accepted', async () => {
    const undo = withParts();
    const src = await localSource(() => ({ status: 500, body: 'oops' }));
    try {
        const rec = catalogueRecord('fx4-cat-500');
        rec.limits = { budgetMs: 20000, stepTimeoutMs: 12000 };
        assert.equal(errorOf(rec), null);
        const { out } = await captured(() => jsonSource.create(rec, { deps: depsFor(src.read, { title: 'Jersey', release_date: '2019-04-19' }) }).resolveTitle('592898', 'movie'));
        assert.ok(out.e, 'an error, not "not listed"');
        assert.equal(out.e.status, 500);
        const today = classify.explain({ message: '[CastleTV] HTTP 500: Internal Server Error' });
        assert.deepEqual(classify.explain({ message: out.e.message, status: out.e.status }), today);
        assert.deepEqual(today, { kind: 'down', rule: '5xx' });
    } finally { await src.close(); undo(); }
});

/** Today's failure for a body: the server code's own steps (base64 read, AES-128-CBC iv = key, then JSON). */
function todayError(body) {
    try {
        const key = castle._deriveKey(SESSION);
        const d = crypto.createDecipheriv('aes-128-cbc', key, key);
        JSON.parse(Buffer.concat([d.update(Buffer.from(body.trim(), 'base64')), d.final()]).toString('utf8'));
        return null;
    } catch (e) { return e; }
}

test('C8: an HTML page where the hook expects ciphertext fails with the same error class as today (drift, never a host move)', async () => {
    const undo = withParts();
    const pages = ['<html><head><title>404</title></head><body>gone</body></html>', '<!DOCTYPE html><html><body>Parked domain</body></html>', ''];
    let page = pages[0];
    const src = await localSource(() => ({ body: page }));
    try {
        for (page of pages) {
            const { out } = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-html'), { deps: depsFor(src.read, { title: 'Jersey', release_date: '2019-04-19' }) }).resolveTitle('592898', 'movie'));
            assert.ok(out.e, `an error for ${JSON.stringify(page.slice(0, 20))}`);
            assert.equal(out.e.notCiphertext, true);
            const old = page ? todayError(page) : new Error('[CastleTV] Empty response body');
            const now = classify.explain({ message: out.e.message, status: out.e.status });
            assert.deepEqual(now, classify.explain({ message: old.message }), `class for ${JSON.stringify(page.slice(0, 20))}`);
            assert.deepEqual(now, { kind: 'drift', rule: 'unexpected' });
        }
    } finally { await src.close(); undo(); }
    // Bytes that do form whole blocks fail padding: a key failure, as today.
    const blocks = Buffer.alloc(32, 1).toString('base64');
    let e = null;
    try { hook.aesCbcSessionKey(blocks, ctxOf()); } catch (x) { e = x; }
    assert.deepEqual(classify.explain({ message: e.message }), classify.explain({ message: todayError(blocks).message }));
    assert.equal(classify.explain({ message: e.message }).kind, 'key');
});

test('C22: the search reads TMDB details through deps.titleDetails; no TMDB title asks nothing', async () => {
    const undo = withParts();
    const calls = [];
    const src = await localSource(() => ({ status: 500, body: '' }));
    try {
        const deps = depsFor(src.read, { release_date: '2019-04-19' }, { titleInfo: async () => ({ title: 'Jersey', year: '2019' }), titleDetails: async (type, id) => { calls.push([type, id]); return { release_date: '2019-04-19' }; } });
        const { out } = await captured(() => jsonSource.create(catalogueRecord('fx4-cat-tmdb'), { deps }).resolveTitle('592898', 'movie'));
        assert.deepEqual(calls, [['movie', '592898']]);
        assert.equal(out.v.length, 0);
        assert.equal(out.v.notListed, true);
        assert.equal(src.seen.length, 0, 'no request');
    } finally { await src.close(); undo(); }
});

test('C3: {config.<field>.<key>} is not an engine placeholder yet (owner: shared engine, P0B-REQUESTS D7)', () => {
    const undo = withParts();
    try {
        const rec = catalogueRecord('fx4-cat-cfg');
        rec.source.requests[0].url = '{base}/film-api/{config.apiVersions.search}/search?c=1{v.keyword?}&t={title}';
        assert.notEqual(errorOf(rec), null);
    } finally { undo(); }
});

// ---- M17, M65-M68: late rows through the real engine flow ---------------------------------------

// Stub of part A's phased mode: the phase ends at a step cap; a cut source runs on and answers late.
const PHASE_STUB = { name: 'phaseStub', owns: ['session'], checkKeys() {}, settingsOf: (src) => (src.session ? { stepMs: src.session.stepMs } : null),
    runMode: { phased: async (s, ctx, runs) => {
        const results = new Array(runs.length);
        const promises = runs.map((run, i) => run(null, { outlive: 3000 }).then((rows) => { results[i] = { rows }; }, (e) => { results[i] = { e }; }));
        const timer = setTimeout(() => ctx.phase.end('step cap'), ctx.settings.stepMs);
        Promise.all(promises).then(() => ctx.phase.end('all answered'));
        await ctx.phase.ended;
        clearTimeout(timer);
        await Promise.all(promises.filter((p, i) => ctx.phase.info(i) && !ctx.phase.info(i).cut));
        const out = runs.map((r, i) => (ctx.phase.info(i) && ctx.phase.info(i).cut ? { e: Object.assign(new Error('cut'), { name: 'AbortError' }) } : results[i]));
        return require(J3).joinSources(s, out);
    } } };
const lateRecord = (id) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', session: { stepMs: 300 },
        requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'sources', url: 'url', language: 'language' },
        sources: { mode: 'phased', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' } },
        late: { lateRows: { keepMs: 300000, titlesMax: 500 } } } });
const depsOf = (read) => ({ read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {} });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

test('M17, M65, M66, M67, M68: a late row outlives the phase, joins the cached answer, is carried for the same title only, and is dropped on a config change', async () => {
    const undo = STEPS._use([PHASE_STUB, CATALOGUE]);
    const mode = {};
    const ans = (tmdb, sources) => ({ status: 200, body: { data: { id: tmdb, sources } } });
    const src = await localSource((host, p) => {
        if (host === 'media.example') return { body: MASTER };
        const [, , tmdb, which] = p.split('/');
        if (which === 'a') return ans(tmdb, [{ url: `https://media.example/${tmdb}/a.m3u8`, language: 'Tamil' }]);
        const m = mode[tmdb];
        if (m === 'fail') return { status: 500, body: 'no' };
        if (m === 'fast') return ans(tmdb, [{ url: `https://media.example/${tmdb}/c.m3u8`, language: 'Telugu' }]);
        return { ...ans(tmdb, [{ url: `https://media.example/${tmdb}/b.m3u8`, language: 'Telugu' }]), delayMs: 700 };
    });
    const heals = [];
    partialHeal.onHealed((h) => heals.push(h));
    const rec = lateRecord('fx4-late');
    const run = (tmdb) => quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle(tmdb, 'movie'));
    const urls = (rows) => rows.map((r) => r.url.split('/').slice(-2).join('/')).sort();
    try {
        assert.equal(errorOf(rec), null);
        books._reset();
        // Call 1: b is cut at the step cap (300 ms) and also outlives the answer; the answer is partial.
        const t0 = Date.now();
        const first = await run('9041');
        assert.ok(Date.now() - t0 < 650, `took ${Date.now() - t0}`);
        assert.deepEqual(urls(first), ['9041/a.m3u8']);
        assert.ok(first.upstreamError);
        await wait(1000);
        // M65: the late row joins the cached answer through its anchor url (the first call's row).
        const extra = languagesLater._extras.get('https://media.example/9041/a.m3u8');
        assert.ok(extra && extra.rows.some((r) => r.url.endsWith('/9041/b.m3u8')));
        assert.ok(extra.until - Date.now() > 290000, 'kept 5 minutes');
        // The late row keeps the language the answer gave it.
        assert.deepEqual(extra.rows.find((r) => r.url.endsWith('/b.m3u8')).languages || [extra.rows[0].language], ['Telugu']);
        // M67: every source not heard on time was cut and answered late: the partial answer heals.
        const heal = heals.find((h) => h.tmdbId === '9041');
        assert.ok(heal && heal.provider === 'fx4-late' && heal.rows.some((r) => r.url.endsWith('/b.m3u8')));
        // M66: the next call where b fails carries the kept row.
        mode['9041'] = 'fail';
        assert.deepEqual(urls(await run('9041')), ['9041/a.m3u8', '9041/b.m3u8']);
        // A source that answers 2xx this call is not carried from the book.
        mode['9041'] = 'fast';
        assert.deepEqual(urls(await run('9041')), ['9041/a.m3u8', '9041/c.m3u8']);
        // Same title only: another film gets nothing from the book.
        mode['9042'] = 'fail';
        assert.deepEqual(urls(await run('9042')), ['9042/a.m3u8']);
        // M68: a config change during the lookup makes the answer obsolete; the late row is not kept.
        const p = run('9043');
        await wait(100);
        books.clearRecord(rec.id);
        const gone = await p;
        assert.equal(gone.obsolete, true);
        // The registry throws on obsolete (registry.js:470). The part's own text is replaced by the engine's
        // partial text today: jsonSourceSteps.js:524 uses has(), which is false on a list (P0B-REQUESTS D8).
        assert.ok(gone.upstreamError);
        await wait(1000);
        mode['9043'] = 'fail';
        assert.deepEqual(urls(await run('9043')), ['9043/a.m3u8']);
        assert.ok(!languagesLater._extras.has('https://media.example/9043/a.m3u8'));
    } finally { await src.close(); undo(); }
});
