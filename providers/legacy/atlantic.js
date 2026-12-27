'use strict';
// Switch back for atlantic (wave 1): the record runs on engine 3; PROVIDER_ENGINE_LEGACY=atlantic
// or record engine `legacy` runs the engine 1 source it had before (atlantic.source.json).
// No `current`: the live record's engine 3 source would undo the switch.
const records = require('../../lib/providers/records');
let resolver = null;
function resolveTitle(...args) {
    resolver = resolver || require('../registry').customResolver({ ...records.get('atlantic'), source: require('./atlantic.source.json') });
    return resolver.resolveTitle(...args);
}
module.exports = { resolveTitle };
