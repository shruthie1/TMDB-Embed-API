import { useEffect } from 'react';

/**
 * TV: no playback behind another screen. Home hides the page; the film pauses and
 * stays paused on return. A film with no picture yet may not start while hidden and
 * goes on when the page is back. APK twin: BackHold.kt. Desktop and phone tabs keep
 * the browser's own behaviour.
 */
export function bindBackHold(video, doc) {
  let resume = false;
  const framed = () => video.readyState >= 2;
  const onVisibility = () => {
    if (doc.hidden) {
      resume = !video.paused && !framed();
      video.pause();
    } else if (resume) {
      resume = false;
      video.play()?.catch?.(() => {});
    }
  };
  const onPlay = () => {
    if (!doc.hidden) return;
    if (!framed()) resume = true;
    video.pause();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  video.addEventListener('play', onPlay);
  return () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    video.removeEventListener('play', onPlay);
  };
}

export default function useBackHold({ videoRef, enabled, streamKey }) {
  useEffect(() => {
    const v = videoRef.current;
    return enabled && v ? bindBackHold(v, document) : undefined;
  }, [videoRef, enabled, streamKey]);
}
