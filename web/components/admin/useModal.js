'use client';
import { useEffect, useRef } from 'react';
import useFocusTrap from '../useFocusTrap';

/**
 * Shared by Drawer and ConfirmDialog while open: focus moves in (to
 * `initial`, else the first control), Tab stays inside, the page behind does
 * not scroll, and focus returns to the element that opened it on close.
 */
export default function useModal(ref, initialRef) {
  useFocusTrap(ref);
  const opener = useRef(null);
  useEffect(() => {
    opener.current = document.activeElement;
    const el = initialRef?.current || ref.current?.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    el?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      const o = opener.current;
      if (o && typeof o.focus === 'function' && document.contains(o)) o.focus();
    };
  }, [ref, initialRef]);
}
