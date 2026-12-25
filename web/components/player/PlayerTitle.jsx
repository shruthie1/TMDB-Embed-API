'use client';
import { useEffect, useState } from 'react';
import { logoUrl } from '../../lib/api';
import { imgIsDark } from '../../lib/player/logoTone';
import { HOLD_MS } from '../../lib/logoBook';

/**
 * The film's name in the player: the TMDB title logo when the title has one,
 * else the text. Used by the loading screen and the top bar (APK twin:
 * PlayerLogo in ui/common/PlayerScreen.kt).
 *
 * - The logo path is read once, at mount. A logo that arrives later (the full
 *   record landing after Play) is ignored here, so the slot never changes
 *   height under the user. No logo, a failed load or a slow one: the text.
 * - With a logo path the slot has a fixed height (--player-logo-*-h) and the
 *   text sits in it until the PNG has decoded, then cross-fades to the logo.
 *   Nothing blocks: the image is the same w500 url the title page showed.
 * - The text stays in the DOM (screen readers read it); the image is
 *   decorative. A dark logo is drawn white (lib/player/logoTone.js).
 * - Reading the pixels needs a CORS load. TMDB sends no `Vary: Origin`, so a
 *   copy the browser cached from a plain <img> fails that load. It is retried
 *   once as a plain image: the logo shows, only the dark test is skipped.
 * - A logo decoded before in this tab shows at once, with its dark test reused
 *   (APK: logoDark in PlayerScreen.kt): the top bar remounts with the controls,
 *   and it drew the text and faded to the logo on every reveal.
 * - A logo not seen yet holds its slot quietly for HOLD_MS (lib/logoBook.js)
 *   before the text shows, so a fast decode does not flash the text first.
 */
const seen = new Map(); // logo path -> drawn white

export default function PlayerTitle({ title, logo, variant = 'bar' }) {
  const [path] = useState(() => logo || null);
  const [state, setState] = useState(() => (path && seen.has(path) ? 'shown' : 'wait')); // wait | shown | failed
  const [dark, setDark] = useState(() => seen.get(path) === true);
  const [cors, setCors] = useState(true);
  const [hold, setHold] = useState(() => !!path && !seen.has(path));
  useEffect(() => {
    if (!hold) return undefined;
    const timer = setTimeout(() => setHold(false), HOLD_MS);
    return () => clearTimeout(timer);
  }, [hold]);
  const src = path && state !== 'failed' ? logoUrl(path) : null;
  if (!src) return <span className="plogo-text">{title}</span>;
  return (
    <span className={`plogo plogo-${variant}${state === 'shown' ? ' is-shown' : ''}${hold && state === 'wait' ? ' is-holding' : ''}${dark ? ' is-dark' : ''}`}>
      <span className="plogo-text">{title}</span>
      <img key={cors ? 'cors' : 'plain'} className="plogo-img" src={src} alt="" aria-hidden="true"
           crossOrigin={cors ? 'anonymous' : undefined}
           decoding="async" draggable={false}
           onLoad={(e) => {
             const d = cors ? imgIsDark(e.currentTarget) : seen.get(path) === true;
             if (cors || !seen.has(path)) seen.set(path, d);
             setDark(d);
             setState('shown');
           }}
           onError={() => (cors ? setCors(false) : setState('failed'))} />
    </span>
  );
}

/** Tests only. */
export function forgetPlayerLogos() { seen.clear(); }
