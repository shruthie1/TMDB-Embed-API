'use strict';
// json-source flow, engine 1 find and read (profile find 'oneRequest'): one request, the engine 1 pick,
// the head read of files and the master read.
// A part of the one flow: jsonSourceFlow.js create() installs it on the resolver context `flow`
// (the record, options and every part's functions) and calls across parts through it.

const P = require('./jsonSourceParts');
const B = require('./jsonSourceBlocks');
const tagged = require('../../lib/media/masterRow');
const { rowsNotListed, ONE } = require('./jsonSourceFlowShared');

const { httpsLink, shapeError } = P;

/** Adds this part's functions to the resolver context; gives the ones other parts call. */
module.exports = function install(flow) {
    const wrongFilm = (...a) => flow.wrongFilm(...a);
    const runtimeOn = (...a) => flow.runtimeOn(...a);
    const clean = (...a) => flow.clean(...a);

    // ---- engine 1 find and read (profile find 'oneRequest') ----

    /** The engine 1 finder: { kind, links, subtitles } or { notListed, why }. Throws on a broken or throttled answer. */
    async function findOne(s, ids) {
        const ctx = { source: s.source, title: s.title, ids, now: s.d.now(), label: s.label, runPattern: s.runPattern };
        const req = await ONE().buildRequest(ctx);
        if (!req || typeof req.url !== 'string') throw new Error(`${s.label} request could not be built`);
        const res = await s.read(req.url, { headers: req.headers || {} });
        // A throttle answer first (old quotaError ran before any status rule).
        { const t = B.throttleError(s, 'request', res); if (t) throw t; }
        if (s.statuses.notListed.includes(res.status)) return { notListed: true };
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} request HTTP ${res.status}`), { status: res.status });
        const text = await ONE().decode(String(res.text == null ? '' : res.text), ctx);
        if (typeof text !== 'string') throw shapeError(s.label);
        const root = await ONE().extract(text, ctx);
        if (root == null) return { notListed: true };
        const found = await ONE().pick(root, ctx);
        if (!found || found.notListed) return { notListed: true, why: found && found.why };
        if (!['files', 'master'].includes(found.kind) || !Array.isArray(found.links)) throw shapeError(s.label);
        const links = found.links.filter((l) => l && httpsLink(l.url));
        if (!links.length) return { notListed: true };
        return { kind: found.kind, links, subtitles: Array.isArray(found.subtitles) ? found.subtitles : [] };
    }

    /** The engine 1 host read for a finder's answer. `refind` gives a fresh answer once on an expired link. */
    function readHost(s, found, refind) {
        return found.kind === 'master' ? readMasterOne(s, found, refind) : readFilesOne(s, found);
    }

    /** One head read proves the files are there and, for a film, the right one: the best Telugu file first, else the best file. */
    async function headRead(s, rows, headers) {
        const best = [...rows].sort((a, b) => Number(b.languages.includes('Telugu')) - Number(a.languages.includes('Telugu')) || P.heightOf(b) - P.heightOf(a))[0];
        let head;
        try {
            head = await s.read(best.url, { bytes: true, maxBytes: P.HEAD_BYTES + 1, headers: { ...headers, Range: `bytes=0-${P.HEAD_BYTES}` } });
        } catch (e) {
            const said = s.profile.secrets ? clean(s, String(e && e.message)) : String(e && e.message);
            throw new Error(`${s.label} file unreachable (${said.slice(0, 60)})`);
        }
        { const t = B.throttleError(s, 'file', head); if (t) throw t; }
        if (head.status !== 200 && head.status !== 206) throw new Error(`${s.label} file HTTP ${head.status}`);
        const bytes = Buffer.isBuffer(head.bytes) ? head.bytes : Buffer.from(head.bytes || []);
        if (!/ftyp/.test(bytes.subarray(0, 64).toString('latin1'))) throw new Error(`${s.label} file not mp4`);
        return { best, bytes };
    }

    /** The file's length under the record's length rule: 'ok' | 'shorter' | 'mismatch' | 'unknown', with seconds and want. */
    async function fileLength(s, bytes) {
        const { mp4Seconds } = require('../../lib/selfheal/proof');
        const seconds = mp4Seconds(bytes);
        const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
        return { verdict: tagged.lengthVerdict(s.lengthRule, seconds, want), seconds, want };
    }

    async function readFilesOne(s, found) {
        const headers = { ...(s.source.playbackHeaders || {}) };
        const ctx = { source: s.source, title: s.title, label: s.label };
        const originalTags = (link, said) => (said.original ? P.shapeTags(s.d.cachedTags(link.url)) : null);
        const said = (await Promise.all(found.links.map((l) => ONE().label(l, ctx)))).map((x) => ({
            original: Boolean(x && x.original),
            audioName: String((x && x.audioName) || 'Unknown').slice(0, 40),
            language: x && typeof x.language === 'string' ? x.language : null,
        }));
        const rows = found.links.map((l, i) => P.fileRow(s.rec, l, said[i], found.subtitles, originalTags(l, said[i]), headers));
        if (!rows.length) return rowsNotListed();
        const { best, bytes } = await headRead(s, rows, headers);
        if (runtimeOn(s)) {
            const { verdict, seconds, want } = await fileLength(s, bytes);
            if (verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
            if (verdict === 'shorter') B.markShorter(s, best, seconds, want);
        }
        await probeCold(s, rows, found, said);
        return rows;
    }

    // On a host that finishes tags in the call (lib/media/tagHost), the probe is waited for here.
    async function probeCold(s, rows, found, said) {
        const cold = rows.map((row, i) => ({ row, url: found.links[i].url })).filter((x, i) => said[i].original && s.d.cachedTags(found.links[i].url) === undefined);
        const tagHost = require('../../lib/media/tagHost');
        const waited = cold.length ? await tagHost.awaitInCall(s, s.d.probeLater(s.rec.id, s.title.tmdbId, cold)) : null;
        // Every Original row (cold now or read before): a JS read that ended unknown marks it for the fallback host.
        tagHost.markUnread(s, rows.map((row, i) => ({ row, url: found.links[i].url })).filter((x, i) => said[i].original), waited);
        console.log(`${s.tag} ${s.desc}: ${rows.length} file(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
    }

    /** A master's length under the record's length rule (the smallest variant, one read). */
    async function masterLength(s, text, url, want, headers) {
        const rc = await tagged.runtimeCheck(text, url, want, (u) => s.read(u, { headers, playlist: true }));
        return { ...rc, oneLevel: rc.verdict, verdict: rc.verdict === 'mismatch' ? tagged.lengthVerdict(s.lengthRule, rc.seconds, want) : rc.verdict };
    }

    async function readMasterOne(s, found, refind) {
        const headers = { ...(s.source.playbackHeaders || {}) };
        const hosts = (s.rec.hostRoutes || []).map((h) => h.host).filter(Boolean);
        let master = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            const url = found.links[0].url;
            const host = new URL(url).hostname;
            if (hosts.length && !hosts.includes(host)) console.log(`${s.tag} master on a new host ${host} for ${s.desc}`);
            master = await s.read(url, { headers, playlist: true });
            // An expired link from the finder: one fresh finder answer, then stop.
            if (!s.statuses.expired.includes(master.status) || attempt === 1) break;
            console.log(`${s.tag} master ${master.status} for ${s.desc}: finder read again for a fresh link`);
            found = await refind();
            if (found.notListed) return rowsNotListed();
        }
        { const t = B.throttleError(s, 'master', master); if (t) throw t; }
        if (master.status !== 200) throw Object.assign(new Error(`${s.label} master HTTP ${master.status}`), { status: master.status });
        const masterUrl = found.links[0].url;
        const row = tagged.rowFromMaster(master.text, masterUrl, { provider: s.rec.id, display: s.label, headers, subtitles: found.subtitles });
        if (!row) throw new Error(`${s.label} master has no variants`);
        if (runtimeOn(s)) {
            const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
            const rc = await masterLength(s, master.text, masterUrl, want, headers);
            if (rc.verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${want}m; row dropped`);
                return wrongFilm(s, 1);
            }
            if (rc.verdict === 'shorter') B.markShorter(s, row, rc.seconds, want);
            if (rc.seconds) console.log(`${s.tag} ${s.desc} runtime ${Math.round(rc.seconds / 60)}m vs TMDB ${want || '-'}m (${rc.oneLevel})`);
        }
        console.log(`${s.tag} ${s.desc}: 1 master ${row.quality} audio=${row.languages.join('/') || 'und'}`);
        return [row];
    }

    return { headRead, fileLength, probeCold, masterLength, findOne, readHost };
};
