'use strict';
// GD mirror: MultiMovies' "GD mirror" server, an embed page (and directory)
// that lists other services. The code is the generic linked type
// (providers/types/linked.js); its direct link is in its record
// (lib/providers/records.json). The link needs a key that only the
// MultiMovies page shows: it is learned there once, kept in memory, and
// learned again only after the direct link is refused.
const {resolveLinked}=require('../lib/mmhub/linkedResolver');
const page=require('../lib/mmhub/page');
const linked=require('./types/linked');
const {fetchPublic}=require('../lib/mmhub/publishedSources');
const RECORD=require('../lib/providers/records').get('gdmirror');
const _deps={read:page.read,resolveLinked,imdbOf:(type,id)=>require('../utils/tmdb').resolveImdbId(type,id),fetchPage:fetchPublic};
// current: the live record on each call, so an admin label edit reaches the rows.
const resolver=linked.create(RECORD,{deps:_deps,current:()=>require('../lib/providers/records').get('gdmirror')});
function getGdMirrorStreams(tmdbId,mediaType='movie',season=null,episode=null){return resolver.resolveTitle(tmdbId,mediaType,season,episode);}
// Late-bound, so a replaced getGdMirrorStreams (tests, fixture capture) is the one called.
const bridge=require('../lib/providers/contract').fromLegacy((...a)=>module.exports.getGdMirrorStreams(...a));
async function resolve(ctx){return linked.withFailedProvider(await bridge(ctx),'gdmirror');}
module.exports={getGdMirrorStreams,resolve,_deps,_reset:linked._reset,CANARY_TITLE:{tmdbId:'579974',mediaType:'movie'}};
