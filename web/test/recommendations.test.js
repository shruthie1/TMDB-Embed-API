import { it, expect } from 'vitest';
import { rankRecommendations } from '../lib/recommendations';
it('honors ordered languages, excludes finished/seed/duplicates and preserves other languages', () => {
 const t = (id, originalLang) => ({ mediaType: 'movie', tmdbId: id, originalLang });
 expect(rankRecommendations([t(1,'hi'), t(2,'te'), t(3,'en'), t(4,'ta'), t(2,'te'), t(5,'te')], {
   langs: ['te','ta','hi'], seed: t(5,'te'), finished: new Set(['movie:1'])
 }).map(t => t.tmdbId)).toEqual([2,4,3]);
});
