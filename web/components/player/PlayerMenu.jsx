'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Icon from '../Icon';
import { SheetScrim, useAnchoredSheet } from './popover';

/** Shared surface only: each caller keeps its existing trigger and actions. */
export default function PlayerMenu({ title, icon, onClose, onBack, focusLabel, prioritizeFirst = false, onTouch, children }) {
  const menuRef = useRef(null);
  // Player v2: opened from inside Settings, this list is a sub-level of it:
  // a back arrow replaces the close button, and Left goes back up.
  const [inSheet, setInSheet] = useState(false);
  useLayoutEffect(() => { setInSheet(Boolean(menuRef.current?.closest('.sheet-sub'))); }, []);
  useEffect(() => {
    const root = menuRef.current;
    const named = [...(root?.querySelectorAll('[role="menuitemradio"]') || [])].find(row => row.querySelector('.pmenu-text')?.textContent === focusLabel);
    const first = root?.querySelector('[role="menuitemradio"]');
    // v2: every panel opens on its active (checked) row.
    const firstFirst = prioritizeFirst && !root?.closest('[data-player-ui="v2"]');
    const target = named || (firstFirst ? first : root?.querySelector('[role="menuitemradio"][aria-checked="true"]') || first);
    target?.focus({ preventScroll: true });
    // APK: open with the selected row in view, once per level. preventScroll
    // above keeps the page still; only the list body moves.
    const body = root?.querySelector('.pmenu-picker-body');
    if (body && target && target !== body.querySelector('[role="menuitemradio"]')) {
      const off = target.getBoundingClientRect().top - body.getBoundingClientRect().top;
      if (off < 0 || off + target.offsetHeight > body.clientHeight) body.scrollTop += off;
    }
  }, [title, focusLabel, prioritizeFirst]);
  // Above the opener in landscape (APK 1.2.15); re-placed per level.
  useAnchoredSheet(menuRef, [title]);
  const close = (event) => {
    event.stopPropagation();
    // The opener remains mounted, including the settings sheet's drill-in row.
    const trigger = event.currentTarget.closest('.pmenu-wrap')
      ?.querySelector(':scope > button');
    onClose?.();
    trigger?.focus({ preventScroll: true });
  };
  return (
    <>
    <SheetScrim onClose={onClose} />
    <div ref={menuRef} className="pmenu pmenu-pick pmenu-unified" role="menu" aria-label={title}
         data-focus-group=""
         onClick={(event) => { event.stopPropagation(); onTouch?.(); }}
         onPointerDown={onTouch} onScroll={onTouch} onWheel={onTouch}
         onKeyDown={(event) => {
           if (event.key === 'Escape' || ((event.key === 'ArrowLeft' || event.key === 'Backspace') && (inSheet || onBack))) { event.preventDefault(); if (onBack) { event.stopPropagation(); onBack(); } else close(event); }
           else onTouch?.();
         }}>
      <div className="pmenu-sheet-head pmenu-picker-head">
        {onBack && <button type="button" className="icon-btn focusable" data-focus="" aria-label="Back to servers" onClick={onBack}><Icon name="back" size={18} /></button>}
        {inSheet && !onBack && <button type="button" className="icon-btn focusable" data-focus="" aria-label="Back to settings" onClick={close}><Icon name="back" size={18} /></button>}
        <span className="pmenu-heading"><Icon name={icon} size={18} />{title}</span>
        {!inSheet && (
        <button type="button" className="icon-btn focusable" data-focus=""
                aria-label={`Close ${title.toLowerCase()}`} onClick={close}>
          <Icon name="close" size={18} />
        </button>
        )}
      </div>
      <div className="pmenu-picker-body">{children}</div>
    </div>
    </>
  );
}
