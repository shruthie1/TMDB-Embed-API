import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { languageSummary, SUMMARY_MAX, SUMMARY_FIXED } from '../../lib/player/languageSummary';
import { menuLanguages } from '../../lib/player/menuOrder';
import { toSource } from '../../lib/backend';
import VideoMenu from '../../components/player/VideoMenu';
import TvBar from '../../components/player/TvBar';
import MenuRow from '../../components/player/MenuRow';

afterEach(cleanup);

// Same file as android LanguageSummaryTest.kt: either side drifting fails.
const fixtures = path.join(process.cwd(), 'test/fixtures');
const spec = JSON.parse(fs.readFileSync(path.join(fixtures, 'language-summary-cases.json'), 'utf8'));
const leo = JSON.parse(fs.readFileSync(path.join(fixtures, spec.leoRow.fixture), 'utf8'));
const leoRow = toSource(leo.rows[spec.leoRow.row]);

describe('Servers row language line (shared cases)', () => {
  it('caps at the shared maximum', () => expect(SUMMARY_MAX).toBe(spec.max));
  it('names Hindi and English right after the preferred language', () => expect(SUMMARY_FIXED).toEqual(spec.fixed));

  for (const c of spec.cases) {
    it(c.name, () => {
      const s = languageSummary(c.languages, { lead: c.lead, preferred: c.preferred, order: c.order });
      expect(s.text).toBe(c.text);
      expect(s.more).toBe(c.more);
      // Display only: every language is still in `all` and in the label.
      expect(s.all).toHaveLength(c.count);
      expect(s.text).not.toMatch(/\+\d/);
      if (c.more) expect(s.label).toBe(`${c.count} audio languages: ${s.all.join(', ')}`);
      else expect(s.label).toBe('');
    });
  }

  it('Leo multimovies row: full names, Telugu, Hindi, English', () => {
    const names = menuLanguages([leoRow]);
    expect(names).toHaveLength(spec.leoRow.count);
    // Full names, never a bare code such as "Cs".
    expect(names.filter((n) => /^[A-Za-z]{2,3}$/.test(n))).toEqual([]);
    const s = languageSummary(names, { lead: spec.leoRow.lead, preferred: spec.leoRow.preferred, order: spec.leoRow.order });
    expect(s.text).toBe(spec.leoRow.text);
  });
});

const choice = (source, i) => ({ id: `r${i}`, label: source.provider, quality: source.quality, source: { ...source, id: `r${i}` } });

describe('VideoMenu and TvBar render the capped line', () => {
  // 2026-12-24 (user: "we don't have to show external, keep it compact slim"):
  // no visible "+N"; the row's accessible name still lists every language.
  it('drilled row: three names, no "+N", every language in the accessible name', () => {
    const choices = [choice({ ...leoRow, providerGroup: 'MultiMovies' }, 0), choice({ ...leoRow, providerGroup: 'MultiMovies', languages: ['Telugu', 'Tamil', 'English'], audio: undefined, audioLanguages: undefined }, 1)];
    const r = render(<VideoMenu choices={choices} currentId="r0" open provider="MultiMovies" onProvider={() => {}} onToggle={() => {}} lead="Telugu" />);
    const [big, three] = r.getAllByRole('menuitemradio');
    expect(big.querySelector('.pmenu-meta').textContent).toBe('1080p · Telugu, Hindi, English');
    expect(big.textContent).not.toMatch(/\+\d/);
    expect(big.querySelector('[data-more]')).toBeNull();
    const name = big.getAttribute('aria-label');
    expect(name).toMatch(/^[^.]+\. 1080p · Telugu, Hindi, English\. 27 audio languages: Telugu, Hindi, English, /);
    expect(name.split('audio languages: ')[1].split(', ')).toHaveLength(27);
    expect(big.querySelector('.pmenu-langs').getAttribute('title').split(', ')).toHaveLength(27);
    // Three or fewer: nothing hidden, so no extra name.
    expect(three.getAttribute('aria-label')).toBeNull();
    expect(three.querySelector('.pmenu-meta').textContent).toMatch(/Telugu, English, Tamil$/);
  });

  it('provider row summarises every row of the group', () => {
    const choices = [choice({ ...leoRow, providerGroup: 'MultiMovies' }, 0)];
    const r = render(<VideoMenu choices={choices} currentId="r0" open onToggle={() => {}} />);
    const row = r.getAllByRole('menuitemradio')[0];
    expect(row.querySelector('.pmenu-meta').textContent).toBe('1 stream · Telugu, Hindi, English');
    expect(row.getAttribute('aria-label')).toMatch(/^MultiMovies\. 1 stream · Telugu, Hindi, English\. 27 audio languages: /);
  });

  it('TV Server button: names, not codes, three at most, no "+N"', () => {
    const r = render(<TvBar sources={[{ ...leoRow, id: 'r0' }]} currentSourceId="r0" levels={[]} subs={[]} fit="contain" />);
    const btn = [...r.container.querySelectorAll('.tvbar-btn')].find((b) => b.textContent.startsWith('multimovies'));
    expect(btn.textContent).toBe('multimovies · Telugu, Hindi, English · 1080p');
    expect(btn.getAttribute('aria-label')).toMatch(/^multimovies · Telugu, Hindi, English · 1080p\. 27 audio languages: /);
  });
});

// One line, always (2026-12-24, user: "only a single line, overflow hidden").
// Only the language names may give way, with an ellipsis; quality and
// any other note stay whole. Layout itself is measured in headless Chrome at
// 360 px, 1280 px and 1920 px (scratch shoot.mjs); this pins the structure the
// CSS relies on.
const parts = (meta) => [...meta.children].map((el) => [el.className, el.textContent]);
describe('Server cards: the meta line is one line', () => {
  it('drilled row: quality fixed, names shrink', () => {
    const r = render(<VideoMenu choices={[choice({ ...leoRow, providerGroup: 'MultiMovies' }, 0)]} currentId="r0" open provider="MultiMovies" onProvider={() => {}} onToggle={() => {}} lead="Telugu" />);
    const meta = r.getAllByRole('menuitemradio')[0].querySelector('.pmenu-meta');
    expect(meta.classList.contains('pmenu-oneline')).toBe(true);
    expect(parts(meta)).toEqual([['pmenu-fixed', '1080p · '], ['pmenu-langs', 'Telugu, Hindi, English']]);
  });
  it('provider row: count fixed, a note after the names stays whole', () => {
    const r = render(<VideoMenu choices={[choice({ ...leoRow, providerGroup: 'MultiMovies', incomplete: true }, 0)]} currentId="r0" open onToggle={() => {}} />);
    const meta = r.getAllByRole('menuitemradio')[0].querySelector('.pmenu-meta');
    expect(meta.classList.contains('pmenu-oneline')).toBe(true);
    expect(parts(meta)).toEqual([['pmenu-fixed', '1 stream · '], ['pmenu-langs', 'Telugu, Hindi, English'], ['pmenu-fixed', ' · More streams pending']]);
  });
  it('TV Server button: provider fixed, names shrink, quality fixed', () => {
    const r = render(<TvBar sources={[{ ...leoRow, id: 'r0' }]} currentSourceId="r0" levels={[]} subs={[]} fit="contain" />);
    const btn = [...r.container.querySelectorAll('.tvbar-btn')].find((b) => b.textContent.startsWith('multimovies'));
    expect(btn.classList.contains('tvbar-oneline')).toBe(true);
    expect(parts(btn)).toEqual([['pmenu-fixed', 'multimovies · '], ['pmenu-langs', 'Telugu, Hindi, English'], ['pmenu-fixed', ' · 1080p']]);
  });
  it('other menus (Audio, Quality, Subtitles) keep the wrapping meta line', () => {
    const r = render(<MenuRow label="Telugu" meta="AAC 5.1 · from another server, a long note that must be read in full" />);
    expect(r.container.querySelector('.pmenu-meta').classList.contains('pmenu-oneline')).toBe(false);
  });
});
