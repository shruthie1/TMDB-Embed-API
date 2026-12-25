'use strict';
// A Telugu label that is only a GUESS, and that failed on this title, must not
// keep a working untagged row below it. Srimathi (TMDB 1737773, 2026-12-23):
// a MultiMovies row labelled Telugu by its page stayed first after repeated
// failures while an untagged row played.
//
// Rule (apiServer.js sortStreamsCanonically, web backend.js sourceTier, APK
// Ranking.tier read the labels this returns):
//   - "guess-failed": preferred language in `languages`, not proven (below),
//     play_fails >= 2 for this title in source_stats. A success resets
//     play_fails (utils/store.js recordPlayback), which ends it. It also ends
//     GUESS_RETRY_MS (7 days) after the last failure, so a bad day does not
//     hide a Telugu file for months; one more failure then starts it again.
//     A wrong length (runtime mismatch) does not heal: no failedAt, no end.
//   - "untagged-ok": no languages, and it played (played_ok_at, no failure
//     since) or its byte check passed.
//   Labels are given only when both kinds exist in one answer. The order is
//   then: Telugu rows, untagged-ok, guess-failed, everything else. A row known
//   to be another language never rises above the guess. Nothing is dropped
//   and no label or language is changed.
//
// Proof of the preferred language:
//   - a file header tag (languageSource "ts-pmt" / "mp4-tag");
//   - a manifest tag: a rendition marked `tagged` (lib/media/taggedHlsRow.js),
//     or whose languageCode is an ISO tag ("tel", "te-IN"). A page word copied
//     into audio[] arrives as a full name ("Telugu") and is not a tag;
//   - the CastleTV listing, which names each file's language
//     (providers/castletv.js applyVerdict keeps it for an untagged file);
//   - a hybrid row, whose audio is picked by its language.
// A byte check proves bytes, not language. An "eng" packager tag proves
// nothing about Telugu, and Vidrift's embed hint is a page word.

const { canonicalLanguage } = require('../../utils/streamSchema');

const GUESS_FAILED = 'guess-failed';
const UNTAGGED_OK = 'untagged-ok';
const MIN_FAILS = 2;
const GUESS_RETRY_MS = 7 * 86400000;
// Records whose languages come from a trusted listing (languages.from 'listing').
const records = require('../providers/records');
const listing = records.live(() => new Set(records.idsWhere((r) => r.languages.from === 'listing')));
const ISO_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

function same(value, preferred) {
    const a = canonicalLanguage(value);
    const b = canonicalLanguage(preferred);
    return Boolean(a && b) && a.toLowerCase() === b.toLowerCase();
}

function hasPreferred(row, preferred) {
    return Array.isArray(row && row.languages) && row.languages.some((l) => same(l, preferred));
}

/** True when the row's preferred-language label rests on a tag or a trusted listing. */
function preferredProven(row, preferred) {
    if (!hasPreferred(row, preferred)) return false;
    if (row.hybrid || row.languageSource) return true;
    if (listing().has(String(row.provider || '').toLowerCase())) return true;
    return (Array.isArray(row.audio) ? row.audio : []).some((a) => a && same(a.language, preferred)
        && (a.tagged === true || (ISO_TAG.test(String(a.languageCode || '')) && same(a.languageCode, preferred))));
}

/**
 * rows[i] with facts[i] = { fails, playedOk, failedAt } from this title's
 * source_stats. failedAt null: the failure has no end.
 * Returns one label per row: GUESS_FAILED, UNTAGGED_OK or null. Pure.
 */
function guessDemotion(rows, facts, preferred, now = Date.now()) {
    const list = Array.isArray(rows) ? rows : [];
    const f = (i) => (facts && facts[i]) || {};
    const recent = (i) => f(i).failedAt == null || now - f(i).failedAt < GUESS_RETRY_MS;
    const failed = list.map((r, i) => Boolean(r) && hasPreferred(r, preferred) && !preferredProven(r, preferred)
        && Number(f(i).fails || 0) >= MIN_FAILS && recent(i));
    const working = list.map((r, i) => Boolean(r) && !r.hybrid
        && !(Array.isArray(r.languages) && r.languages.length)
        && (Boolean(f(i).playedOk) || Boolean(r.byteCheck && r.byteCheck.ok === true)));
    if (!failed.some(Boolean) || !working.some(Boolean)) return list.map(() => null);
    return list.map((_, i) => (failed[i] ? GUESS_FAILED : working[i] ? UNTAGGED_OK : null));
}

/** The row with `langRank` set to `rank`, or removed when null. Same object when unchanged. */
function withLangRank(row, rank) {
    if (!row) return row;
    if (rank) return row.langRank === rank ? row : { ...row, langRank: rank };
    if (!('langRank' in row)) return row;
    const { langRank, ...rest } = row; // eslint-disable-line no-unused-vars
    return rest;
}

module.exports = { preferredProven, guessDemotion, withLangRank, GUESS_FAILED, UNTAGGED_OK, MIN_FAILS, GUESS_RETRY_MS, get LISTING_PROVIDERS() { return listing(); } };
