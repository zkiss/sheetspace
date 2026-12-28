import { useLayoutEffect, useRef } from 'react';

/** Listen once, while delivering each preference change to the current motion owner. */
export function useReducedMotionChange(onReducedMotion: () => void) {
  const latest = useRef(onReducedMotion);
  useLayoutEffect(() => { latest.current = onReducedMotion; });
  useLayoutEffect(() => {
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onChange = () => { if (preference?.matches) latest.current(); };
    preference?.addEventListener?.('change', onChange);
    return () => preference?.removeEventListener?.('change', onChange);
  }, []);
}
