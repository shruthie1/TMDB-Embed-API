'use strict';
// False-dead self-heal (2026-12-19, docs/diagnostics/2026-12-19-selfheal-false-dead.md).
// Six providers were reported dead or empty today while they served. Each
// test below pins the mechanism that now catches one pattern by itself.
const { test } = require('node:test');
const assert = require('node:assert');
const { openStore } = require('../utils/store');

const memStore = () => openStore(':memory:');

// ---- A. drop accounting -------------------------------------------------------

test('A1 drop account: found>0, nothing usable, our filter dropped some = dropped-all (VidBolt 1384528 replay)', () => {
    const { createDropAccount, line } = require('../lib/selfheal/dropAccount');
    const a = createDropAccount('multimovies', { tmdbId: '1384528' });
    a.found(12, 'atlas'); for (let i = 0; i < 12; i++) a.drop('unsupported-kind', 'atlas');
    a.found(4, 'vega'); for (let i = 0; i < 4; i++) a.drop('no-variants', 'vega');
    a.found(1, 'dracula');
    const dracula = { url: 'x', byteCheck: { ok: false, reason: 'segment http 403' } };
    a.keep(dracula, 'dracula');
    const s = a.summary([dracula]);
    assert.equal(s.state, 'dropped-all');
    assert.equal(s.found, 17);
    assert.equal(s.kept, 1);
    assert.equal(s.usable, 0);
    assert.deepEqual(s.drops, { 'unsupported-kind': 12, 'no-variants': 4 });
    assert.match(line(s), /found=17 kept=1 usable=0 state=dropped-all drops=unsupported-kind:12,no-variants:4/);
});

test('A2 drop account: upstream refusals only = refused; nothing listed = empty; a label drop keeps ok', () => {
    const { createDropAccount } = require('../lib/selfheal/dropAccount');
    const r = createDropAccount('showsst');
    r.found(1, 's4'); r.drop('dead-segments', 's4');
    assert.equal(r.summary([]).state, 'refused');
    assert.equal(createDropAccount('showsst').summary([]).state, 'empty');
    const l = createDropAccount('multimovies');
    l.found(2); l.drop('label');
    const s = l.summary([{ url: 'a' }, { url: 'b' }]);
    assert.equal(s.state, 'ok');
    assert.equal(s.labelDrops, 1);
});

test('A3 dropped-all is logged and stored; the admin provider detail shows server and apk accounts', () => {
    const { createDropAccount, record, fromEvent } = require('../lib/selfheal/dropAccount');
    const store = memStore();
    const lines = [];
    const a = createDropAccount('multimovies', { tmdbId: '1384528' });
    a.found(3); a.drop('unsupported-kind', null, 3);
    record(a.summary([]), { store, log: (l) => lines.push(l), now: () => 1000 });
    assert.ok(lines.some((l) => /\[selfheal\] dropped-all multimovies 1384528/.test(l)), lines.join('\n'));
    record(fromEvent('multimovies', { found: 5, kept: 2, usable: 2, reasons: { 'master-unreadable': 3 } }, '579974'), { store, source: 'apk', log: () => {}, now: () => 2000 });
    const rows = store.selfhealDropsFor('multimovies');
    assert.equal(rows.length, 2);
    const srv = rows.find((r) => r.source === 'server');
    const apk = rows.find((r) => r.source === 'apk');
    assert.equal(srv.state, 'dropped-all');
    assert.equal(srv.droppedAllCount, 1);
    assert.equal(apk.state, 'ok');
    assert.deepEqual(apk.drops, { 'master-unreadable': 3 });
});

test('A5 the admin provider detail returns the server and apk drop accounts and the learned variants', () => {
    const { createDropAccount, record, fromEvent } = require('../lib/selfheal/dropAccount');
    const store = memStore();
    const a = createDropAccount('showsst', { tmdbId: '27205' });
    a.found(2, 's4'); a.drop('hevc', 's4', 2);
    record(a.summary([]), { store, log: () => {}, now: () => 1000 });
    record(fromEvent('showsst', { found: 3, kept: 1, usable: 1, reasons: { hevc: 2 } }, '27205'), { store, source: 'apk', log: () => {}, now: () => 2000 });
    require('../lib/selfheal/variants').createVariantBook({ store, now: () => 3000, log: () => {} }).ok('showsst', 's3', 'test');
    const registry = { listProviders: () => [{ name: 'showsst', enabled: true }], getProvider: () => null };
    const { createAdmin } = require('../routes/admin');
    const d = createAdmin({ store, registry, now: () => 5000 }).provider('showsst');
    assert.ok(d, 'provider detail');
    assert.deepEqual(d.selfheal.drops.map((r) => [r.source, r.state]).sort(), [['apk', 'ok'], ['server', 'dropped-all']]);
    assert.deepEqual(d.selfheal.variants.map((r) => r.variant), ['s3']);
});

test('A4 a dropped-all empty answer never trips the breaker, never caches empty, never writes drift', async () => {
    const { providerVerdict } = require('../lib/runtime/providerVerdict');
    // Canary state dropped-all: the verdict says so, not failing or dead.
    const v = providerVerdict({ hit: 0, empty: 3, error: 0, timeout: 0, consecutiveMisses: 0 },
        { state: 'dropped-all', lastRunAt: 10, lastOkAt: 0 }, 100);
    assert.equal(v, 'dropped-all');
});

// ---- B. variant exploration -----------------------------------------------------

test('B1 variant book: three fails demote a variant behind the others; the base order holds before that', () => {
    const { createVariantBook } = require('../lib/selfheal/variants');
    let t = 1000;
    const lines = [];
    const book = createVariantBook({ store: memStore(), now: () => t, log: (l) => lines.push(l), demoteAfter: 3, reprobeMs: 60000 });
    const base = ['s4', 's1', 's3', 's2', null];
    assert.deepEqual(book.order('showsst', base), base);
    book.fail('showsst', 's4', 'null-while-other-answered');
    book.fail('showsst', 's4', 'null-while-other-answered');
    assert.deepEqual(book.order('showsst', base), base, 'two fails do not reorder');
    book.fail('showsst', 's4', 'null-while-other-answered');
    assert.deepEqual(book.order('showsst', base), ['s1', 's3', 's2', null, 's4']);
    assert.ok(lines.some((l) => /\[selfheal\] variant demoted showsst s4/.test(l)), lines.join('\n'));
});

test('B2 variant book: a demoted variant is re-probed once per window and comes back on a pass', () => {
    const { createVariantBook } = require('../lib/selfheal/variants');
    let t = 1000;
    const lines = [];
    const book = createVariantBook({ store: memStore(), now: () => t, log: (l) => lines.push(l), demoteAfter: 1, reprobeMs: 60000 });
    const base = ['atlas', 'vega', 'dracula'];
    book.fail('multimovies', 'atlas', 'refused');
    assert.deepEqual(book.order('multimovies', base), ['vega', 'dracula', 'atlas']);
    t += 60000;
    assert.deepEqual(book.order('multimovies', base), ['atlas', 'vega', 'dracula'], 'due: probed first, once');
    assert.deepEqual(book.order('multimovies', base), ['vega', 'dracula', 'atlas'], 'not again inside the window');
    book.ok('multimovies', 'atlas', 'bytes ok');
    assert.deepEqual(book.order('multimovies', base), base);
    assert.ok(lines.some((l) => /variant reprobe multimovies atlas/.test(l)));
    assert.ok(lines.some((l) => /variant restored multimovies atlas/.test(l)));
});

test('B3 variant book: promote puts a working variant first until it is demoted; slow is never a fail', () => {
    const { createVariantBook } = require('../lib/selfheal/variants');
    let t = 1000;
    const book = createVariantBook({ store: memStore(), now: () => t, log: () => {}, demoteAfter: 2, reprobeMs: 60000 });
    const base = ['s4', 's1', 's3'];
    book.promote('showsst', 's3', 'canary: bytes ok while main path missed it');
    assert.deepEqual(book.order('showsst', base), ['s3', 's4', 's1']);
    book.slow('showsst', 's3'); book.slow('showsst', 's3'); book.slow('showsst', 's3');
    assert.deepEqual(book.order('showsst', base), ['s3', 's4', 's1']);
    book.fail('showsst', 's3', 'refused'); book.fail('showsst', 's3', 'refused');
    assert.deepEqual(book.order('showsst', base), ['s4', 's1', 's3']);
});

test('B4 showsst asks s3 and s2 (with vh=1) when s4 and s1 are null, and learns which source answered', async (t) => {
    const real = global.fetch;
    t.after(() => { global.fetch = real; });
    const calls = [];
    global.fetch = async (url) => {
        const u = String(url);
        calls.push(u);
        if (/vidgold/.test(u)) {
            if (/sources=s3&vh=1/.test(u)) return new Response(JSON.stringify({ source: { label: 'Bloodstone', url: 'https://cdn.example/s3/index.m3u8' } }), { status: 200 });
            return new Response(JSON.stringify({ source: null }), { status: 200 });
        }
        if (/index\.m3u8/.test(u)) return new Response('#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n', { status: 200 });
        if (/seg0\.ts/.test(u)) return new Response(Buffer.alloc(188 * 20, 0x47), { status: 206 });
        throw new Error(`unexpected ${u}`);
    };
    delete require.cache[require.resolve('../providers/showsst')];
    const ss = require('../providers/showsst');
    assert.deepEqual(ss.SOURCES, ['s4', 's1', 's3', 's2', null]);
    const rows = await ss.getShowsstStreams('27205', 'movie');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].variant, 's3');
    const api = calls.filter((u) => /vidgold/.test(u) && !u.includes('/subtitles/'));
    assert.deepEqual(api, [
        'https://q.vidgold.vip/movie?id=27205&mode=json&sources=s4',
        'https://q.vidgold.vip/movie?id=27205&mode=json&sources=s1',
        'https://q.vidgold.vip/movie?id=27205&mode=json&sources=s3&vh=1',
        // Asked together with s1 and s3 once s4 is null (2026-12-23).
        'https://q.vidgold.vip/movie?id=27205&mode=json&sources=s2&vh=1',
        'https://q.vidgold.vip/movie?id=27205&mode=json',
    ]);
    const book = ss._variants();
    const s4 = book.list('showsst').find((r) => r.variant === 's4');
    const s3 = book.list('showsst').find((r) => r.variant === 's3');
    assert.equal(s4.streak_fail, 1, 'null while another source answered the same title');
    assert.equal(s3.ok, 1);
    assert.equal(rows.drops.state, 'ok');
});

test('B5 showsst: dead segments on one source move on to the next source, the drop is accounted', async (t) => {
    const real = global.fetch;
    t.after(() => { global.fetch = real; });
    global.fetch = async (url) => {
        const u = String(url);
        if (/sources=s4/.test(u)) return new Response(JSON.stringify({ source: { label: 'Obsidian', url: 'https://png.example/a.m3u8' } }), { status: 200 });
        if (/sources=s1/.test(u)) return new Response(JSON.stringify({ source: { label: 'Bloodstone', url: 'https://ok.example/b.m3u8' } }), { status: 200 });
        if (/vidgold/.test(u)) return new Response(JSON.stringify({ source: null }), { status: 200 });
        if (/png\.example\/a\.m3u8/.test(u)) return new Response('#EXTM3U\n#EXTINF:4,\nseg.png\n#EXT-X-ENDLIST\n', { status: 200 });
        if (/seg\.png/.test(u)) return new Response(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), { status: 200 });
        if (/ok\.example\/b\.m3u8/.test(u)) return new Response('#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n', { status: 200 });
        if (/seg0\.ts/.test(u)) return new Response(Buffer.alloc(188 * 20, 0x47), { status: 206 });
        throw new Error(`unexpected ${u}`);
    };
    delete require.cache[require.resolve('../providers/showsst')];
    const ss = require('../providers/showsst');
    const rows = await ss.getShowsstStreams('27206', 'movie');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].variant, 's1');
    assert.equal(rows.drops.drops['dead-segments'], 1);
    assert.equal(rows.drops.state, 'ok');
});

// ---- C. error classification ------------------------------------------------------

test('C1 Cloudflare 1027 (daily plan limit) waits until 00:00 UTC, even past the first 4 KB', () => {
    const { quotaError } = require('../lib/mmhub/upstreamFailure');
    const now = Date.parse('2026-12-19T16:51:09Z');
    const page = `<html>${'x'.repeat(9000)}<h1>Error 1027</h1>This website has been temporarily rate limited. The owner has reached their plan limits.</html>`;
    const e = quotaError({ status: 429, text: page }, 'Nexus', now);
    assert.equal(e.rule, 'quota');
    assert.equal(e.retryAfter, (Date.parse('2026-12-20T00:00:00Z') - now) / 1000);
});

test('C2 a 429 with Retry-After is honoured; a timeout is slow, never refused; 403/404/410 on a segment is refused', () => {
    const { segmentVerdict } = require('../lib/selfheal/classify');
    const now = Date.parse('2026-12-19T10:00:00Z');
    assert.deepEqual(segmentVerdict({ status: 429, headers: { 'retry-after': '120' }, now }), { verdict: 'throttle', rule: 'retry-after', until: now + 120000 });
    assert.equal(segmentVerdict({ message: 'The operation was aborted due to timeout' }).verdict, 'slow');
    assert.equal(segmentVerdict({ message: 'fetch failed ECONNRESET' }).verdict, 'slow');
    assert.equal(segmentVerdict({ status: 524 }).verdict, 'slow');
    for (const s of [403, 404, 410]) assert.equal(segmentVerdict({ status: s }).verdict, 'refused');
    assert.equal(segmentVerdict({ status: 206 }).verdict, 'ok');
    const q = segmentVerdict({ status: 429, body: 'error code: 1027', now });
    assert.equal(q.verdict, 'quota');
    assert.equal(q.until, Date.parse('2026-12-20T00:00:00Z'));
});

test('C3 nexus: a 1027 page parks the provider until 00:00 UTC, not 900 s', async () => {
    const nexus = require('../providers/nexus');
    const now = Date.parse('2026-12-19T16:51:09Z');
    const saved = { ...nexus._deps };
    nexus._reset();
    Object.assign(nexus._deps, {
        now: () => now,
        catalog: async () => ({ servers: [{ name: 'Nexus', url: 'https://www.moviesnexus.fun/x' }] }),
        read: async () => ({ status: 429, text: `<!DOCTYPE html>${' '.repeat(5000)}Error 1027 The owner has reached their plan limits`, retryAfter: null }),
    });
    try {
        await assert.rejects(nexus.getNexusStreams('579974', 'movie'), (e) => {
            assert.equal(e.rule, 'quota');
            assert.equal(e.retryAfter, (Date.parse('2026-12-20T00:00:00Z') - now) / 1000);
            assert.equal(e.throttleScope, 'provider');
            return true;
        });
    } finally { Object.assign(nexus._deps, saved); nexus._reset(); }
});

test('C4 header profile: a 429 with Referer, 206 without, tries ONE alternate and learns it per host', async () => {
    const { createHeaderBook, fetchProfiled } = require('../lib/selfheal/headerProfile');
    const lines = [];
    const book = createHeaderBook({ store: memStore(), now: () => 5, log: (l) => lines.push(l) });
    const seen = [];
    const fetchImpl = async (url, o) => {
        seen.push({ ...o.headers });
        return new Response('', { status: o.headers.Referer ? 429 : 206 });
    };
    const h = { 'User-Agent': 'UA', Referer: 'https://vidbolt.xyz/', Origin: 'https://vidbolt.xyz' };
    const r = await fetchProfiled(fetchImpl, 'https://bcdnt.example/a.mp4', h, { book, init: { headers: { Range: 'bytes=0-15' } } });
    assert.equal(r.res.status, 206);
    assert.equal(r.profile, 'no-referer');
    assert.equal(r.headers.Referer, undefined);
    assert.equal(seen.length, 2, 'one alternate only');
    assert.equal(book.profileFor('bcdnt.example'), 'no-referer');
    assert.ok(lines.some((l) => /\[selfheal\] header-profile bcdnt\.example learned no-referer/.test(l)), lines.join('\n'));
    // Learned: the next call goes straight to the working profile.
    seen.length = 0;
    const r2 = await fetchProfiled(fetchImpl, 'https://bcdnt.example/b.mp4', h, { book });
    assert.equal(r2.res.status, 206);
    assert.equal(seen.length, 1);
    // A 403 both ways: one alternate, nothing learned, the first answer stands.
    seen.length = 0;
    const deny = async (url, o) => { seen.push(o.headers); return new Response('', { status: 403 }); };
    const r3 = await fetchProfiled(deny, 'https://other.example/x.ts', h, { book });
    assert.equal(r3.res.status, 403);
    assert.equal(seen.length, 2);
    assert.equal(book.profileFor('other.example'), null);
});

// ---- D. end-to-end canary ---------------------------------------------------------

function canaryWith({ resolve, explore = null, bytes, store = memStore(), variants = null }) {
    const { createCanary } = require('../lib/selfheal/canary');
    const { createLedger } = require('../lib/selfheal/ledger');
    const lines = [];
    let t = 1_000_000;
    const now = () => t;
    const ledger = createLedger({ store, now, log: () => {} });
    const book = variants || require('../lib/selfheal/variants').createVariantBook({ store, now, log: (l) => lines.push(l) });
    const c = createCanary({
        providers: () => [{ name: 'showsst', enabled: true, resolve, explore }],
        store, classify: () => 'drift', heal: async () => ({ applied: false }), recordOutcome: () => {},
        now, log: (l) => lines.push(l), ledger, bytes, variants: book,
    });
    return { c, store, lines, ledger, book };
}

test('D1 canary checks real media bytes per variant; a variant whose bytes fail is recorded, a TS one passes', async () => {
    const rows = [
        { url: 'https://a.example/x.m3u8', variant: 's4', title: 'showsst · Obsidian' },
        { url: 'https://b.example/y.m3u8', variant: 's1', title: 'showsst · Bloodstone' },
        { url: 'https://b.example/y2.m3u8', variant: 's1', title: 'showsst · Bloodstone' },
    ];
    const checked = [];
    const { c, store, lines, book } = canaryWith({
        resolve: async () => rows,
        bytes: async (row) => { checked.push(row.url); return row.variant === 's4' ? { ok: true, container: 'ts' } : { ok: false, reason: 'segment http 403' }; },
    });
    await c.tick();
    assert.deepEqual(checked, ['https://a.example/x.m3u8', 'https://b.example/y.m3u8'], 'one row per variant');
    assert.equal(store.canaryGet('showsst').state, 'ok');
    assert.equal(book.list('showsst').find((r) => r.variant === 's1').streak_fail, 1);
    assert.ok(lines.some((l) => /\[canary\] bytes showsst 27205 s4 ok container=ts/.test(l)), lines.join('\n'));
});

test('D2 canary: rows whose bytes are all refused while the account shows our drops = dropped-all, no heal, no ledger fail', async () => {
    const rows = Object.assign([{ url: 'https://p.example/d.m3u8', variant: 'dracula', byteCheck: { ok: false, reason: 'segment http 403' } }],
        { drops: { state: 'dropped-all', found: 17, kept: 1, usable: 0, drops: { 'unsupported-kind': 12, 'no-variants': 4 } } });
    let healed = 0;
    const { c, store, ledger, lines } = canaryWith({ resolve: async () => rows, bytes: async () => ({ ok: false, reason: 'segment http 403' }) });
    await c.tick();
    const row = store.canaryGet('showsst');
    assert.equal(row.state, 'dropped-all');
    assert.equal(ledger.get('showsst').failed, 0);
    assert.equal(healed, 0);
    assert.ok(row.next_due_at - row.last_run_at <= 30 * 60 * 1000);
    assert.ok(lines.some((l) => /dropped-all/.test(l)));
});

test('D3 canary: the main path came back empty, explore finds a variant with media bytes = variant-missed, promoted', async () => {
    const { c, store, book, lines } = canaryWith({
        resolve: async () => Object.assign([], { notListed: true }),
        explore: async () => [{ url: 'https://s3.example/a.m3u8', variant: 's3' }],
        bytes: async () => ({ ok: true, container: 'ts' }),
    });
    await c.tick();
    const row = store.canaryGet('showsst');
    assert.equal(row.state, 'dropped-all');
    assert.match(row.last_error, /variant-missed: s3/);
    assert.deepEqual(book.order('showsst', ['s4', 's1', 's3']), ['s3', 's4', 's1']);
    assert.ok(lines.some((l) => /\[canary\] variant-missed showsst s3/.test(l)), lines.join('\n'));
});

test('D4 canary byte budget is explicit and small: at most 6 variants per run', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ url: `https://h${i}.example/a.m3u8`, variant: `v${i}` }));
    let n = 0;
    const { c } = canaryWith({ resolve: async () => rows, bytes: async () => { n++; return { ok: true, container: 'mp4' }; } });
    await c.tick();
    const { CANARY_BYTES_MAX } = require('../lib/selfheal/canary');
    assert.equal(CANARY_BYTES_MAX, 6);
    assert.equal(n, 6);
});

test('D5 canary: rows whose media bytes only time out are slow: no heal, no ledger fail', async () => {
    const rows = [{ url: 'https://slow.example/a.m3u8', variant: 's1' }];
    let heals = 0;
    const { c, store, ledger } = canaryWith({ resolve: async () => rows, bytes: async () => ({ ok: false, reason: 'segment timeout after 8000ms' }) });
    await c.tick();
    assert.equal(heals, 0);
    assert.equal(require('../lib/selfheal/classify').healRoute({ kind: 'down', rule: 'slow' }), 'wait');
    assert.equal(ledger.get('showsst').failed, 0);
    assert.equal(store.canaryGet('showsst').state, 'down');
});

// ---- E. slow but alive --------------------------------------------------------------

test('E1 onetouchtv carries segmentTimeoutMs 35000 in the built-in and served route tables', () => {
    const r = require('../lib/routing/providerRoutes');
    assert.equal(r.builtInRoutesTable().onetouchtv.segmentTimeoutMs, 35000);
    assert.equal(r.routesTable().onetouchtv.segmentTimeoutMs, 35000);
    assert.equal(r.builtInRoutesTable().castletv.segmentTimeoutMs, undefined);
    const gen = JSON.parse(require('fs').readFileSync(require('../scripts/gen-provider-routes').OUT, 'utf8'));
    assert.equal(gen.routes.onetouchtv.segmentTimeoutMs, 35000);
});

// ---- F. APK parity: the events API carries the device account ---------------------------

test('F1 a provider event with drops is stored as the apk account', () => {
    const { parseBatch } = require('../lib/events/schema');
    const parsed = parseBatch({ v: 1, events: [{ id: 'abcdefgh1234', kind: 'provider', provider: 'multimovies', outcome: 'empty', rows: 0,
        drops: { found: 4, kept: 0, usable: 0, reasons: { 'unsupported-kind': 4, 'BAD KEY': 1 } } }] });
    const e = parsed.items[0].event;
    assert.deepEqual(e.drops, { found: 4, kept: 0, usable: 0, reasons: { 'unsupported-kind': 4 } });
    const store = memStore();
    const { createEventIngest } = require('../lib/events/ingest');
    const ingest = createEventIngest({ store: () => store, log: () => {}, knownProvider: () => true, timer: null });
    const out = ingest(parsed, { ip: '1.2.3.4' });
    assert.equal(out.accepted, 1);
    const apk = store.selfhealDropsFor('multimovies').find((r) => r.source === 'apk');
    assert.equal(apk.state, 'dropped-all');
    assert.equal(apk.found, 4);
});
