import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDarkLogo, DARK_LUMA, SAMPLE_W } from '../lib/player/logoTone';

/**
 * Loader ring and player title logo (2026-12-25). Web tokens in tokens.css,
 * rules in player.css; the APK mirror is PlayerUi.Loader / PlayerUi.Logo and
 * res/drawable/loader_ring_*.xml (android LoaderRingTest checks the same).
 * Fire TV froze spinners that animated anything but transform: guard it.
 */
const raw = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const read = (p) => raw(p).replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = read('../app/tokens.css');
const css = read('../app/player.css');
const globals = read('../app/globals.css');
const APK = '../../android/app/src/main/';
const playerUi = raw(`${APK}java/com/chitram/app/ui/common/PlayerUi.kt`);
const playerScreen = raw(`${APK}java/com/chitram/app/ui/common/PlayerScreen.kt`);
const tok = (name) => {
  const m = tokens.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
};
const kConst = (name) => {
  const m = playerUi.match(new RegExp(`(?:const val|val) ${name}(?::\\s*\\w+)?\\s*=\\s*([^\\n]+)`));
  return m ? m[1].trim() : null;
};
const num = (v) => parseFloat(String(v).replace(/[^\d.]/g, ''));

describe('loader ring tokens', () => {
  it('hold the agreed values', () => {
    expect(tok('--loader-ring-size')).toBe('44px');
    expect(tok('--loader-ring-tv-size')).toBe('56px');
    expect(tok('--loader-ring-buffer-size')).toBe('40px');
    expect(tok('--loader-ring-stroke')).toBe('3px');
    expect(tok('--loader-ring-track')).toBe('rgb(var(--rgb-white) / .1)');
    expect(tok('--loader-ring-head')).toBe('var(--color-accent)');
    expect(tok('--loader-ring-tail-start')).toBe('90deg');
    expect(tok('--loader-ring-turn')).toBe('900ms');
    expect(tok('--loader-ring-turn-reduced')).toBe('2400ms');
    expect(tok('--loader-ring-fade-in')).toBe('240ms');
  });
  it('the APK mirrors them (PlayerUi.Loader)', () => {
    expect(num(kConst('size'))).toBe(num(tok('--loader-ring-size')));
    expect(num(kConst('tvSize'))).toBe(num(tok('--loader-ring-tv-size')));
    expect(num(kConst('bufferSize'))).toBe(num(tok('--loader-ring-buffer-size')));
    expect(num(kConst('stroke'))).toBe(num(tok('--loader-ring-stroke')));
    expect(kConst('track')).toBe('Color(0x1AFFFFFF)');
    expect(num(kConst('TAIL_START_DEG'))).toBe(num(tok('--loader-ring-tail-start')));
    expect(num(kConst('TURN_MS'))).toBe(num(tok('--loader-ring-turn')));
    expect(num(kConst('TURN_REDUCED_MS'))).toBe(num(tok('--loader-ring-turn-reduced')));
    expect(num(kConst('FADE_IN_MS'))).toBe(num(tok('--loader-ring-fade-in')));
  });
  it('the APK drawables carry the same stroke, colours, tail and timing', () => {
    for (const s of [40, 44, 56]) {
      const xml = raw(`${APK}res/drawable/loader_ring_${s}.xml`);
      expect(xml).toContain(`android:viewportWidth="${s}"`);
      expect((xml.match(/android:strokeWidth="3"/g) || []).length).toBe(2);
      expect(xml).toContain('android:strokeColor="#1AFFFFFF"');
      expect(xml).toContain('<item android:offset="0.25" android:color="#0022D3EE" />');
      expect(xml).toContain('<item android:offset="1" android:color="#FF22D3EE" />');
    }
    expect(tok('--rgb-accent-to')).toBe('34 211 238'); // #22D3EE
    expect(raw(`${APK}res/animator/loader_ring_turn.xml`)).toMatch(/propertyName="rotation"[\s\S]*android:duration="900"[\s\S]*repeatCount="infinite"/);
    for (const f of ['stroke', 'fill']) {
      expect(raw(`${APK}res/animator/loader_ring_in_${f}.xml`)).toMatch(/Alpha"[\s\S]*android:duration="240"/);
    }
  });
});

describe('loader ring rules', () => {
  const keyframes = (name) => {
    const m = css.match(new RegExp(`@keyframes ${name}\\{((?:[^{}]*\\{[^{}]*\\})*)\\}`));
    return m ? m[1] : null;
  };
  it('animate only transform and opacity', () => {
    expect(keyframes('loader-turn')).toBe('to{transform:rotate(1turn)}');
    expect(keyframes('loader-in')).toBe('from{opacity:0}to{opacity:1}');
    const anims = [...css.matchAll(/animation(?:-name)?:\s*([a-z-]+)/g)].map((m) => m[1]).filter((n) => n.startsWith('loader'));
    expect(new Set(anims)).toEqual(new Set(['loader-in', 'loader-turn']));
  });
  it('one ring for loading, buffering and the chunk fallback, sized by tokens', () => {
    expect(css).toMatch(/:root \.player \.loader-ring\{[^}]*width:var\(--loader-ring-size\);height:var\(--loader-ring-size\)/);
    expect(css).toContain(':root .player .pspinner.loader-ring{width:var(--loader-ring-buffer-size);height:var(--loader-ring-buffer-size)}');
    expect(css).toContain('html[data-tv="true"]:root .player .ov-spinner.loader-ring{width:var(--loader-ring-tv-size);height:var(--loader-ring-tv-size)}');
    expect(css).toMatch(/conic-gradient\(transparent var\(--loader-ring-tail-start\), var\(--loader-ring-head\)\)/);
    // The old per-spinner looks are gone, so nothing overrides the ring.
    expect(globals).not.toMatch(/(^|[}\s])\.pspinner\{/);
    expect(globals).not.toMatch(/\.ov-spinner\{/);
    const src = (p) => raw(p);
    expect(src('../components/Player.jsx')).toContain('className="pspinner loader-ring"');
    expect(src('../app/title/[type]/[id]/page.jsx')).toContain('className="pspinner loader-ring"');
    expect(src('../components/player/overlays.jsx')).toContain('className="ov-spinner loader-ring"');
  });
  it('respects reduced motion: slower turn, no fade', () => {
    const rm = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce){\n  :root .player .loader-ring'));
    expect(rm).toMatch(/\.loader-ring\{animation:none\}/);
    expect(rm).toMatch(/\.loader-ring::before\{animation-duration:var\(--loader-ring-turn-reduced\)\}/);
  });
  it('APK: the ring is the render-thread drawable everywhere, no Compose spinner', () => {
    expect(playerScreen).toContain('RenderThreadSpinner(PlayerUi.Loader.size(isTv)');
    expect(playerScreen).toContain('RenderThreadSpinner(PlayerUi.Loader.bufferSize)');
    expect(playerScreen).not.toMatch(/android\.widget\.ProgressBar/);
  });
});

describe('player title logo', () => {
  it('tokens: em of the replaced text, mirrored by PlayerUi.Logo', () => {
    expect(tok('--player-logo-load-h')).toBe('4.8em');
    expect(tok('--player-logo-load-w')).toBe('18em');
    expect(tok('--player-logo-bar-h')).toBe('1.9em');
    expect(tok('--player-logo-bar-w')).toBe('12em');
    expect(tok('--player-logo-fade')).toBe('200ms');
    expect(num(kConst('LOAD_H'))).toBe(4.8);
    expect(num(kConst('LOAD_W'))).toBe(18);
    expect(num(kConst('BAR_H'))).toBe(1.9);
    // The slot sets the width, never the hidden title text (a short title shrank the logo to 65px).
    expect(css).toMatch(/\.plogo-load\{[^}]*;width:var\(--player-logo-load-w\)/)
    expect(num(kConst('BAR_W'))).toBe(12);
    expect(num(kConst('FADE_MS'))).toBe(200);
    expect(Number(tok('--player-logo-dark-luma'))).toBe(DARK_LUMA);
    expect(num(kConst('DARK_LUMA'))).toBe(DARK_LUMA);
    expect(num(kConst('SAMPLE_W'))).toBe(SAMPLE_W);
  });
  it('top bar stays slim: the logo is at most 2x the title font (the button height) and capped in width', () => {
    expect(parseFloat(tok('--player-logo-bar-h'))).toBeLessThanOrEqual(2);
    expect(css).toMatch(/\.plogo-bar\{height:var\(--player-logo-bar-h\)/);
    expect(css).toMatch(/\.plogo-bar \.plogo-img\{[^}]*width:var\(--player-logo-bar-w\)/);
    expect(css).toMatch(/\.plogo-load\{height:var\(--player-logo-load-h\)/);
    expect(css).toMatch(/\.plogo-img\{[^}]*max-width:100%/);
  });
  it('the cross-fade animates opacity only and stops for reduced motion', () => {
    const trans = [...css.matchAll(/\.plogo[^{]*\{[^}]*transition:([^;}]+)/g)].map((m) => m[1]);
    expect(trans.length).toBeGreaterThan(0);
    for (const t of trans) expect(t.trim()).toMatch(/^(opacity |none$)/);
    expect(css).toContain('@media (prefers-reduced-motion:reduce){\n  :root .player .plogo .plogo-text,:root .player .plogo-img{transition:none}');
  });
  it('a dark logo is drawn white', () => {
    expect(css).toMatch(/\.plogo\.is-dark \.plogo-img\{filter:brightness\(0\) invert\(1\)/);
    expect(playerScreen).toContain('ColorFilter.tint(Color.White)');
  });
  it('web and APK both show it on the loading screen and the top bar', () => {
    const player = raw('../components/Player.jsx');
    expect(player).toMatch(/<Loading view=\{loadView\} title=\{title\.title\} logo=\{title\.logo\}/);
    expect(player).toMatch(/title=\{title\.title\}\n\s*logo=\{title\.logo\}/);
    expect(raw('../components/PlayerControls.jsx')).toContain('<b><PlayerTitle title={title} logo={logo} variant="bar" /></b>');
    expect(playerScreen).toContain('PlayerLogo(r.logo, nameSize, bar = false');
    expect(playerScreen).toContain('PlayerLogo(r.logo, m.title, bar = true)');
    expect(raw(`${APK}java/com/chitram/app/ui/common/Vms.kt`).match(/logo = t\.logo\)/g)).toHaveLength(2);
  });
});

describe('isDarkLogo', () => {
  const px = (r, g, b, a = 255, n = 10) => Uint8ClampedArray.from({ length: n * 4 }, (_, i) => [r, g, b, a][i % 4]);
  it('black and navy are dark, white and red are not, transparent is not', () => {
    expect(isDarkLogo(px(0, 0, 0))).toBe(true);
    expect(isDarkLogo(px(20, 30, 80))).toBe(true);
    expect(isDarkLogo(px(255, 255, 255))).toBe(false);
    expect(isDarkLogo(px(255, 0, 0))).toBe(false);
    expect(isDarkLogo(px(0, 0, 0, 0))).toBe(false);
    expect(isDarkLogo(new Uint8ClampedArray(0))).toBe(false);
  });
  it('ignores pixels under half alpha', () => {
    const a = new Uint8ClampedArray([0, 0, 0, 100, 255, 255, 255, 255]);
    expect(isDarkLogo(a)).toBe(false);
  });
});
