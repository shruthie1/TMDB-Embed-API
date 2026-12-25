'use strict';
const SERVERS=Object.freeze({multimovies:'VidBolt',vidrift:'Vidrift',insertunit:'Insertunit',vidout:'VIDOUT',gdmirror:'GD mirror',cineverse:'Cineverse',nexus:'Nexus'});
function metadata(provider){
  // HubCloud is asked directly since 2026-12-25: its own group, not a MultiMovies server.
  if(String(provider||'').toLowerCase()==='hubcloud')return {providerGroup:'HubCloud',serverLabel:'HubCloud'};
  const name=SERVERS[String(provider||'').toLowerCase()];return name?{providerGroup:'MultiMovies',serverLabel:name}:{};}
module.exports={SERVERS,metadata};
