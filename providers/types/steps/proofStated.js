'use strict';
// Part C (proof) helper: the language a source states, and the audio list of one master.
//   statedLanguage(raw, { none, subtitleWords }) -> a known language or null. `none`: words that name no language
//     (lower case); subtitleWords: a "<lang> sub" source carries the original audio, so it states none.
//   renditionAudio(text, baseUrl, { dead, stamp, genericNames }) -> one audio entry per AUDIO rendition. The tag wins.
//     `stamp` names the master's only rendition when it is untagged and its name is empty or generic (counted
//     before dead renditions leave). A generic name is never a language.
const hls = require('../../../lib/media/hlsManifest');
const { knownLanguage } = require('../../../utils/streamSchema');

const NO_CODE = /^(und|unk|mul|zxx)$/i;

function statedLanguage(raw, { none = [], subtitleWords = false } = {}) {
    const text = String(raw || '').trim();
    if (!text) return null;
    if (subtitleWords && /\bsub(s|bed|titles?)?$/i.test(text)) return null;
    if (none.includes(text.toLowerCase())) return null;
    return knownLanguage(text);
}

// "[4] Telugu", "1. English", "Hindi (Original)" -> "Telugu", "English", "Hindi".
function cleanName(name) {
    return String(name || '').replace(/^\s*(\[\d+\]|\d+[.)])\s*/, '').replace(/\s*\(.*\)\s*$/, '').trim();
}

function renditionAudio(text, baseUrl, { dead = null, stamp = null, genericNames } = {}) {
    const generic = genericNames instanceof RegExp ? genericNames : new RegExp(genericNames || '^$', 'i');
    const all = hls.parseMedia(text, baseUrl, 'AUDIO');
    const single = all.length === 1;
    return all.filter((m) => !(dead && m.url && dead.has(m.url))).map((m) => {
        const code = String(m.languageCode || '').trim();
        const name = cleanName(m.name);
        const language = code && !NO_CODE.test(code) ? code
            : (single && stamp && (!name || generic.test(name))) ? stamp
            : (name && !generic.test(name)) ? name : null;
        return { language, name: name || null, channels: m.channels || null, codec: null };
    });
}

module.exports = { statedLanguage, renditionAudio, cleanName };
