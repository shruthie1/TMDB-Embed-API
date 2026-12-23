'use strict';
// Describe implemented repair contracts, never upstream availability. No probes.
const HOST = new Set(['castletv','mapple','multimovies','nexus','onetouchtv','showsst','vaplayer','vidrift','vidrock']);
const KEY = new Set(['onetouchtv','vidrock']);
const PATH = new Set(['multimovies','vidrift']);
function capabilities(name) {
 const n=String(name).toLowerCase();
 return {autoHeal:[...(HOST.has(n)?['host']:[]),...(KEY.has(n)?['key']:[]),...(PATH.has(n)?['path']:[])],
  catalogLinked:['multimovies','vidrift','insertunit','vidout','cineverse','gdmirror','nexus','hubcloud'].includes(n)};
}
function capture(deps = {}) {
 const effective = (deps.config || require('./config')).snapshot();
 const list = (deps.registry || require('../../providers/registry')).listProviders();
 return { effective_config:effective, providers:list.map(p=>({name:p.name,enabled:p.enabled===true,...capabilities(p.name)})) };
}
module.exports={capture,capabilities};
