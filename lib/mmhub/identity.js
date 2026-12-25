'use strict';
// A row's group and server label come from its provider record
// (lib/providers/records.json `group`, `label`). HubCloud has been asked
// directly since 2026-12-25: its own group, not a MultiMovies server.
const records=require('../providers/records');
const servers=records.live(()=>Object.freeze(records.mapOf(r=>r.linkedPage?r.label:null)));
function metadata(provider){
  const r=records.get(provider);
  return r&&r.group?{providerGroup:r.group,serverLabel:r.label}:{};}
module.exports={get SERVERS(){return servers();},metadata};
