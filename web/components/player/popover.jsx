'use client';

/**
 * The dim layer behind an open player sheet. A tap on it closes the sheet.
 *
 * Sheets are docked by CSS (app/player.css): bottom-right above the bar on
 * desktop and TV, a bottom sheet on a phone. The old popover placed above its
 * button (APK 1.2.15 port) went with player v1 on 2026-12-20.
 */
export function SheetScrim({ onClose }) {
  return (
    <div className="pmenu-scrim" aria-hidden="true"
         onPointerDown={(e) => e.stopPropagation()}
         onClick={(e) => { e.stopPropagation(); onClose?.(); }} />
  );
}
