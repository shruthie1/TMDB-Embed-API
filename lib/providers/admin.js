'use strict';
// Provider admin actions (docs/provider-architecture.md, section 9). The
// routes (routes/providerAdmin.js) check the login and the request; this file
// checks the content and writes through lib/providers/store.js.
//
// Every write needs the current `revision` (409 on mismatch) and a `reason`
// of 1 to 300 characters. A write is one row plus one audit row.
//
// Turning on: `state: 'on'` is refused unless this exact content has a
// passing test, less than 24 h old, that read real video bytes. A provider
// that was on and only changes label, group, order or favourite needs no new
// test. Undo (of an edit or a turn-off) follows the same rule: without a
// fresh pass it restores the content with state off and the answer carries
// notice RESTORED_OFF, unless that content was serving live right before the
// edit (servedRightBefore).
//
// Engine 2 (docs/provider-engine-spec.md sections 1, 6, 7): a test with no title runs the film
// test and, when a json-source record accepts.tv, the series test (Dhootha
// S1E1 by default). Turning such a record on needs both fresh; 409
// TEST_REQUIRED names the missing part. Each written row carries the current
// schemaVersion. A stored row that cannot run is listed in `broken`. Undo
// checks the row it would restore: an invalid one is refused (409 UNDO_INVALID).
//
// Self-heal (review 2026-12-26, finding 6): an admin setting replaces a live
// heal of that field (lib/selfheal/config drops it). The heal is kept with
// the history row (`before.heals`) and put back by an undo or a reset that
// makes the field what the heal was made over, unless a newer heal is in place.

const records = require('./records');
const schema = require('./schema');
const tests = require('./adminTest');
const { auditId } = require('./store');

const fail = (status, error, extra = {}) => Object.assign(new Error(error), { status, error, ...extra });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Stored changes as the admin sees them: the row layout (schemaVersion) is shown on its own.
const shown = (changes) => Object.fromEntries(Object.entries(changes || {}).filter(([k]) => !records.META_KEYS.includes(k)));
const shownSnap = (s) => (s && isObj(s.changes) ? { ...s, changes: shown(s.changes) } : s);

// A shipped provider's stored changes after an edit. `config` and `source` are
// partial: a field set to null, or to its shipped value, goes back to shipped.
// Every other field that equals the shipped value is dropped.
function mergeShipped(base, prev, value) {
    const changes = { ...(prev || {}), ...value };
    for (const k of ['config', 'source']) {
        if (!isObj(value[k])) continue;
        const merged = { ...((prev && prev[k]) || {}) };
        for (const [f, v] of Object.entries(value[k])) {
            if (v === null || same(v, (base[k] || {})[f])) delete merged[f]; else merged[f] = v;
        }
        if (Object.keys(merged).length) changes[k] = merged; else delete changes[k];
    }
    for (const k of Object.keys(changes)) if (k !== 'config' && k !== 'source' && same(changes[k], base[k])) delete changes[k];
    return changes;
}

/**
 * The editable settings of a shipped provider, each with where its value comes
 * from: shipped, edited by an admin, or set by self-heal (heal(id) gives the
 * heal state, utils/upstreamBase document()).
 */
function settingsOf(id, record, shipped, overlay, healDoc) {
    const fieldsMod = require('./configFields');
    const h = healDoc || {};
    return fieldsMod.fieldsOf(id).map((f) => {
        const sec = (overlay && overlay.changes && overlay.changes[f.in]) || {};
        const value = ((record && record[f.in]) || {})[f.key];
        let healed = null;
        const fh = h.fields && h.fields[f.key];
        if (fh && fh.value !== undefined) healed = { value: fh.value, at: fh.verifiedAt || null, how: fh.how || null };
        const hostField = (shipped.heal && shipped.heal.baseField) || 'bases';
        const first = Array.isArray(value) ? (typeof value[0] === 'string' ? value[0] : value[0] && value[0].api) : null;
        if (!healed && f.key === hostField && h.base && h.base.base && first) {
            const seed = String(h.base.seed || '').replace(/\/+$/, '');
            // A host heal counts only while it was made over today's first address.
            if (!seed || seed === String(first).replace(/\/+$/, '')) healed = { value: h.base.base, at: h.base.checkedAt || h.base.updatedAt || null, how: h.base.how || 'host heal', host: true };
        }
        return { key: f.key, kind: f.kind, label: f.label, help: f.help, in: f.in, max: f.max ?? null, min: f.min ?? null,
            placeholders: f.placeholders || null, single: Boolean(f.single),
            shipped: fieldsMod.shippedValue(shipped, f), value, edited: Object.prototype.hasOwnProperty.call(sec, f.key), healed };
    });
}

// The config and source keys whose stored value differs between two change sets.
function settingKeysChanged(prev, next) {
    const out = new Set();
    for (const k of ['config', 'source']) {
        const a = (prev && isObj(prev[k]) && prev[k]) || {};
        const b = (next && isObj(next[k]) && next[k]) || {};
        for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) if (!same(a[f], b[f])) out.add(f);
    }
    return [...out];
}

const DAY_MS = 24 * 3600000;

function createProviderAdmin({ store, tester, health = () => null, heal = () => null, healRestore = () => false, now = Date.now } = {}) {
    const st = () => (typeof store === 'function' ? store() : store);

    function checkWrite(body, current) {
        if (!isObj(body)) throw fail(400, 'BAD_REQUEST', { message: 'body must be a JSON object' });
        const reason = body.reason;
        if (typeof reason !== 'string' || !reason.trim() || reason.length > 300 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(reason)) {
            throw fail(400, 'REASON_REQUIRED', { message: 'reason: 1 to 300 characters' });
        }
        if (!Number.isInteger(body.revision)) throw fail(400, 'REVISION_REQUIRED', { message: 'revision: the revision you read' });
        if (body.revision !== current) throw fail(409, 'REVISION_CONFLICT', { revision: current, message: `the record is at revision ${current}; read it again` });
        return reason.trim();
    }
    const snapshot = (row) => (row ? { changes: row.changes || {}, isCustom: Boolean(row.isCustom), deletedAt: row.deletedAt || null } : null);
    const revisionOf = (id) => { const o = records.overlayOf(id); return o ? o.revision : 0; };

    // `expected` is the revision the client sent. The store compares it inside
    // the transaction that writes, so two writes from one revision give one
    // success and one REVISION_CONFLICT (review 2026-12-26, finding 3).
    async function commit(id, expected, nextRow, action, actor, reason, before, testResult = null) {
        // `asStored`: the changes are written exactly as they were stored (a
        // broken row deleted, or put back by undo): no schemaVersion rewrite.
        const changes = nextRow.asStored ? { ...(nextRow.changes || {}) } : { ...(nextRow.changes || {}), schemaVersion: records.SCHEMA_VERSION };
        const row = { id, changes, isCustom: Boolean(nextRow.isCustom), revision: expected + 1,
            deletedAt: nextRow.deletedAt || null, updatedBy: actor, updatedAt: now() };
        // The live heals of the settings this write changes, kept with the row (finding 6).
        const keys = records.isShipped(id) ? settingKeysChanged(before && before.changes, row.changes) : [];
        const heals = keys.length ? healsOf(id, keys) : null;
        // When the content being replaced last answered live: kept now, because
        // the health time moves on once the new content answers (servedRightBefore).
        const servedAt = Number((safeHealth(id) || {}).lastOkAt) || 0;
        const extra = { ...(heals ? { heals } : {}), ...(servedAt && (before || records.isShipped(id)) ? { servedAt } : {}) };
        const audit = { id: auditId(), providerId: id, revision: row.revision, action, actor, reason,
            before: before || Object.keys(extra).length ? { ...(snapshot(before) || { changes: {}, isCustom: false, deletedAt: null }), ...extra } : null,
            after: snapshot(row), testResult, at: now() };
        try {
            await st().write(row, audit, expected);
        } catch (e) {
            if (e.code === 'REVISION') throw fail(409, 'REVISION_CONFLICT', { revision: revisionOf(id) });
            if (e.code === 'STORE_UNAVAILABLE') throw fail(503, 'STORE_UNAVAILABLE', { message: e.message });
            if (e.code === 'SAVE_UNKNOWN') throw fail(503, 'SAVE_UNKNOWN', { message: e.message });
            throw e;
        }
        if (keys.length) restoreHeals(id, keys);
        return describe(id);
    }

    function healsOf(id, keys) {
        const doc = safeHeal(id);
        const fields = (doc && doc.fields) || {};
        const out = {};
        for (const k of keys) if (isObj(fields[k]) && fields[k].value !== undefined) out[k] = fields[k];
        return Object.keys(out).length ? out : null;
    }
    // After a write: for each changed setting, the newest heal kept with a
    // history row goes back in place when the field is now what it was made
    // over and no newer valid heal is there (utils/upstreamBase restoreField
    // decides; it also refuses a heal past its life or one an admin undid).
    function restoreHeals(id, keys) {
        let rows = null;
        for (const k of keys) {
            rows = rows || st().history(id, 200);
            for (const a of rows) {
                const h = a.before && isObj(a.before.heals) ? a.before.heals[k] : null;
                if (!h) continue;
                let ok = false;
                try { ok = healRestore(id, k, h); } catch { ok = false; }
                if (ok) break;
            }
        }
    }

    /** The test result that counts for a record's current content, or null. */
    function lastTest(record) {
        const r = st().testGet(tests.contentHash(record));
        return r ? summary(r, record) : null;
    }
    const part = (p) => (p ? { passed: Boolean(p.passed), videoBytes: Boolean(p.videoBytes), at: p.at || null, languages: p.languages || [],
        qualities: p.qualities || [], proof: p.proof || 'none', steps: p.steps || [], title: p.title || null, advice: p.advice || null } : null);
    function summary(r, record) {
        const need = record ? tests.needFor(record) : { either: true };
        const missing = tests.missingParts(r, r.contentHash, now(), need);
        const film = 'film' in r || 'series' in r ? r.film : (tests.partOf(r.title) === 'film' ? r : null);
        const series = 'film' in r || 'series' in r ? r.series : (tests.partOf(r.title) === 'series' ? r : null);
        return { passed: r.passed, videoBytes: r.videoBytes, at: r.at, fresh: missing.length === 0, missing,
            languages: r.languages || [], qualities: r.qualities || [], advice: r.advice || null, steps: r.steps || [], title: r.title || null,
            film: part(film), series: part(series) };
    }

    /** One provider as the admin sees it. */
    function describe(id) {
        const o = records.overlayOf(id);
        const shipped = records.shippedOf(id);
        const live = records.get(id);
        if (!shipped && !o) return null;
        const record = live || (o && o.isCustom ? records.draftRecord({ ...o }) : null);
        return {
            id, custom: !shipped, deleted: Boolean(o && o.deletedAt), deletedAt: (o && o.deletedAt) || null,
            broken: records.brokenOf(id),
            buildError: records.buildErrorOf(id),
            type: record ? record.type : null, state: record ? record.state : null,
            revision: o ? o.revision : 0, updatedBy: (o && o.updatedBy) || null, updatedAt: (o && o.updatedAt) || null,
            record, shipped: shipped || null, changes: o ? shown(o.changes) : {}, schemaVersion: o ? (o.changes.schemaVersion ?? 0) : null,
            editable: shipped ? schema.SHIPPED_EDITABLE : schema.CUSTOM_EDITABLE,
            settings: shipped ? settingsOf(id, record, shipped, o, safeHeal(id)) : [],
            settingsLocked: shipped ? require('./configFields').lockedWhy(id) : null,
            lastTest: record ? lastTest(record) : null,
            health: health(id),
        };
    }

    function safeHeal(id) { try { return heal(id) || null; } catch { return null; } }

    // A record that cannot run is sent once, in `broken`, never in `providers`.
    function list() {
        const broken = brokenList();
        const bad = new Set(broken.map((b) => b.id));
        const ids = [...new Set([...records.all().map((r) => r.id), ...records.overlayRows().map((r) => r.id)])].filter((id) => !bad.has(id));
        return { providers: ids.map(describe).filter(Boolean), storage: st().status(), revision: records.revision(),
            reasons: schema.PROXY_REASONS, types: schema.createTypes(), broken, jsonSource: jsonSourceInfo() };
    }
    // Stored rows that cannot run, then live records the server could not build
    // (fix brief G1). `provider` is the row as describe() gives it, for the
    // admin page's actions (undo, delete, history).
    function brokenList() {
        const stored = records.brokenRows();
        const built = records.buildFailureRows().filter((b) => !stored.some((x) => x.id === b.id))
            .map((b) => ({ id: b.id, error: b.error, schemaVersion: (records.overlayOf(b.id) || { changes: {} }).changes.schemaVersion ?? null }));
        return [...stored, ...built].map((b) => ({ ...b, provider: describe(b.id) }));
    }
    // What the admin form needs to build a json-source record (spec section 7).
    function jsonSourceInfo() {
        const engine = require('../../providers/types/json-source');
        const hooks = require('../../providers/types/jsonSourceHooks');
        let described = {};
        try { described = (typeof hooks.describe === 'function' && hooks.describe()) || {}; } catch { described = {}; }
        return { engine: engine.FORM_ENGINE, maxEngine: engine.ENGINE_VERSION, hooks: described,
            placeholders: [...require('../../providers/types/template').V2_BUILTINS] };
    }

    function needsTest(before, after) {
        if (after.state !== 'on') return false;
        if (before && before.state === 'on' && tests.contentHash(before) === tests.contentHash(after)) return false;
        return true;
    }
    const PART_WORDS = { film: `the film test (default TMDB ${tests.DEFAULT_TITLE.tmdbId})`,
        series: `the series test (default TMDB ${tests.DEFAULT_SERIES.tmdbId} S${tests.DEFAULT_SERIES.season}E${tests.DEFAULT_SERIES.episode})` };
    function assertTested(record) {
        const hash = tests.contentHash(record);
        const r = st().testGet(hash);
        const missing = tests.missingParts(r, hash, now(), tests.needFor(record));
        if (missing.length) {
            throw fail(409, 'TEST_REQUIRED', { missing, contentHash: hash,
                message: `turning on needs a passing test of this exact content, less than 24 h old, that read real video bytes; missing: ${missing.map((k) => PART_WORDS[k]).join(' and ')}` });
        }
        return summary(r, record);
    }

    async function create(body, actor) {
        if (!isObj(body)) throw fail(400, 'BAD_REQUEST');
        const { revision, reason, ...input } = body;
        const taken = records.isShipped(input.id) || records.isRetired(input.id) || Boolean(records.overlayOf(input.id));
        const why = checkWrite({ revision, reason }, 0);
        const v = await schema.validateCreate(input, { shippedIds: records.all().filter((r) => records.isShipped(r.id)).map((r) => r.id) });
        if (!v.ok) throw fail(400, 'INVALID', { errors: v.errors });
        if (taken) throw fail(409, 'ID_TAKEN', { message: 'this id is in use, or was used; restore a deleted one with undo' });
        const { id, ...changes } = v.value;
        return commit(id, 0, { changes, isCustom: true }, 'create', actor, why, null);
    }

    function existing(id) {
        const o = records.overlayOf(id);
        if (!records.isShipped(id) && !(o && o.isCustom)) throw fail(404, 'PROVIDER_NOT_FOUND');
        if (o && o.deletedAt) throw fail(409, 'DELETED', { message: 'deleted: undo restores it' });
        return o;
    }

    async function patch(id, body, actor) {
        const o = existing(id);
        const why = checkWrite(body, o ? o.revision : 0);
        const shipped = records.isShipped(id);
        const broken = records.brokenOf(id);
        if (broken && /^(newer schema|bad schemaVersion)/.test(broken.error)) {
            throw fail(409, 'NEWER_SCHEMA', { message: `this row was written by a newer server (${broken.error}); edit it there` });
        }
        // A broken custom row is not live: it is edited from its stored row, so an edit can repair it.
        const before = records.get(id) || (!shipped && o ? records.draftRecord(o) : records.shippedOf(id));
        const v = await schema.validateChanges(before, body.changes, { shipped });
        if (!v.ok) throw fail(400, 'INVALID', { errors: v.errors });
        let changes;
        if (shipped) {
            // Only the fields that differ from the shipped record are kept.
            changes = mergeShipped(records.shippedOf(id), o && o.changes, v.value);
        } else {
            changes = { ...o.changes, ...v.value };
        }
        const after = records.draftRecord({ id, changes, isCustom: !shipped });
        const tested = needsTest(before, after) ? assertTested(after) : null;
        return commit(id, body.revision, { ...(o || {}), changes, isCustom: !shipped, deletedAt: null }, 'update', actor, why, o, tested);
    }

    async function remove(id, body, actor) {
        if (records.isShipped(id)) throw fail(409, 'SHIPPED_PROVIDER', { message: 'a shipped provider cannot be deleted: turn it off instead' });
        const o = existing(id);
        const why = checkWrite(body, o.revision);
        return commit(id, body.revision, { ...o, deletedAt: now(), asStored: Boolean(records.brokenOf(id)) }, 'delete', actor, why, o);
    }

    async function undo(id, body, actor) {
        const o = records.overlayOf(id);
        if (!records.isShipped(id) && !(o && o.isCustom)) throw fail(404, 'PROVIDER_NOT_FOUND');
        const why = checkWrite(body, o ? o.revision : 0);
        const last = st().latestAudit(id);
        if (!last) throw fail(409, 'NOTHING_TO_UNDO');
        const b = last.before;
        let next;
        if (b) next = { changes: b.changes || {}, isCustom: b.isCustom, deletedAt: b.deletedAt || null };
        else if (o && o.isCustom) next = { changes: o.changes, isCustom: true, deletedAt: now() }; // undo of create is delete
        else next = { changes: {}, isCustom: false, deletedAt: null }; // back to the shipped record
        // The PATCH rule (review 2026-12-26, finding 5): undo may not turn a
        // provider on, or change what a running one fetches, without a fresh
        // passing test of that exact content. Without one it restores the
        // content with state off and says so. A pure label, group, order or
        // favourite undo on a running provider needs no test.
        let notice = null;
        let tested = null;
        if (!next.deletedAt) {
            // The restored row runs the load rules (spec section 1): migrate, then check.
            // An invalid one is refused, except by the undo of a delete: that puts
            // the stored row back as it was, broken and never served.
            const m = records.migrateChanges(next.changes);
            let invalid = m.error ? `cannot load: ${m.error}` : null;
            if (!invalid && next.isCustom) {
                try { schema.checkStoredRecord(records.draftRecord({ id, changes: m.changes, isCustom: true })); } catch (e) {
                    invalid = `cannot run: ${String(e.message || e).slice(0, 400)}`;
                }
            }
            if (invalid && last.action !== 'delete') throw fail(409, 'UNDO_INVALID', { message: `the row undo would restore ${invalid}` });
            if (invalid) next = { ...next, asStored: true };
            else next = { ...next, changes: m.changes };
        }
        if (!next.deletedAt && !next.asStored) {
            const current = records.get(id) || null;
            const after = records.draftRecord({ id, changes: next.changes, isCustom: next.isCustom });
            if (needsTest(current, after)) {
                const hash = tests.contentHash(after);
                const r = st().testGet(hash);
                if (tests.freshPass(r, hash, now(), tests.needFor(after))) tested = summary(r, after);
                else if (servedRightBefore(id, last, after, r)) tested = null;
                else {
                    next = { ...next, changes: offChanges(id, next) };
                    notice = { code: 'RESTORED_OFF', message: 'restored with state off: this content has no passing test under 24 h old; test it, then turn it on', contentHash: hash };
                }
            }
        }
        const provider = await commit(id, body.revision, next, 'undo', actor, why, o, tested);
        return notice ? { provider, notice } : { provider };
    }
    // Findings 5 and round 4 C: undo of an edit or of a turn-off gives back
    // what was serving. Proven when the row before it was on with exactly this
    // content, that content answered live (servedAt, kept by commit) after it was put
    // in place and less than 24 h before the edit, the edit is under 24 h old
    // (the life of a test pass), and no test of this content failed since.
    // A provider that was off, never served, or failed its test comes back off.
    function servedRightBefore(id, last, after, latestTest) {
        if (!last || last.action === 'create') return false;
        // A shipped provider's first edit has no stored row before it: the shipped record.
        const b = last.before || (records.isShipped(id) ? { changes: {}, isCustom: false, deletedAt: null } : null);
        if (!b || b.deletedAt) return false;
        const at = Number(last.at);
        if (!(now() - at < DAY_MS)) return false;
        const prev = records.draftRecord({ id, changes: b.changes || {}, isCustom: b.isCustom });
        const hash = tests.contentHash(after);
        if (prev.state !== 'on' || tests.contentHash(prev) !== hash) return false;
        if (latestTest && latestTest.contentHash === hash && !latestTest.passed) return false;
        const older = st().history(id, 2)[1];
        const okAt = Number(b.servedAt) || 0;
        return okAt <= at && at - okAt < DAY_MS && okAt > (older ? Number(older.at) : 0);
    }
    function safeHealth(id) { try { return health(id); } catch { return null; } }
    // `next.changes` with state off (a shipped record keeps only fields that differ).
    function offChanges(id, next) {
        const changes = { ...next.changes, state: 'off' };
        if (!next.isCustom && same(changes.state, records.shippedOf(id).state)) delete changes.state;
        return changes;
    }

    function history(id) {
        if (!records.isShipped(id) && !records.overlayOf(id)) throw fail(404, 'PROVIDER_NOT_FOUND');
        return { id, history: st().history(id, 200).map((a) => ({ revision: a.revision, action: a.action, actor: a.actor, reason: a.reason,
            before: shownSnap(a.before), after: shownSnap(a.after), test: a.testResult ? { passed: a.testResult.passed, at: a.testResult.at, videoBytes: a.testResult.videoBytes } : null,
            at: a.at, pushed: a.pushed })) };
    }

    /**
     * Test a record without saving. With no title: the film test and, when the
     * record needs one, the series test. With a title: that title only. The
     * parts join the kept result of the same content hash.
     */
    async function runAndKeep(record, title, row, opts) {
        const need = tests.needFor(record);
        const titles = Object.keys(title || {}).length ? [title]
            : [...(need.film || need.either ? [{}] : []), ...(need.series ? [{ ...tests.DEFAULT_SERIES }] : [])];
        const runs = [];
        // One time limit for the whole call, the one 86b1840 gave a call
        // (testChild.TIME_LIMIT_MS): the film and series tests share it (fix brief M2).
        const deadline = Date.now() + require('./testChild').TIME_LIMIT_MS;
        for (const t of titles) {
            if (runs.length && opts && opts.signal && opts.signal.aborted) break;
            if (runs.length && Date.now() >= deadline) break;
            runs.push(await tester(record, t, row, { ...(opts || {}), deadline }));
        }
        const hash = runs[0].contentHash;
        // A stored or returned test row never holds a known secret value (engine 2 review B1):
        // the tested record's own secrets (fix brief R3).
        const { scrubDeep } = require('./secretScrub');
        const who = { record };
        const result = scrubDeep(tests.combine(st().testGet(hash), runs.map((r) => scrubDeep(r, [], who)), record), [], who);
        st().testPut(hash, record.id, result);
        return result;
    }

    /** POST /providers/test: a draft (new) or changes to an existing record. */
    async function testDraft(body, opts) {
        if (!isObj(body)) throw fail(400, 'BAD_REQUEST');
        let record;
        let row;
        if (isObj(body.draft)) {
            const { revision: _r, reason: _w, ...input } = body.draft;
            const v = await schema.validateCreate({ ...input, state: 'off' }, { shippedIds: [] });
            if (!v.ok) throw fail(400, 'INVALID', { errors: v.errors });
            const { id, ...changes } = v.value;
            record = records.draftRecord({ id, changes, isCustom: true });
            row = { id, changes, isCustom: true, revision: 0, deletedAt: null };
        } else if (typeof body.id === 'string') {
            const o = existing(body.id);
            const before = records.get(body.id);
            const shipped = records.isShipped(body.id);
            let changes = (o && o.changes) || {};
            if (isObj(body.changes) && Object.keys(body.changes).length) {
                const v = await schema.validateChanges(before, body.changes, { shipped });
                if (!v.ok) throw fail(400, 'INVALID', { errors: v.errors });
                changes = shipped ? mergeShipped(records.shippedOf(body.id), changes, v.value) : { ...changes, ...v.value };
            }
            record = records.draftRecord({ id: body.id, changes, isCustom: !shipped });
            row = { ...(o || {}), id: body.id, changes, isCustom: !shipped, deletedAt: null };
        } else throw fail(400, 'BAD_REQUEST', { message: 'send draft (a new provider) or id with changes' });
        return runAndKeep(record, checkTitle(body.title), row, opts);
    }

    async function testSaved(id, body = {}, opts) {
        const o = existing(id);
        return runAndKeep(records.get(id) || (o ? records.draftRecord(o) : records.shippedOf(id)), checkTitle(body && body.title), o || null, opts);
    }

    function checkTitle(t) {
        if (t === undefined || t === null) return {};
        if (!isObj(t)) throw fail(400, 'BAD_TITLE');
        const out = {};
        if (t.tmdbId !== undefined) { if (!/^\d{1,9}$/.test(String(t.tmdbId))) throw fail(400, 'BAD_TITLE', { message: 'tmdbId: digits' }); out.tmdbId = String(t.tmdbId); }
        if (t.type !== undefined) { if (!['movie', 'tv'].includes(t.type)) throw fail(400, 'BAD_TITLE', { message: "type: 'movie' or 'tv'" }); out.type = t.type; }
        for (const k of ['season', 'episode']) {
            if (t[k] !== undefined && t[k] !== null) { if (!Number.isInteger(t[k]) || t[k] < 0 || t[k] > 999) throw fail(400, 'BAD_TITLE', { message: `${k}: a whole number` }); out[k] = t[k]; }
        }
        if (out.type === 'tv' && !(out.season && out.episode)) throw fail(400, 'BAD_TITLE', { message: 'a series test needs season and episode' });
        return out;
    }

    return { list, describe, create, patch, remove, undo, history, testDraft, testSaved };
}

module.exports = { createProviderAdmin, mergeShipped };
