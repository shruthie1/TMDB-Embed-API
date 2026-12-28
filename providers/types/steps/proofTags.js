'use strict';
// Part C (proof) helper: may a file's own audio tags (TS PMT) label an untagged row?
//   tagLabel(row, tracks, { language, codes, ignore, claim }) -> { languages } or { why } (left off) or null (nothing to do)
//   - only a row with no languages, and only when the tags name some language;
//   - never after the plan dropped the row's claim because its own tag disagrees (reason 'tag');
//   - after another drop only when the one tag is the listed language;
//   - never when every tag is in `ignore` (an encoder default such as English).
//   languages: the claim language first, then the others in tag order.
const tsLang = require('../../../lib/media/tsLanguages');

function claimFirst(langs, { language, codes = {} }) {
    const first = (l) => String(l).toLowerCase() === String(language).toLowerCase() || codes[String(l).toLowerCase()] === language;
    return [...langs.filter(first), ...langs.filter((l) => !first(l))];
}

function tagLabel(row, tracks, o) {
    const langs = claimFirst(tsLang.languagesOf(tracks), o);
    if (!row || (row.languages && row.languages.length) || !langs.length) return null;
    const claim = o.claim || null;
    if (claim && claim.reason === 'tag') return { why: 'claim dropped, its own tag disagrees' };
    if (claim && !(langs.length === 1 && claim.listed && langs[0] === claim.listed)) return { why: `claim ${claim.listed || '?'} dropped (${claim.reason || '?'}), tag is not the listed language` };
    if (langs.every((l) => (o.ignore || []).includes(l))) return { why: 'only ignored tags (encoder default)' };
    return { languages: langs };
}

// Applies a label: languages, their source, and tagged audio entries when the row has none.
function applyTagLabel(row, languages) {
    row.languages = languages;
    row.languageSource = 'ts-pmt';
    if (!row.audio || !row.audio.length) row.audio = languages.map((language) => ({ language, name: null, channels: null, codec: null, tagged: true }));
    return row;
}

// One tag repeated on two or more distinct files listed as two or more different languages, none of them the tag,
// is the packager's default, not the audio's language: those files count as untagged and keep their listed
// languages. A single disagreeing file still takes its tag.
//   pairs: [{ row, listed: [known languages], file: one key per file, tags: [languages] | null }] -> Set of rows
function packagerDefaults(pairs) {
    const byTag = new Map();
    for (const p of pairs || []) {
        if (!p.tags || p.tags.length !== 1 || !p.listed || !p.listed.length || p.listed.includes(p.tags[0])) continue;
        if (!byTag.has(p.tags[0])) byTag.set(p.tags[0], []);
        byTag.get(p.tags[0]).push(p);
    }
    const out = new Set();
    for (const rows of byTag.values()) {
        if (new Set(rows.map((r) => r.listed.join('/'))).size < 2 || new Set(rows.map((r) => r.file)).size < 2) continue;
        for (const r of rows) out.add(r.row);
    }
    return out;
}

module.exports = { tagLabel, applyTagLabel, claimFirst, packagerDefaults };
