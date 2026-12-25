// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { languageKey, languageName } from '../lib/subtitles';
import { hostOf } from '../lib/player/directRoute';
import { pidOf } from '../lib/player/tsAudio';
import { isTyping } from '../lib/tvKeys';

// Clean-up 2026-12-26: each helper below had copies in several files. The
// copies are gone; these are the removed bodies, kept here to prove the one
// shared helper answers the same for every input the callers can pass.
const oldLangKey = (l) => String(languageName(l) || '').trim().toLowerCase(); // deadSources, lengthFacts, startRace
const oldHostOf = (u) => { try { return new URL(u).hostname; } catch { return '?'; } }; // playlistCache, segmentCache
const oldPidOf = (u8, i) => ((u8[i + 1] & 0x1f) << 8) | u8[i + 2]; // tsFrameTimes
const oldIsTyping = (el) => el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable); // Shortcuts

const LANGS = [undefined, null, '', ' ', 0, 1, false, true, 'te', 'tel', 'TEL', 'Telugu', ' Telugu ', 'telugu',
  'te-IN', 'pt-br', 'PT-BR', 'pob', 'hi', 'Hindi', 'en', 'eng', 'English', 'xx', 'xx-YY', 'und', 'Tamil/Telugu',
  ' te ', 'ta', 'kn', 'ml', 'zh-Hant', 'Original', {}, []];

describe('one languageKey for the player modules', () => {
  it.each(LANGS.map((l) => [JSON.stringify(l) ?? String(l), l]))('same key for %s', (_n, l) => {
    expect(languageKey(l)).toBe(oldLangKey(l));
  });
});

describe('one hostOf', () => {
  const URLS = [undefined, null, '', 'not a url', '/m3u8-proxy?url=x', 'https://a.b.c/x.m3u8', 'http://127.0.0.1:8790/a',
    'https://user:pw@Host.Example.COM:8443/p?q=1#h', 'https://[::1]/x', 'data:text/plain,hi', 'blob:https://a.b/1', 42];
  it.each(URLS.map((u) => [String(u), u]))('same host for %s', (_n, u) => {
    expect(hostOf(u)).toBe(oldHostOf(u));
  });
});

describe('one pidOf', () => {
  it('same PID for every 2-byte header value', () => {
    const u8 = new Uint8Array(4);
    for (let b1 = 0; b1 < 256; b1++) {
      for (let b2 = 0; b2 < 256; b2++) {
        u8[1] = b1; u8[2] = b2;
        if (pidOf(u8, 0) !== oldPidOf(u8, 0)) throw new Error(`differs at ${b1},${b2}`);
      }
    }
  });
});

describe('one isTyping', () => {
  // Shortcuts.jsx only ever tested the answer in an `if`, so truthiness is
  // the behaviour that has to match.
  const els = [undefined, null, document.createElement('input'), document.createElement('textarea'),
    document.createElement('select'), document.createElement('button'), document.createElement('div'),
    { tagName: 'DIV', isContentEditable: true }, { tagName: 'DIV', isContentEditable: false }, { tagName: 'DIV' },
    { tagName: 'input' }, {}];
  it.each(els.map((e, i) => [i, e]))('same answer for element %i', (_i, el) => {
    expect(isTyping(el)).toBe(Boolean(oldIsTyping(el)));
  });
});
