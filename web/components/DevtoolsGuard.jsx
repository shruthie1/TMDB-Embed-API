'use client';
import { useEffect } from 'react';
import { isTv } from '../lib/dpad';
import { BLOCKED_PAGE, guardOptions, isLocalHost } from '../lib/devtoolsGuard';

/** Off on this machine, and on a TV: no devtools there, and no CPU to spare. */
export default function DevtoolsGuard() {
  useEffect(() => {
    if (isLocalHost(window.location.hostname) || isTv()) return;
    import('disable-devtool')
      .then(m => (m.default || m)(guardOptions(() => window.location.replace(BLOCKED_PAGE))))
      .catch(() => { /* a chunk that fails to load must not break the page */ });
  }, []);
  return null;
}
