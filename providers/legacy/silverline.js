'use strict';
// Switch back for silverline (wave 1): the record runs on engine 3; PROVIDER_ENGINE_LEGACY=silverline
// or record engine `legacy` runs the engine 1 source it had before (silverline.source.json).
// No `current`: the live record's engine 3 source would undo the switch.
const records = require('../../lib/providers/records');
let resolver = null;
function resolveTitle(...args) {
    resolver = resolver || require('../registry').customResolver({ ...records.get('silverline'), source: require('./silverline.source.json') });
    return resolver.resolveTitle(...args);
}
module.exports = { resolveTitle };
