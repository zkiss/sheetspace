import { useEffect, useLayoutEffect, useRef } from 'react';
import { FLOATING_OVERLAY_Z_INDEX } from '@shared/styles/styleTokens';
import '@workspace/SheetContextMenu.css';

export function WorkspaceContextMenu({ position, disabled, onClose, onShowAllSheets }: {
  position: { x: number; y: number }; disabled: boolean; onClose: () => void; onShowAllSheets: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(0, Math.min(position.x, window.innerWidth - bounds.width))}px`;
    element.style.top = `${Math.max(0, Math.min(position.y, window.innerHeight - bounds.height))}px`;
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [position]);
  useEffect(() => {
    const pointer = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
    document.addEventListener('pointerdown', pointer);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', pointer); document.removeEventListener('keydown', key); };
  }, [onClose]);
  return <div ref={ref} aria-label="Workspace menu" className="sheet-context-menu" data-workspace-native-content role="menu" style={{ left: position.x, top: position.y, zIndex: FLOATING_OVERLAY_Z_INDEX }}>
    <button disabled={disabled} onClick={() => { onClose(); onShowAllSheets(); }} role="menuitem" type="button">Show all sheets</button>
  </div>;
}
