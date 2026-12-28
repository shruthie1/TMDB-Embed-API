'use strict';
// Engine 3 decode body hook "decrypt.aesCbcSessionKey" (wave 4, DESIGN 2.2 and 5.2).
// The answer body is one base64 AES-128-CBC value whose key is learned per call:
// the session value (base64) as bytes, then a config key part (utf8), cut or
// zero-padded to `bytes` (16); the IV is the key. The plain text is JSON.
//
// Record keys read here (owned by step part "catalogue"):
//   decode.body.dataField  the cipher is the JSON answer's string field of this name
//                          when the body is such JSON, else the whole body
//   decode.body.bigIds     digit runs of 16 or more are quoted before the parse,
//                          so long ids keep every digit
//   decode.keyPart { field, bytes, value }  field: the config field of the key part;
//                          value: the value name of the session value (default "session")
// The key part is never a secret (DESIGN 5.2): it is read through ctx.config(field) and
// never logged. Errors carry the flags the engine reads (no retry): notCiphertext and keyError;
// their texts keep the self-heal class the server code had (see decryptText).
const { createDecipheriv } = require('crypto');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BIG_ID = /([:{[,]\s*)(\d{16,})/g;

/** Key bytes: base64 session value + key part, cut or zero-padded to `bytes`. */
function keyBytes(sessionValue, keyPart, bytes = 16) {
    const joined = Buffer.concat([
        Buffer.from(String(sessionValue == null ? '' : sessionValue), 'base64'),
        Buffer.from(String(keyPart == null ? '' : keyPart), 'utf8'),
    ]);
    return joined.length < bytes ? Buffer.concat([joined, Buffer.alloc(bytes - joined.length, 0)]) : joined.subarray(0, bytes);
}

/** The cipher text of an answer body: its string `dataField` when the body is JSON holding one, else the body. */
function cipherOf(body, dataField) {
    const text = String(body == null ? '' : body).trim();
    if (!dataField) return text;
    try {
        const j = JSON.parse(text);
        if (isObj(j) && typeof j[dataField] === 'string' && j[dataField]) return j[dataField].trim();
    } catch { /* not JSON: the body is the cipher */ }
    return text;
}

/** JSON text with digit runs of 16 or more quoted (a number would lose digits). */
function quoteBigIds(text) { return String(text).replace(BIG_ID, '$1"$2"'); }

/**
 * AES-128/192/256-CBC with iv = key, by key length; plain text out. The body is read as base64
 * the way the server code read it (characters outside base64 skipped), so the self-heal class
 * of a failure stays today's (lib/selfheal/classify.js): bytes that are no whole block (an HTML
 * page, an empty body) are drift, never a host move; a padding failure is a key failure.
 */
function decryptText(cipher, key) {
    const text = String(cipher);
    const buf = Buffer.from(text, 'base64');
    if (buf.length === 0 || buf.length % 16 !== 0) {
        const head = text.slice(0, 1) === '<' ? 'markup' : 'text';
        throw Object.assign(new Error(`upstream body is not ciphertext (${text.length} chars of ${head})`), { notCiphertext: true });
    }
    try {
        const d = createDecipheriv(`aes-${key.length * 8}-cbc`, key, key);
        return Buffer.concat([d.update(buf), d.final()]).toString('utf8');
    } catch (e) {
        throw Object.assign(new Error(`decrypt failed: ${e.message}`), { keyError: true });
    }
}

/**
 * Plain text to JSON, big ids kept when asked. The parse error text is kept as the server code
 * threw it (its class: drift), marked keyError so it is never retried.
 */
function parsePlain(text, bigIds) {
    try { return JSON.parse(bigIds ? quoteBigIds(text) : text); } catch (e) {
        throw Object.assign(new Error(`plain text: ${e.message}`), { keyError: true });
    }
}

/** The body hook: (body, ctx) -> JSON value. ctx.values and ctx.config: P0B request D2. */
function aesCbcSessionKey(body, ctx) {
    const src = (ctx && ctx.source) || {};
    const dec = isObj(src.decode) ? src.decode : {};
    const opts = isObj(dec.body) ? dec.body : {};
    const kp = isObj(dec.keyPart) ? dec.keyPart : {};
    const session = ctx && isObj(ctx.values) ? ctx.values[kp.value || 'session'] : undefined;
    if (session == null || session === '') throw Object.assign(new Error('no session value for the key'), { keyError: true });
    const part = ctx && typeof ctx.config === 'function' ? ctx.config(kp.field) : '';
    const plain = decryptText(cipherOf(body, opts.dataField), keyBytes(session, part, kp.bytes || 16));
    return parsePlain(plain, opts.bigIds === true);
}

module.exports = { aesCbcSessionKey, keyBytes, cipherOf, quoteBigIds, decryptText, parsePlain };
