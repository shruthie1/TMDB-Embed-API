import { describe, it, expect } from 'vitest';
import { noLanguageLeftNotice } from '../lib/player/loadingModel';
import { failoverStep } from '../lib/player/fullWait';

// "No Telugu server left" must not show
// while an untagged row, which may be Telugu, is what plays or is still left.
describe('No Telugu server left: untagged rows', () => {
  const T = { id: 'atlantic-0', provider: 'atlantic', masterUrl: 'https://x/t', languages: ['Telugu'] };
  const H = { id: 'gdmirror-1', provider: 'gdmirror', masterUrl: 'https://x/h', languages: ['Hindi'] };
  const U = { id: 'multimovies-2', provider: 'multimovies', masterUrl: 'https://x/u', languages: [] };

  it('failover from a dead Telugu row lands on the untagged row and still says no Telugu is left', () => {
    const step = failoverStep({ sources: [T, H, U], dead: new Set(['atlantic-0']), ctx: { lang: 'Telugu' }, lang: 'Telugu' });
    expect(step.alt.id).toBe('multimovies-2');
    expect(noLanguageLeftNotice('Telugu', step.alt)).toBeNull();
  });
});
