/**
 * Is a title logo too dark to read on the player's dark ground?
 *
 * TMDB logos are transparent PNGs; some are black or navy wordmarks made for a
 * light page. Average the luma (Rec. 709, sRGB 0..1) of the opaque pixels; under
 * DARK_LUMA the player draws the logo white. Mirrors --player-logo-dark-luma
 * (tokens.css) and PlayerUi.Logo.DARK_LUMA on the APK (guarded by tests).
 */
export const DARK_LUMA = 0.18;

/** Width the logo is scaled to before sampling: cheap, and enough for an average. */
export const SAMPLE_W = 48;

/** `rgba`: RGBA bytes, 4 per pixel (ImageData.data). */
export function isDarkLogo(rgba) {
  if (!rgba || rgba.length < 4) return false;
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    sum += (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    n += 1;
  }
  if (!n) return false;
  return sum / n < DARK_LUMA;
}

/**
 * Sample a loaded <img> (crossOrigin anonymous; TMDB sends ACAO *). Any failure
 * (no canvas, a tainted canvas) reads as "not dark": the logo shows as it is.
 */
export function imgIsDark(img) {
  try {
    const w = SAMPLE_W;
    const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
    if (!Number.isFinite(h)) return false;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, w, h);
    return isDarkLogo(ctx.getImageData(0, 0, w, h).data);
  } catch {
    return false;
  }
}
