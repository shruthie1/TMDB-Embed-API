'use strict';
// Part B golden rows: the old server code (providers/{showsst,castletv,multimovies}.js, unchanged from dae6da1
// to 67612af, removed after) built the expected rows from made-up answers, now frozen; the shared engine builds its rows from the same answers through
// the real flow (local server). Compared with deepEqual on the row text and route fields: name (also when absent),
// title, subtitles (also when absent), url, quality, variant, __noProxy, dashDirect and, on route rows, headers.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const mmDash = require('../lib/media/mmDash');
const mpdHls = require('../lib/media/mpdHls');
const hls = require('../lib/media/hlsManifest');

// ---- the old code -------------------------------------------------------------------------------------------
// The old provider files were removed after 67612af. Their rows for these answers are frozen
// (test/helpers/frozen.js): each compute below ran once on the 67612af code, in a capture run.
const frozen = require('./helpers/frozen')('engine4RowsGolden');
/** Every string with `from` in it, with `to` there instead (the env-dependent VM base). */
const swap = (v, from, to) => (typeof v === 'string' ? v.split(from).join(to) : Array.isArray(v) ? v.map((x) => swap(x, from, to))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, from, to)])) : v);

// ---- the engine ---------------------------------------------------------------------------------------------
const quiet = async (fn) => { const log = console.log; const warn = console.warn; console.log = () => {}; console.warn = () => {}; try { return await fn(); } finally { console.log = log; console.warn = warn; } };
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const rec4 = (id, label, source) => ({ id, label, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', ...source } });

/** A local server: routes(host, path) gives { status, body, type }. Reads of https://<host> go to it. */
async function localSource(routes) {
    const srv = http.createServer((req, res) => {
        const r = routes(req.headers['x-host'], req.url);
        res.writeHead(r.status || 200, r.type ? { 'content-type': r.type } : {});
        res.end(Buffer.isBuffer(r.body) || typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const seen = [];
    const local = (url) => { seen.push(url); const u = new URL(url); return [`http://127.0.0.1:${port}${u.pathname}${u.search}`, u.hostname]; };
    const read = async (url, o = {}) => {
        const [to, host] = local(url);
        const r = await fetch(to, { headers: { ...(o.headers || {}), 'x-host': host }, signal: AbortSignal.timeout(o.timeoutMs || 1500) });
        if (o.bytes) return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()).subarray(0, o.maxBytes || Infinity), retryAfter: null, url };
        return { status: r.status, text: await r.text(), retryAfter: null, url };
    };
    read.fetch = async (url, o = {}) => { const [to, host] = local(url); return fetch(to, { method: o.method || 'GET', headers: { ...(o.headers || {}), 'x-host': host }, signal: o.signal }); };
    return { read, seen, close: () => new Promise((ok) => srv.close(() => ok())) };
}
const FILM = { title: 'Leo', release_date: '2023-10-19' };
const depsOf = (read) => ({ read, fetch: read.fetch, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined,
    probeLater: () => {}, verifyBytes: async () => ({ ok: true }), titleDetails: async () => FILM });
const resolveWith = (rec, deps) => quiet(() => jsonSource.create(rec, { deps }).resolveTitle('9041', 'movie'));

/** Stand-ins for part C: the plan on each link by url, and a checkRow that relabels a row (a late language). */
const standIn = ({ plans = {}, relabel = {}, onAnswer = null, owns = [] }) => ({ name: 'standIn', owns: ['sources.standIn', ...owns], checkKeys() {},
    settingsOf: (s) => (s.sources && s.sources.standIn ? {} : null),
    steps: {
        onAnswer: async (s, ctx, found) => { for (const l of found.links) if (plans[l.url]) l.plan = plans[l.url]; if (onAnswer) await onAnswer(s, found); return found; },
        checkRow: async (s, ctx, row) => { const k = Object.keys(relabel).find((u) => row.url.startsWith(u)); return k ? { ...row, languages: relabel[k] } : row; },
    } });
async function withStandIn(part, fn) {
    const rows = STEPS.parts().find((p) => p.name === 'rows');
    const undo = STEPS._use([part, rows]);
    try { return await fn(); } finally { undo(); }
}

const FIELDS = ['name', 'title', 'subtitles', 'url', 'quality', 'variant', '__noProxy', 'dashDirect'];
const view = (row, extra = []) => Object.fromEntries([...FIELDS, ...extra].filter((k) => Object.prototype.hasOwnProperty.call(row, k)).map((k) => [k, row[k]]));
const views = (rows, extra) => rows.map((r) => view(r, extra));

// ==== multimovies ===========================================================================================
const MM_TEXT = { name: '{label} | {quality} | {word}', title: '{label} · VidBolt · {word}< ({langs})>{note}',
    words: { several: 'Multi Audio', none: 'Unknown', stated: { Original: 'Original' } },
    notes: { tag: ' [audio tag disagrees, unverified]', else: ' [duplicate listing, unverified]' }, codesAsWritten: true, firstLanguage: 'Telugu' };
const SACDN = 'sacdn.hakunaymatata.com';
const SIGN = 'Policy=p&Signature=s&Key-Pair-Id=k';
const MPD_TEXT = '<?xml version="1.0"?><MPD type="static" mediaPresentationDuration="PT2H30M0S"><Period>'
    + '<AdaptationSet contentType="video" mimeType="video/mp4"><SegmentTemplate timescale="1000" duration="4000" startNumber="1" media="v_$Number$.m4s" initialization="v_init.mp4"/>'
    + '<Representation id="v1" bandwidth="4000000" width="1920" height="1080" codecs="hev1.1.6.L120.90"/></AdaptationSet>'
    + '<AdaptationSet contentType="audio" mimeType="audio/mp4" lang="tel"><SegmentTemplate timescale="1000" duration="4000" startNumber="1" media="a_$Number$.m4s" initialization="a_init.mp4"/>'
    + '<Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>';
const audioLine = (a, i) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="${a.name}"${a.code ? `,LANGUAGE="${a.code}"` : ''},URI="a${i}.m3u8"`;
const mmMaster = (audio, subs = '') => ['#EXTM3U', ...audio.map(audioLine), subs,
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x800,AUDIO="aud"', 'v0.m3u8'].filter(Boolean).join('\n');
const MM = {
    tel: { url: 'https://media.example/tel/master.m3u8', language: 'Telugu', quality: '1080p', text: mmMaster([{ name: 'Audio' }]) },
    multi: { url: 'https://media.example/multi/master.m3u8', language: 'Telugu', quality: '1080p', text: mmMaster([{ name: 'Telugu', code: 'te' }, { name: 'Tamil', code: 'ta' }]) },
    none: { url: 'https://media.example/none/master.m3u8', language: '', quality: '720p', text: mmMaster([{ name: 'Audio' }]) },
    orig: { url: 'https://media.example/orig/master.m3u8', language: 'Original', quality: '1080p', text: mmMaster([{ name: 'Audio' }]) },
    subs: { url: 'https://media.example/subs/master.m3u8', language: 'Hindi', quality: '1080p',
        text: mmMaster([{ name: 'Audio' }], '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="https://subs.example/en.vtt"') },
    dropTag: { url: 'https://media.example/dtag/master.m3u8', language: 'Telugu', quality: '1080p', text: mmMaster([{ name: 'Audio' }]) },
    dropDup: { url: 'https://media.example/ddup/master.m3u8', language: 'Telugu', quality: '1080p', text: mmMaster([{ name: 'Audio' }]) },
    late: { url: 'https://media.example/late/master.m3u8', language: '', quality: '1080p', text: mmMaster([{ name: 'Audio' }]) },
    file: { url: 'https://files.example/get/7.mp4', language: 'Telugu', quality: '1080p', kind: 'mp4' },
    fileDrop: { url: 'https://files.example/get/8.mp4', language: 'Telugu', quality: '480p', kind: 'mp4' },
    route: { url: `https://${SACDN}/dash/1234567890_1080_h265_956/master.m3u8?${SIGN}`, language: 'Telugu', quality: '1080p', text: mmMaster([{ name: 'Audio' }]) },
};
const MM_MPD = `https://${SACDN}/dash/1234567890_1080_h265_956/index.mpd?${SIGN}`;
const keep = (language) => ({ language, drop: false, reason: null, listed: language || null });
const MM_PLANS = {
    [MM.tel.url]: keep('Telugu'), [MM.multi.url]: keep('Telugu'), [MM.none.url]: keep(null), [MM.orig.url]: keep(null), [MM.subs.url]: keep('Hindi'),
    [MM.dropTag.url]: { language: null, drop: true, reason: 'tag', listed: 'Telugu' }, [MM.dropDup.url]: { language: null, drop: true, reason: 'duplicate', listed: 'Telugu' },
    [MM.late.url]: keep(null), [MM.file.url]: keep('Telugu'), [MM.fileDrop.url]: { language: null, drop: true, reason: 'duplicate', listed: 'Telugu' }, [MM.route.url]: keep('Telugu'),
};
const OLD_REASON = { tag: 'mpd', duplicate: 'duplicate' };
const oldOpts = (p) => (p.drop ? { language: null, dropLabel: true, reason: OLD_REASON[p.reason] } : { language: p.language });

/** The old rows: streamFromMaster / streamFromFile / the dash route row (multimovies.js:1007-1023), variant as :1530. */
function mmOld(variant) {
    const mm = frozen.oldModule('multimovies.js');
    const out = {};
    for (const [k, src] of Object.entries(MM)) {
        const opts = oldOpts(MM_PLANS[src.url]);
        if (src.kind === 'mp4') out[k] = mm.streamFromFile(src, opts);
        else if (k === 'route') {
            const parsed = mmDash.rememberMpd(MM_MPD, MPD_TEXT);
            const vmUrl = mmDash.masterUrlFor(mmDash.envBase(), MM_MPD, 'Telugu');
            const rowMaster = mpdHls.masterPlaylist(parsed, (rep) => `${vmUrl.split('?')[0].replace(/master\.m3u8$/, '')}${rep.id}.m3u8`, { language: { code: null, name: 'Audio' } });
            const row = mm.streamFromMaster(src, rowMaster, vmUrl, null, opts);
            row.videoCodec = hls.videoCodecFamily(parsed.reps.find((r) => r.kind === 'video' && r.codecs).codecs);
            Object.assign(row, { headers: {}, __noProxy: true, dashDirect: true });
            out[k] = row;
        } else out[k] = mm.streamFromMaster(src, src.text, src.url, null, opts);
        out[k].variant = variant;
    }
    // A late language: the first segment's tag labels the untagged row (multimovies.js:639-657).
    mm._labelFromSegment(out.late, [{ language: 'Telugu' }], '9041');
    return out;
}

const mmRec = (id) => rec4(id, 'MultiMovies', {
    requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}?s={v.srv}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master',
    fields: { list: 'masters', mastersMax: 16, url: 'url', language: 'language', fileEntries: { kind: 'kind', kinds: ['mp4'], quality: 'quality' }, rowText: MM_TEXT, variant: true },
    sources: { mode: 'all', askEach: { as: 'srv', list: ['vb1'], fromStep: 'answer' }, standIn: 1 },
    subtitles: { fromMasterFiles: { idPrefix: 'mm-sub' } },
    media: { route: { mpdToHls: { fromEvidence: true } } },
    languages: { oneClaimWins: { language: 'Telugu', evidence: { mpd: { host: SACDN, signParams: ['Policy', 'Signature', 'Key-Pair-Id'] } } } },
});

test('golden multimovies: masters, file entries and the evidence MPD route row equal the old rows (one language, several, none, Original, dropped, subtitles, late language)', async () => {
    mmDash._clear();
    const masters = Object.values(MM).map(({ text, ...e }) => e);
    const src = await localSource((host, p) => {
        if (host === SACDN && p.startsWith('/dash/') && p.includes('index.mpd')) return { body: MPD_TEXT };
        const m = Object.values(MM).find((x) => new URL(x.url).pathname === p.split('?')[0] && x.text);
        if (m) return { body: m.text };
        if (host === 'media.example') return { body: '#EXTM3U\n#EXTINF:6,\ns.ts\n#EXT-X-ENDLIST' };
        return { body: { data: { id: '9041', masters } } };
    });
    // Part C as asked in P0B-REQUESTS B9: its evidence read keeps the MPD (mmDash.rememberMpd); part B reads none.
    const evidence = async (s, found) => {
        if (!found.links.some((l) => l.url === MM.route.url)) return;
        const r = await s.read(MM_MPD, { headers: {} });
        mmDash.rememberMpd(MM_MPD, r.text);
    };
    try {
        await withStandIn(standIn({ plans: MM_PLANS, relabel: { [MM.late.url]: ['Telugu'] }, onAnswer: evidence, owns: ['languages.oneClaimWins.evidence'] }), async () => {
            const rec = mmRec('fx4-golden-mm');
            assert.equal(errorOf(rec), null);
            const rows = await resolveWith(rec, depsOf(src.read));
            // The VM base depends on the env: frozen as {ENV_BASE}.
            const old = swap(frozen.value('multimovies rows vb1', () => swap(mmOld('vb1'), mmDash.envBase(), '{ENV_BASE}')), '{ENV_BASE}', mmDash.envBase());
            const byKey = (k) => rows.find((r) => (k === 'route' ? r.dashDirect : r.url === MM[k].url));
            for (const k of Object.keys(MM)) {
                assert.ok(byKey(k), `${k} row missing: ${rows.map((r) => r.url).join(' ')}`);
                assert.deepEqual(view(byKey(k), k === 'route' ? ['headers'] : []), view(old[k], k === 'route' ? ['headers'] : []), k);
            }
            assert.equal(rows.length, Object.keys(MM).length);
            assert.deepEqual(src.seen.filter((u) => u.includes(SACDN)), [MM_MPD], 'the MPD is read once (by the evidence), the route master is not read');
        });
    } finally { mmDash._clear(); await src.close(); }
});

// ==== castletv ==============================================================================================
const CASTLE_TEXT = { name: '{label}< [{langs/}]> | {quality}', title: '{film}\n{quality} | {size} | Castle' };
const C_SUBS = [{ url: 'https://subs.example/te 1.srt', abbreviate: 'te', languageId: 7 }, { url: 'https://subs.example/en.srt', title: 'English' }, { url: '' }];
const C_ANSWERS = {
    te: { langName: 'Telugu', videos: [{ url: 'https://cdn.example/leo/a/1080/index_1.m3u8?t=1', resolution: 3, size: 1500000000, resolutionDescription: '1080p' },
        { url: 'https://cdn.example/leo/b/480/index.m3u8', resolution: 1, resolutionDescription: 'SD 480' }], subtitles: C_SUBS },
    ta: { langName: 'Tamil', videos: [{ url: 'https://cdn.example/leo/a/1080/index_2.m3u8?t=2', resolution: 3, size: 1500000000, resolutionDescription: '1080p' }], subtitles: C_SUBS },
    xx: { langName: '', videoUrl: 'https://cdn.example/leo/c/720/index.m3u8', size: 700000000, videos: [{ resolution: 2 }], subtitles: [] },
};

/** The old rows: buildCastleStreams per language answer, one row per file naming its languages (castletv.js:721-745), then fileLanguagesNow. */
async function castleOld(late) {
    const castle = frozen.oldModule('castletv.js', ['buildCastleStreams', 'mediaIdentity']);
    const castleInternal = frozen.oldModule('castletv.js')._internal;
    const byMedia = new Map();
    for (const a of Object.values(C_ANSWERS)) {
        for (const s of castle.buildCastleStreams({ data: a }, '', 'Leo (2023)', 3)) {
            const id = castle.mediaIdentity(s.url);
            const hit = byMedia.get(id);
            if (hit) { if (a.langName && !hit.langs.includes(a.langName)) hit.langs.push(a.langName); continue; }
            byMedia.set(id, { stream: s, langs: a.langName ? [a.langName] : [] });
        }
    }
    const rows = [...byMedia.values()].map(({ stream, langs }) => {
        if (langs.length) { stream.name = stream.name.replace('CastleTV |', `CastleTV [${langs.join('/')}] |`); stream.language = langs.join('/'); }
        return stream;
    });
    castleInternal.fileLanguagesNow(rows);
    if (!late) return rows;
    // The late read relabels copies (castletv.js:551-558); the next answer carries them. Those copies are the late rows.
    const changed = await castleInternal.readColdFiles(rows.filter((r) => late[r.url]), { get: async () => ({ status: 200, text: '#EXTM3U\n#EXTINF:6,\ns.ts\n#EXT-X-ENDLIST' }),
        probe: async (text, url) => ({ languages: late[url] }) })();
    return rows.map((r) => changed.find((c) => c.url === r.url) || r);
}

const castleRec = (id) => rec4(id, 'CastleTV', {
    requests: [{ name: 'answer', url: { movie: '{base}/v/{tmdb}?lang={v.lang}' } }],
    pick: { item: 'data', titleId: 'id', sameFile: { key: 'pathNoQuery', suffixPattern: '(_\\d+)\\.m3u8$', join: 'languages' } }, output: 'master',
    fields: { url: ['videoUrl', 'videos.0.url'], language: 'langName', rowText: CASTLE_TEXT,
        files: { path: 'videos', url: 'url', else: 'videoUrl', rank: 'resolution', description: 'resolutionDescription', size: 'size',
            qualityFrom: ['description', 'pathHeight', 'entryNumber', 'urlTokens'], qualityDefault: '1080p' },
        subtitles: { path: 'subtitles', url: ['url'], lang: ['abbreviate', 'title'], langDefault: 'Unknown', id: ['languageId', 'abbreviate'], idPrefix: 'castle', urlString: true, spaces: true, noneLeavesOut: true } },
    sources: { mode: 'all', askEach: { as: 'lang', list: ['te', 'ta', 'xx'], fromStep: 'answer' }, standIn: 1 },
});

test('golden castletv: film title line, size, language word in the name, subtitles (or none), several languages on one file, late language', async () => {
    const src = await localSource((host, p) => ({ body: { data: { id: '9041', ...C_ANSWERS[new URL(`https://x${p}`).searchParams.get('lang')] } } }));
    const late = { 'https://cdn.example/leo/b/480/index.m3u8': ['Hindi'] };
    try {
        const plans = Object.fromEntries(Object.values(C_ANSWERS).flatMap((a) => [...(a.videos || []).map((v) => v.url), a.videoUrl].filter(Boolean).map((u) => [u, keep(a.langName || null)])));
        await withStandIn(standIn({ plans, relabel: late }), async () => {
            const rec = castleRec('fx4-golden-castle');
            assert.equal(errorOf(rec), null);
            const rows = await resolveWith(rec, depsOf(src.read));
            const old = await frozen.value('castletv rows late', () => castleOld(late));
            const order = (list) => [...list].sort((a, b) => a.url.localeCompare(b.url));
            assert.deepEqual(views(order(rows)), views(order(old)));
        });
    } finally { await src.close(); }
});

// ==== showsst ===============================================================================================
const SHOWSST_TEXT = { name: '', title: 'showsst · {linkLabel|source}', labelPath: 'source.label' };
const tags = new Map();
const lateWork = [];
const showsstOld = () => frozen.oldModule('showsst.js', ['rowsFrom'], {
    '/mp4AudioProbe': { cachedAudioTracks: (url) => (tags.has(url) ? tags.get(url) : undefined), probeAudioTracks: async (url) => tags.get(`late:${url}`) || null },
    '/languagesLater': { later: (p, id, work) => { lateWork.push(work); } },
});
const S_SUBS = [{ file: 'https://subs.example/te.vtt', label: 'Telugu' }, { url: 'https://subs.example/x.vtt', display: 'English' }, { file: 'https://subs.example/n.vtt' }, { label: 'no url' }];
const S_ANSWERS = {
    s1: { source: { label: 'Leo HD', url: 'https://files.example/one.mp4' }, subtitles: S_SUBS },
    s2: { source: { url: 'https://files.example/q/master.mp4', qualities: [{ url: 'https://files.example/q/720.mp4', quality: '720p' }, { url: 'https://files.example/q/1080.mp4', quality: '1080p' },
        { url: 'https://files.example/q/2160.mp4', quality: '2160p', codec: 'hevc' }] } },
};

const showsstRec = (id) => rec4(id, 'ShowsSt', {
    requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}?src={v.src}' } }],
    output: 'master',
    fields: { url: 'source.url', rowText: SHOWSST_TEXT, variant: true,
        files: { path: 'source.qualities', url: 'url', quality: 'quality', codec: 'codec', else: 'source.url', height: 'source.h', qualityDefault: '1080p' },
        subtitles: { path: 'subtitles', url: ['file', 'url'], lang: ['label', 'display', 'lang'], idPrefix: 'sst' } },
    pick: { item: '', titleId: 'source.id', dropCodecs: { codecs: ['hevc'], allDroppedRow: 'sourceUrl' } },
    media: { containerProbe: { timeoutMs: 1000, fallback: 'hls', fallbackWhenListed: 'mp4', urlSuffix: true } },
    sources: { mode: 'all', askEach: { as: 'src', list: ['s1', 's2'], fromStep: 'answer' }, standIn: 1 },
});

test('golden showsst: no name, title from the source label, subtitles, variant, url suffix; one language, several, none, late language', async () => {
    tags.clear();
    lateWork.length = 0;
    tags.set('https://files.example/one.mp4', [{ language: 'tel' }]);
    tags.set('https://files.example/q/720.mp4', [{ language: 'tel' }, { language: 'hin' }]);
    tags.set('late:https://files.example/q/1080.mp4', [{ language: 'tam' }]);
    const answers = Object.fromEntries(Object.entries(S_ANSWERS).map(([k, a]) => [k, { ...a, source: { id: '9041', ...a.source } }]));
    const src = await localSource((host, p) => ({ body: answers[new URL(`https://x${p}`).searchParams.get('src')] }));
    try {
        const old = await frozen.value('showsst rows', async () => {
            const showsst = showsstOld();
            const out = [];
            for (const [v, a] of Object.entries(S_ANSWERS)) out.push(...(await quiet(() => showsst.rowsFrom(a, { api: 'https://api.example', player: 'https://player.example' }, '9041', v, { check: false }))).rows);
            await Promise.all(lateWork.map((w) => w()));
            return out;
        });
        await withStandIn(standIn({ relabel: { 'https://files.example/q/1080.mp4': ['Tamil'] } }), async () => {
            const rec = showsstRec('fx4-golden-showsst');
            assert.equal(errorOf(rec), null);
            const rows = await resolveWith(rec, depsOf(src.read));
            assert.deepEqual(views(rows, ['container']), views(old, ['container']));
        });
    } finally { await src.close(); }
});

test('golden showsst: a source without an ask name is the variant `default` (old showsst.js:234)', () => {
    const rows = STEPS.parts().find((p) => p.name === 'rows');
    const ctx = { value: null, settings: { variant: true, rowText: null, playback: null }, title: {} };
    assert.equal(rows.steps.rowOf({ label: 'x', rec: { id: 'x' } }, ctx, { url: 'https://a.example/f.mp4' }).variant, 'default');
    assert.equal(rows.steps.rowOf({ label: 'x', rec: { id: 'x' } }, { ...ctx, value: 's3' }, { url: 'https://a.example/f.mp4' }).variant, 's3');
});

test('golden multimovies: without a kept evidence MPD the master is read as before; part B never reads the MPD again (P0B-REQUESTS B9)', async () => {
    mmDash._clear();
    const route = MM.route;
    const src = await localSource((host, p) => {
        if (p.includes('index.mpd')) return { body: MPD_TEXT };
        if (p.startsWith('/dash/')) return { body: route.text };
        if (host === SACDN) return { body: '#EXTM3U\n#EXTINF:6,\ns.ts\n#EXT-X-ENDLIST' };
        return { body: { data: { id: '9041', masters: [{ url: route.url, language: 'Telugu', quality: '1080p' }] } } };
    });
    // Part C today: its evidence reads the MPD for the tag only (3proof.js:198, no `remember`).
    const evidence = async (s) => { await s.read(MM_MPD, { headers: {} }); };
    try {
        await withStandIn(standIn({ plans: { [route.url]: keep('Telugu') }, onAnswer: evidence, owns: ['languages.oneClaimWins.evidence'] }), async () => {
            const rows = await resolveWith(mmRec('fx4-golden-mm2'), depsOf(src.read));
            assert.deepEqual(rows.map((r) => [r.url, Boolean(r.dashDirect)]), [[route.url, false]]);
            assert.equal(src.seen.filter((u) => u.includes('index.mpd')).length, 1, 'one MPD read, the evidence read');
            assert.equal(src.seen.filter((u) => u === route.url).length, 1, 'the master is read as before');
        });
    } finally { mmDash._clear(); await src.close(); }
});
