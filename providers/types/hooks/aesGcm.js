'use strict';
// Engine 3 decode value hook "decrypt.aesGcm" (wave 2 W2, moves/wave2/keys.md).
// One base64url value: 12 byte IV, body, 16 byte tag. AES-256-GCM with the tag
// checked, so a wrong key throws "unable to authenticate data" (the self-heal
// classifier calls that `key`). Key: ctx.secret(ctx.secretNames[0]), 64 hex.
const { createDecipheriv } = require('crypto');

const IV = 12;
const TAG = 16;

function aesGcm(value, ctx) {
    const buf = Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (buf.length <= IV + TAG) throw new Error('ciphertext too short');
    const hex = String(ctx.secret(ctx.secretNames[0]) || '');
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('key is not 64 hex');
    const d = createDecipheriv('aes-256-gcm', Buffer.from(hex, 'hex'), buf.subarray(0, IV));
    d.setAuthTag(buf.subarray(buf.length - TAG));
    return Buffer.concat([d.update(buf.subarray(IV, buf.length - TAG)), d.final()]).toString('utf8');
}

module.exports = { aesGcm };
