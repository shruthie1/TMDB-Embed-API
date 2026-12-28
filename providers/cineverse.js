'use strict';
// Cineverse: MultiMovies' "Cineverse" server, an embed page that lists other
// services. The code is the generic linked type (providers/types/linked.js);
// its direct link (keyed on the TMDB id, checked live 2026-12-25) and its
// "listed" rule are in its record (lib/providers/records.json). The
// MultiMovies page is read only after the direct link failed.
const {resolveLinked}=require('../lib/mmhub/linkedResolver');
const page=require('../lib/mmhub/page');
const linked=require('./types/linked');
const {fetchPublic}=require('../lib/mmhub/publishedSources');
// Wave 3: the live record runs on the json-source engine (lib/providers/records.json);
// this file keeps the linked record it was built from (providers/legacy/cineverse.linked.json).
const frozen=(r)=>(r&&r.type==='linked'?r:{...(r||{id:'cineverse'}),...require('./legacy/cineverse.linked.json')});
const RECORD=frozen(require('../lib/providers/records').get('cineverse'));
const _deps={read:page.read,resolveLinked,imdbOf:(type,id)=>require('../utils/tmdb').resolveImdbId(type,id),fetchPage:fetchPublic};
// current: the live record on each call, so an admin label edit reaches the rows.
const resolver=linked.create(RECORD,{deps:_deps,current:()=>frozen(require('../lib/providers/records').get('cineverse'))});
function getCineverseStreams(tmdbId,mediaType='movie',season=null,episode=null){return resolver.resolveTitle(tmdbId,mediaType,season,episode);}
// Late-bound, so a replaced getCineverseStreams (tests, fixture capture) is the one called.
const bridge=require('../lib/providers/contract').fromLegacy((...a)=>module.exports.getCineverseStreams(...a));
async function resolve(ctx){return linked.withFailedProvider(await bridge(ctx),'cineverse');}
module.exports={getCineverseStreams,resolve,_deps,CANARY_TITLE:{tmdbId:'579974',mediaType:'movie'}};
