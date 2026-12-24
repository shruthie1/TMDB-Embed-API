'use client';
import Icon from '../Icon';

/**
 * One selectable row, shared by every player menu.
 *
 * MODULE SCOPE, deliberately - and now its own module so the quality and audio
 * menus cannot each grow a private copy that drifts. Defined inside a parent
 * component it was a new component TYPE on every render, so React unmounted and
 * remounted every row instead of updating it, and a click needs mousedown and
 * mouseup to land on the SAME element. The menus re-render constantly while
 * open (a 3s idle timer, plus subLoading and sourcesPending arriving from the
 * network), so a remount routinely landed mid-press and the click never fired.
 * The reported symptom was that the left of a row did nothing while the right
 * worked: pressing the label was simply likelier to straddle a remount.
 *
 * `loading` marks a row whose file is still downloading. A reliable subtitle
 * can cost several sequential attempts (measured: 12s across 18 candidates on
 * Baahubali 2), and without this the row looked identical whether it was
 * working or broken.
 *
 * The whole row is one <button>, so the label, the gap and the meta all
 * activate it - there is no dead zone by construction.
 *
 * `oneLine` (server cards only, 2026-12-24): the meta line never wraps; only
 * its `.pmenu-langs` part gives way, with an ellipsis (player.css). Other
 * menus keep the wrapping line, so audio names and notes are read in full.
 * `a11y` (server cards): the meta line as text plus every language; the row's
 * accessible name becomes "<label>. <a11y>", so nothing the card hides is lost.
 */
const MenuRow = ({ label, meta, a11y, selected, loading, dim, oneLine, onClick }) => (
  <button type="button" role="menuitemradio" aria-checked={Boolean(selected)}
          aria-label={a11y ? `${label}. ${a11y}` : undefined}
          aria-current={selected ? 'true' : undefined}
          aria-busy={loading || undefined}
          className={`pmenu-item focusable ${selected ? 'on' : ''}${dim ? ' dim' : ''}`} data-focus=""
          onClick={onClick}>
    <span className="pmenu-marker" aria-hidden="true">
      {loading ? <span className="pmenu-spin" />
        : selected && <Icon name="check" size={16} className="pmenu-check" />}
    </span>
    <span className="pmenu-copy">
      <span className="pmenu-text">{label}</span>
      {loading ? <span className="pmenu-meta">Loading…</span>
        : meta && <span className={oneLine ? 'pmenu-meta pmenu-oneline' : 'pmenu-meta'}>{meta}</span>}
    </span>
  </button>
);

/**
 * A server card's meta line in parts, for the one-line layout: `before`
 * (count, quality, provider) and `after` (quality, notes) are .pmenu-fixed and
 * never shrink; the names are .pmenu-langs and give way with an ellipsis only
 * when even three names cannot fit. No visible "+N" (2026-12-24, user: "keep
 * it compact slim"). The full list is the names' hover title and, through
 * `languageLineText`, the row's accessible name (CLAUDE.md rule 1).
 */
export const LanguageLine = ({ before = '', summary, after = '' }) => (
  <>
    {before && <span className="pmenu-fixed">{summary.shownText ? `${before} · ` : before}</span>}
    {summary.shownText && <span className="pmenu-langs" title={summary.more > 0 ? summary.all.join(', ') : undefined}>{summary.shownText}</span>}
    {after && <span className="pmenu-fixed">{after}</span>}
  </>
);

/** The same line as text, plus every language when some are not drawn; '' when nothing is hidden. */
export const languageLineText = ({ before = '', summary, after = '' }) => (summary.more > 0
  ? `${[before, summary.shownText].filter(Boolean).join(' · ')}${after}. ${summary.label}` : '');

export default MenuRow;
