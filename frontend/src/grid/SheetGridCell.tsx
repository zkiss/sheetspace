import { memo, useCallback, useMemo, useRef, type KeyboardEvent, type CSSProperties } from 'react';
import type { SelectionGesture, CellEditSession, CellNavigationDirection, CellNavigationRequest, CellTarget } from './cellInteractionContracts';
import { gridCellKeyboardAction } from './sheetGridModel';
import { SheetGridCellEditor, type SheetGridCellEditorInteraction } from './SheetGridCellEditor';
import '@grid/SheetGridCell.css';

export type SheetGridCellInteraction = {
  clear: (target: CellTarget) => void;
  navigate: (target: CellTarget, direction: CellNavigationDirection, extend?: boolean) => void;
  navigateKeyboard?: (target: CellTarget, request: CellNavigationRequest) => boolean;
  select: (target: CellTarget, gesture?: SelectionGesture) => void;
  extend?: (target: CellTarget, gesture?: SelectionGesture) => void;
  focusSelection?: (target: CellTarget, gesture?: SelectionGesture) => void;
  focusCurrentSelection?: () => number | null;
  settleSelectionGesture?: (owner: symbol) => void;
  startEditing: (target: CellTarget, initialValue?: string) => void;
};

export function useGridCellInteraction(cellInteraction: SheetGridCellInteraction, onNativeFocusTarget?: (target: CellTarget) => void) {
  // Memoized rows still need the current workspace commands when they receive an event.
  const latest = useRef({ cellInteraction, onNativeFocusTarget });
  latest.current = { cellInteraction, onNativeFocusTarget };
  const hasKeyboard = Boolean(cellInteraction.navigateKeyboard);
  const hasExtend = Boolean(cellInteraction.extend);
  const hasSettle = Boolean(cellInteraction.settleSelectionGesture);
  return useMemo(() => ({
    cellInteraction: {
      clear: (...args) => latest.current.cellInteraction.clear(...args),
      navigate: (...args) => latest.current.cellInteraction.navigate(...args),
      navigateKeyboard: hasKeyboard ? (...args) => latest.current.cellInteraction.navigateKeyboard!(...args) : undefined,
      select: (...args) => latest.current.cellInteraction.select(...args),
      extend: hasExtend ? (...args) => latest.current.cellInteraction.extend!(...args) : undefined,
      settleSelectionGesture: hasSettle ? (owner) => latest.current.cellInteraction.settleSelectionGesture!(owner) : undefined,
      startEditing: (...args) => latest.current.cellInteraction.startEditing(...args),
    } satisfies SheetGridCellInteraction,
    onNativeFocusTarget: (target: CellTarget) => latest.current.onNativeFocusTarget?.(target),
  }), [hasKeyboard, hasExtend, hasSettle]);
}

export const SheetGridCell = memo(Cell, (before, after) => {
  for (const key of Object.keys(after) as (keyof typeof after)[]) {
    if (key === 'style') {
      const a = before.style ?? {};
      const b = after.style ?? {};
      const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof CSSProperties)[]);
      if ([...keys].some((name) => a[name] !== b[name])) return false;
    } else if (key === 'editorInteraction' && !before.isEditing && !after.isEditing) {
      continue;
    } else if (before[key] !== after[key]) return false;
  }
  return Object.keys(before).length === Object.keys(after).length;
});

function Cell({
  cellKey,
  target,
  columnIndex,
  motionColumnId,
  displayText,
  hasRawContent,
  editingCell,
  isActive,
  selectionFadeOut,
  selectionFadeIn,
  isEditing,
  isFocusTarget = false,
  isNavigationTarget = false,
  historyIdentity,
  historyTransition,
  historyBeforeDisplay,
  historyEdges,
  isRangeSelected = false,
  selectionEdges,
  isPendingCut = false,
  isCalculated = false,
  cellInteraction,
  editorInteraction,
  onNativeFocusTarget,
  registerCell,
  style,
  tabIndex = -1,
  sheetName,
}: {
  cellKey: string;
  target: CellTarget;
  columnIndex: number;
  motionColumnId?: string;
  displayText: string;
  hasRawContent: boolean;
  editingCell: CellEditSession | null;
  isActive: boolean;
  selectionFadeOut?: number;
  selectionFadeIn?: number;
  isEditing: boolean;
  isFocusTarget?: boolean;
  isNavigationTarget?: boolean;
  navigationHighlightIdentity?: number;
  historyIdentity?: string;
  historyTransition?: 'insertion' | 'removal' | 'replacement';
  historyBeforeDisplay?: string | null;
  historyEdges?: string;
  isRangeSelected?: boolean;
  selectionEdges?: string;
  isPendingCut?: boolean;
  isCalculated?: boolean;
  cellInteraction: SheetGridCellInteraction;
  editorInteraction?: SheetGridCellEditorInteraction;
  onNativeFocusTarget?: (target: CellTarget) => void;
  registerCell?: (cellKey: string, element: HTMLElement | null) => void;
  sheetName: string;
  style?: CSSProperties;
  tabIndex?: number;
}) {
  const cellElementRef = useRef<HTMLDivElement | null>(null);
  const attachCell = useCallback((element: HTMLDivElement | null) => {
    cellElementRef.current = element;
    registerCell?.(cellKey, element);
  }, [cellKey, registerCell]);
  function handleCellKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) return;
    const action = gridCellKeyboardAction({
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      code: event.code,
      isActive,
      isCellTarget: event.target === event.currentTarget,
      key: event.key,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    });

    if (action.kind === 'none') {
      return;
    }

    event.preventDefault();

    if (action.kind === 'navigate') {
      if (cellInteraction.navigateKeyboard) {
        if (!cellInteraction.navigateKeyboard(target, action.request)) return;
        return;
      }
      const directions = {
        ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
      } as const;
      const direction = directions[action.request.key as keyof typeof directions];
      if (!direction) return;
      if (action.request.shift) cellInteraction.navigate(target, direction, true);
      else cellInteraction.navigate(target, direction);
      return;
    }

    if (action.kind === 'clear-cell') {
      // The cell presents the read-only affordance; the ownership authority
      // rejects a protected clear and the workspace reports that rejection.
      cellInteraction.clear(target);
      return;
    }

    if (!isCalculated || action.initialValue === undefined) cellInteraction.startEditing(target, action.initialValue);
  }

  return (
    <div
      aria-label={`${sheetName} ${cellKey}${isCalculated ? ' calculated, read-only; edit it in Data models' : hasRawContent ? '' : ' empty'} cell`}
      aria-readonly={isCalculated ? 'true' : undefined}
      aria-colindex={columnIndex}
      aria-selected={isActive || isRangeSelected ? 'true' : undefined}
      className={`sheet-grid-cell${isActive ? ' sheet-grid-cell-active' : ''}${selectionFadeIn !== undefined && isActive ? ' sheet-grid-cell-selection-fade-in' : ''}${
        isRangeSelected ? ' sheet-grid-cell-range-selected' : ''
      }${selectionEdges ? ` ${selectionEdges}` : ''}${historyEdges ? ` ${historyEdges}` : ''}${isNavigationTarget ? ' sheet-grid-cell-navigation-target' : ''}${
        isEditing ? ' sheet-grid-cell-editing' : ''
      }${isCalculated ? ' sheet-grid-cell-calculated' : ''}${historyIdentity ? ' sheet-grid-cell-history' : ''}${historyTransition ? ` sheet-grid-cell-history-${historyTransition}` : ''}`}
      data-active-cell={isActive ? 'true' : undefined}
      data-cell-key={cellKey}
      data-motion-column={motionColumnId}
      data-editing-cell={isEditing ? 'true' : undefined}
      data-navigation-highlight={isNavigationTarget ? 'true' : undefined}
      data-history-feedback={historyIdentity ? 'true' : undefined}
      data-history-before={historyBeforeDisplay ?? undefined}
      data-reference-selected={isRangeSelected ? 'true' : undefined}
      data-pending-cut={isPendingCut ? 'true' : undefined}
      data-testid="sheet-grid-cell"
      onClick={(event) => {
        // Pointer selection is committed on pointer-down so a drag can extend it.
        // The browser emits a click after that gesture; handling it would collapse
        // the completed range back to the pointer-down cell. Keyboard activation
        // has detail 0 and still uses this path.
        if (event.detail !== 0) return;
        const gesture = cellInteraction.settleSelectionGesture ? { owner: Symbol('selection-activation'), start: true } : undefined;
        const select = event.shiftKey && cellInteraction.extend ? cellInteraction.extend : cellInteraction.select;
        if (gesture) {
          select(target, gesture);
          cellInteraction.settleSelectionGesture?.(gesture.owner);
        } else select(target);
      }}
      onFocus={() => {
        // Application focus requests return focus to an existing stable
        // selection (for example after using presentation controls). They must
        // not convert an axis/range selection into a single-cell selection.
        if (!isActive && !isFocusTarget) {
          cellInteraction.select(target);
        }
        onNativeFocusTarget?.(target);
      }}
      onKeyDown={handleCellKeyDown}
      ref={attachCell}
      role="cell"
      style={style}
      tabIndex={tabIndex}
    >
      {historyIdentity ? <span aria-hidden="true" className="sheet-grid-history-highlight" key={historyIdentity} /> : null}
      {historyIdentity && historyTransition && historyTransition !== 'insertion' ? <span aria-hidden="true" className="sheet-grid-history-leaving" data-history-before={historyBeforeDisplay ?? undefined} key={`leave-${historyIdentity}`} /> : null}
      {selectionFadeOut !== undefined && !isActive ? <span aria-hidden="true" className="sheet-grid-selection-fade-out" key={selectionFadeOut} /> : null}
      {isEditing && editingCell && editorInteraction ? (
        <SheetGridCellEditor
          key={editingCell.sessionId}
          anchor={cellElementRef}
          editingCell={editingCell}
          cellKey={cellKey}
          interaction={editorInteraction}
          sheetName={sheetName}
        />
      ) : historyTransition === 'insertion' ? <span className="sheet-grid-history-entering" key={`enter-${historyIdentity}`}>{displayText}</span> : displayText}
    </div>
  );
}
