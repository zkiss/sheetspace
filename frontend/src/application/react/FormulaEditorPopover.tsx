import { useLayoutEffect, useRef, useState, type ReactNode, type MutableRefObject } from 'react';
import { BodyPortal } from '@shared/ui/BodyPortal';

export function FormulaEditorPopover({ anchor, children, className, scrollRef }: {
  anchor: () => { left: number; top: number; bottom: number } | undefined;
  children: ReactNode;
  className: string;
  scrollRef?: MutableRefObject<HTMLDivElement | null>;
}) {
  const element = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 0, ready: false });
  useLayoutEffect(() => {
    const place = () => {
      const target = anchor();
      if (!target || !element.current) return;
      const { width } = element.current.getBoundingClientRect();
      const height = Math.min(element.current.scrollHeight, window.innerHeight * 0.6, 480);
      const left = Math.max(8, Math.min(target.left, window.innerWidth - width - 8));
      const below = Math.max(0, window.innerHeight - target.bottom - 12);
      const above = Math.max(0, target.top - 12);
      const useBelow = height <= below || below >= above;
      const maxHeight = Math.min(useBelow ? below : above, window.innerHeight * 0.6, 480);
      const top = useBelow ? target.bottom + 4 : Math.max(8, target.top - Math.min(height, maxHeight) - 4);
      setPosition((current) => current.ready && current.left === left && current.top === top && current.maxHeight === maxHeight
        ? current : { left, top, maxHeight, ready: true });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (element.current) observer?.observe(element.current);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [anchor]);
  return <BodyPortal><div className={`formula-editor-popover ${className}`} data-workspace-navigation
    ref={(node) => { element.current = node; if (scrollRef) scrollRef.current = node; }} style={{ left: position.left, top: position.top, maxHeight: position.ready ? position.maxHeight : undefined, visibility: position.ready ? 'visible' : 'hidden' }}>
    {children}
  </div></BodyPortal>;
}
