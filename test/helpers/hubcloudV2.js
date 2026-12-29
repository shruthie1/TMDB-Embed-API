'use strict';

// HDPlay4u "v2" payload: the general decoder is lib/media/sealCipher.js (moved
// 2026-12-27, fault 5). This name keeps the HubCloud error texts: a call with no
// label reads "HubCloud ..." as before. Secrets: hubcloud.sealSecrets, first is
// current (contract shared with the APK and the self-heal job).
const cipher = require('../../lib/media/sealCipher');

const LABEL = 'HubCloud';
const REJECTED = `${LABEL} seal secret rejected`;
// The old default applied only when label was undefined.
const labelled = (opts = {}) => ({ ...opts, label: opts.label === undefined ? LABEL : opts.label });

module.exports = {
    ...cipher,
    LABEL,
    REJECTED,
    decode: (k, secrets, opts) => cipher.decode(k, secrets, labelled(opts)),
    decodeYielding: (k, secrets, opts) => cipher.decodeYielding(k, secrets, labelled(opts)),
};
