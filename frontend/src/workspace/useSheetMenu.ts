import { matchesShortcut } from '@shared/keyboard/keymap';
import { MouseEvent, useCallback, useLayoutEffect, useState } from 'react';
import { isSheetMenuTarget } from './workspaceEventPolicy';
import type { GridMenuTarget, PendingSheetMenu } from './workspaceContracts';

export function useSheetMenu(enabled: boolean) {
  const [pendingSheetMenu, setPendingSheetMenu] = useState<PendingSheetMenu | null>(null);
  const closeSheetMenu = useCallback(() => setPendingSheetMenu(null), []);
  useLayoutEffect(() => {
    if (!enabled) {
      closeSheetMenu();
      return;
    }
    if (!pendingSheetMenu) return;
    // The menu owns Escape even when focus is still in the underlying grid.
    const cancelMenu = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !matchesShortcut(event, 'cancel') || (event.target instanceof Element && event.target.closest('[data-sheet-sorting-editor]'))) return;
      event.preventDefault();
      event.stopPropagation();
      closeSheetMenu();
    };
    const dismissOutside = (event: PointerEvent) => { if (!isSheetMenuTarget(event.target)) closeSheetMenu(); };
    document.addEventListener('keydown', cancelMenu, true);
    document.addEventListener('pointerdown', dismissOutside, true);
    return () => {
      document.removeEventListener('keydown', cancelMenu, true);
      document.removeEventListener('pointerdown', dismissOutside, true);
    };
  }, [pendingSheetMenu, enabled, closeSheetMenu]);
  function openSheetMenu(sheetId: string, event: MouseEvent<HTMLElement>, target?: GridMenuTarget) {
    event.preventDefault();
    event.stopPropagation();
    if (!enabled) return;
    setPendingSheetMenu({
      sheetId,
      x: event.clientX,
      y: event.clientY,
      ...(target ? { target } : {}),
    });
  }
  return { pendingSheetMenu, closeSheetMenu, openSheetMenu };
}
