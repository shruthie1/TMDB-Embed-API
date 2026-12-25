'use client';
import { useState } from 'react';
import { logoUrl } from '../../lib/api';
import { imgIsDark } from '../../lib/player/logoTone';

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
 */
export default function PlayerTitle({ title, logo, variant = 'bar' }) {
  const [path] = useState(() => logo || null);
  const [state, setState] = useState('wait'); // wait | shown | failed
  const [dark, setDark] = useState(false);
  const [cors, setCors] = useState(true);
  const src = path && state !== 'failed' ? logoUrl(path) : null;
  if (!src) return <span className="plogo-text">{title}</span>;
  return (
    <span className={`plogo plogo-${variant}${state === 'shown' ? ' is-shown' : ''}${dark ? ' is-dark' : ''}`}>
      <span className="plogo-text">{title}</span>
      <img key={cors ? 'cors' : 'plain'} className="plogo-img" src={src} alt="" aria-hidden="true"
           crossOrigin={cors ? 'anonymous' : undefined}
           decoding="async" draggable={false}
           onLoad={(e) => { if (cors) setDark(imgIsDark(e.currentTarget)); setState('shown'); }}
           onError={() => (cors ? setCors(false) : setState('failed'))} />
    </span>
  );
}
