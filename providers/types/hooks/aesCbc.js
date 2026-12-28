'use strict';
// Engine 3 decode body hook "decrypt.aesCbc" (wave 3). The whole answer body is one
// base64 AES-256-CBC value whose plain text is JSON. Moved as it is from the code
// server it replaces: the body alphabet maps "-_." to "/" and "@" to "+", white space
// is dropped and the padding is restored. Key: decode.secrets[0] (32 bytes),
// IV: decode.secrets[1] (16 bytes).
// Errors keep the old texts, which the self-heal classifier reads:
//   not ciphertext (an HTML page or another answer): "drift", the host streak counts;
//   bad padding or not JSON after decrypt: "key" (lib/selfheal/classify.js KEY_RE).
const { createDecipheriv } = require('crypto');

function aesCbc(body, ctx) {
    const encoded = String(body == null ? '' : body);
    let s = encoded.replace(/-_\./g, '/').replace(/@/g, '+').replace(/\s+/g, '');
    const pad = s.length % 4;
    if (pad !== 0) s += '='.repeat(4 - pad);
    const buf = Buffer.from(s, 'base64');
    if (!/^[A-Za-z0-9+/=_.@-]+$/.test(s) || buf.length === 0 || buf.length % 16 !== 0) {
        const head = encoded.trim().slice(0, 1) === '<' ? 'html' : 'other';
        throw Object.assign(new Error(`upstream body is not ciphertext (${head}, ${encoded.length} chars)`), { notCiphertext: true });
    }
    const key = Buffer.from(String(ctx.secret(ctx.secretNames[0]) || ''), 'utf8');
    const iv = Buffer.from(String(ctx.secret(ctx.secretNames[1]) || ''), 'utf8');
    try {
        if (key.length !== 32 || iv.length !== 16) throw new Error('key is not 32 bytes or iv is not 16 bytes');
        const d = createDecipheriv('aes-256-cbc', key, iv);
        return JSON.parse(Buffer.concat([d.update(buf), d.final()]).toString('utf8'));
    } catch (e) {
        throw Object.assign(new Error(`decrypt to JSON failed: ${e.message}`), { keyError: true });
    }
}

module.exports = { aesCbc };
