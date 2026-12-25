'use strict';
// Describe implemented repair contracts, never upstream availability. No probes.
// Source: each record's heal.auto and linkedPage (lib/providers/records.json).
const records = require('../providers/records');
function capabilities(name) {
 const r=records.get(name);
 const auto=r?r.heal.auto:[];
 return {autoHeal:['host','key','path'].filter(k=>auto.includes(k)),catalogLinked:Boolean(r&&r.linkedPage)};
}
function capture(deps = {}) {
 const effective = (deps.config || require('./config')).snapshot();
 const list = (deps.registry || require('../../providers/registry')).listProviders();
 return { effective_config:effective, providers:list.map(p=>({name:p.name,enabled:p.enabled===true,...capabilities(p.name)})) };
}
module.exports={capture,capabilities};
