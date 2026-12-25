/**
 * Name of a video rung ("1080p"). A wide film has a short picture: 1920x820 is a
 * 1080p file, and "820p" reads as a worse one. A standard height keeps its name,
 * then a standard width decides, then the real height. APK twin: qualityName
 * in PlayerMenuLayout.kt.
 */
const RUNGS = [[3840, 2160], [2560, 1440], [1920, 1080], [1280, 720], [854, 480], [640, 360]];

export function qualityName(width, height) {
  const h = Number(height) || 0;
  const w = Number(width) || 0;
  if (h <= 0) return '';
  if (RUNGS.some(([, r]) => r === h)) return `${h}p`;
  const rung = h < w && RUNGS.find(([rw, r]) => Math.abs(rw - w) <= 6 && r > h);
  return `${rung ? rung[1] : h}p`;
}
