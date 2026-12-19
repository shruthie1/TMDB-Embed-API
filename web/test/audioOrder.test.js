import { describe, expect, it } from 'vitest';
import { initialAudioTrack, audioLanguageOrder } from '../lib/player/useHls';

// Seen 2026-12-20 on vidout (hi DEFAULT, ta) with langs te,ta,hi: the player
// matched only Telugu, then fell back to the manifest DEFAULT and played Hindi.
// The viewer's whole language order is walked before the DEFAULT flag.
describe('initialAudioTrack walks the language order', () => {
  const vidout = [
    { lang: 'hi', name: 'Hindi', default: true },
    { lang: 'ta', name: 'Tamil', default: false },
  ];

  it('no Telugu: the next preferred language (Tamil) beats the Hindi DEFAULT', () => {
    expect(initialAudioTrack(vidout, ['Telugu', 'Tamil', 'Hindi'])).toBe(1);
  });

  it('order decides, not manifest order', () => {
    expect(initialAudioTrack(vidout, ['Telugu', 'Hindi', 'Tamil'])).toBe(0);
    expect(initialAudioTrack([{ lang: 'tam' }, { lang: 'hin' }, { lang: 'tel' }], ['Telugu', 'Tamil'])).toBe(2);
  });

  it('nothing in the order matches: the manifest DEFAULT', () => {
    expect(initialAudioTrack([{ lang: 'eng' }, { lang: 'hin', default: true }], ['Telugu', 'Tamil'])).toBe(1);
  });

  it('channel choice still applies within the matched language', () => {
    const t = [
      { lang: 'hi', channels: '6', default: true },
      { lang: 'ta', channels: '2' },
      { lang: 'ta', channels: '6' },
    ];
    expect(initialAudioTrack(t, ['Telugu', 'Tamil'], 6)).toBe(2);
    expect(initialAudioTrack(t, ['Telugu', 'Tamil'], 2)).toBe(1);
  });

  it('a single string still means just that language', () => {
    expect(initialAudioTrack(vidout, 'Telugu')).toBe(0);
  });
});

describe('audioLanguageOrder', () => {
  it('no languages chosen: Telugu first, then the rest', () => {
    expect(audioLanguageOrder(null, [])).toEqual(['Telugu', 'Tamil', 'Hindi', 'Malayalam', 'Kannada']);
  });

  it('chosen languages, in the viewer order, Telugu not forced in', () => {
    expect(audioLanguageOrder(null, ['ta', 'hi'])).toEqual(['Tamil', 'Hindi']);
    expect(audioLanguageOrder(null, ['te', 'ta', 'hi'])).toEqual(['Telugu', 'Tamil', 'Hindi']);
  });

  it('a language the viewer picked in the player leads, then the order, no repeats', () => {
    expect(audioLanguageOrder('Hindi', ['te', 'ta', 'hi'])).toEqual(['Hindi', 'Telugu', 'Tamil']);
  });
});
