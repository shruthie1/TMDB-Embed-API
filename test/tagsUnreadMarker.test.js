'use strict';
// row.__tagsUnread: on a host with no child process, an Original/mp4 row whose tags
// the JS reader could not read (where the VM runs ffprobe) is marked, so the web
// host takes that server from the VM. Never on the VM path.
// Files: the two recorded Atlantic heads (wave1 cassettes, bcdnt 206 answers of
// 65536 bytes). Their moov is 2.1 MB and 8.9 MB, so the audio track lies past
// what was recorded: the server answers 416 past the end, as a recording would miss.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const tagHost = require('../lib/media/tagHost');
const P = require('../providers/types/jsonSourceParts');

const HEADS = ['atlantic-head-rrr.mp4', 'atlantic-head-dhootha.mp4'];
let server;
let base;
test.before(async () => {
    server = http.createServer((req, res) => {
        const buf = fs.readFileSync(path.join(__dirname, 'fixtures/tags', path.basename(req.url.split('?')[0])));
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        const s = m ? Number(m[1]) : 0;
        if (s >= buf.length) { res.writeHead(416); return res.end(); }
        const e = Math.min(m && m[2] ? Number(m[2]) : buf.length - 1, buf.length - 1);
        res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${buf.length}` });
        return res.end(buf.subarray(s, e + 1));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); tagHost.useCapabilities(null); });

const SERVERLESS = { persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false };
const VM = { persistentMemory: true, backgroundTimers: true, persistentFilesystem: true, childProcesses: true, longRunningRequests: true };

async function runOriginalRows(caps, prefix) {
    const before = tagHost.useCapabilities(caps);
    try {
        const d = P.defaultDeps();
        const { probeAudioTracks } = require('../lib/media/mp4AudioProbe');
        const entries = HEADS.map((f) => ({ row: { url: `${base}/${prefix}/${f}`, languages: [] }, url: `${base}/${prefix}/${f}` }));
        // What deps.probeLater runs for each Original row (jsonSourceParts), awaited in the call on the own host.
        const work = Promise.all(entries.map((e) => probeAudioTracks(e.url, {})));
        const s = { d, tag: '[atlantic]', desc: 'test', startedAt: Date.now(), budgetMs: 15000 };
        const waited = await tagHost.awaitInCall(s, work);
        if (!waited) await work; // VM: the background read, settled for the test
        tagHost.markUnread(s, entries, waited);
        return entries.map((e) => e.row);
    } finally { tagHost.useCapabilities(before); }
}

test('own host (no child process): each recorded Atlantic file is marked, with the reason', async () => {
    const rows = await runOriginalRows(SERVERLESS, 'own');
    for (const r of rows) {
        assert.deepStrictEqual(r.languages, []);
        assert.match(r.__tagsUnread, /^JS reader: /);
    }
});

test('VM path (capabilities on): the same files are never marked', async () => {
    const rows = await runOriginalRows(VM, 'vm');
    for (const r of rows) assert.strictEqual(r.__tagsUnread, undefined);
});

test('a read still running at the time limit marks unlabelled rows on the own host only', () => {
    const row = { url: 'https://x.example/a.mp4', languages: [] };
    const tagged = { url: 'https://x.example/b.mp4', languages: ['Telugu'] };
    const own = { d: { tagsInCall: () => true, tagsUnread: () => null } };
    assert.strictEqual(tagHost.markUnread(own, [{ row }, { row: tagged }], { done: false }), 1);
    assert.strictEqual(row.__tagsUnread, 'tags still reading at the time limit');
    assert.strictEqual(tagged.__tagsUnread, undefined);
    const vmRow = { url: 'https://x.example/c.mp4', languages: [] };
    assert.strictEqual(tagHost.markUnread({ d: { tagsInCall: () => false, tagsUnread: () => 'x' } }, [{ row: vmRow }], { done: false }), 0);
    assert.strictEqual(vmRow.__tagsUnread, undefined);
});

test('a file read in full but with a field ffprobe would fill missing is marked too', async () => {
    const { unreadReason, probeAudioTracks } = require('../lib/media/mp4AudioProbe');
    const before = tagHost.useCapabilities(SERVERLESS);
    try {
        // An audio track whose sample entry (and its esds) the reader does not know: codec unknown.
        const src = fs.readFileSync(path.join(__dirname, 'fixtures/tags/tel.mp4'));
        const at = src.lastIndexOf(Buffer.from('mp4a'));
        const odd = Buffer.from(src);
        odd.write('zzzz', at, 'latin1');
        odd.write('xxxx', src.lastIndexOf(Buffer.from('esds')), 'latin1');
        const srv = http.createServer((req, res) => {
            const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
            const s = m ? Number(m[1]) : 0;
            const e = Math.min(m && m[2] ? Number(m[2]) : odd.length - 1, odd.length - 1);
            res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${odd.length}` });
            res.end(odd.subarray(s, e + 1));
        });
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        const url = `http://127.0.0.1:${srv.address().port}/odd.mp4`;
        const tracks = await probeAudioTracks(url, {});
        srv.close();
        assert.strictEqual(tracks[0].language, 'tel');
        assert.strictEqual(unreadReason(url), 'JS reader: codec unknown');
    } finally { tagHost.useCapabilities(before); }
});
