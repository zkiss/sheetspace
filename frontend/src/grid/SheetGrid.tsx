import { useGridViewport } from './useGridViewport';
import type { SheetGridProps } from './SheetGridProps';
import { ensureCellVisibleOutsideStickyHeaders } from './gridFocusVisibility';
import { matchesShortcut } from '@shared/keyboard/keymap';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type SyntheticEvent } from 'react';
import { cellKey, parseA1Address, type CellAddress, type CellRange } from '@workbook/core/address';
import { sheetBounds } from '@workbook/read/queries';
import { projectGridAxes } from './gridAxisProjection';
import { createSheetGridAxisMetrics } from './gridAxisMetrics';
import { gridCellReveal, gridRangeReveal } from './gridCellReveal';
import {
  GRID_COLUMN_HEADER_HEIGHT,
  GRID_CELL_HEIGHT,
  GRID_CELL_WIDTH,
  GRID_ROW_HEADER_WIDTH,
} from '@grid/gridGeometry';
import { cellKeyForTarget, cellTargetAt } from '@grid/cellInteraction';
import { useAxisGather } from './useAxisGather';
import { AxisGatherOverlay } from './AxisGatherOverlay';
import { useGridAxisMotion } from './useGridAxisMotion';
import { useAxisResize } from './useAxisResize';
import { SheetGridHeaders } from '@grid/SheetGridHeaders';
import { cssRemFromPixels } from '@shared/styles/styleTokens';
import { axisIndexForDurableIndex, hasDurableIndex, mergeVirtualIndexes, parseCellAddress, pinnedAxisIndices, virtualItemsOrTestFallback } from './sheetGridProjection';
import { useGridPointerSelection } from './useGridPointerSelection';
import { SheetGridRows } from './SheetGridRows';
import { gridSelectionPresentation } from './gridSelectionPresentation';
import { ModelEntryRow } from './ModelEntryRow';
import { useGridHistoryRestore } from './useGridHistoryRestore';
import { useOwnedScroll } from './useOwnedScroll';
import { gridClipboardHandlers } from './gridClipboardHandlers';
import { isNativeEditorTarget } from './gridScrollInput';
import '@grid/SheetGrid.css';
type GridFocusIntent = {
  id: string;
  requestId?: number;
  targetKey: string;
};
type NavigationFocusIntent = {
  generation: number;
  range: CellRange;
  targetKey: string;
};
export function SheetGrid({
  entryRow,
  activeCellKey,
  selectionTransition,
  activeSheetId,
  axisMetrics,
  axisProjection: suppliedAxisProjection,
  creatingAxes,
  cellInteraction,
  editorInteraction,
  editingCell,
  keyboardFocusRequest,
  ownsKeyboardFocusRequest,
  onKeyboardFocusRequestConsumed,
  navigationHighlightCellKey,
  navigationHighlightRange,
  navigationHighlightIdentity,
  historyFeedbackCells,
  historyRevealCells = historyFeedbackCells,
  canRevealHistory,
  revealEnabled = true,
  requireMeasuredViewport = false,
  ownsGridRestore,
  historyFeedbackIdentity,
  historyRevealReady = true,
  onHistoryRevealConsumed,
  formulaResults,
  scrollContainerRef,
  ownedScroll,
  selectionMode,
  selectionOwner,
  sheet,
  selectedRange,
  onSelectAxis,
  clipboardInteraction,
  presentation,
  logicalSelection,
  onWriteAxisSizes,
  onGatherAxis,
  allowColumnGather = true,
  modelId,
  interactionsEnabled = true,
  sortingDialogOpen = false,
  axisShift,
  onPointerInteractionChange,
  onNativeFocusTarget,
  pendingCutCells,
  columnLabels,
  sorting,
  calculatedColumnIds,
  onScrollContainerAvailable,
  onUserViewportMovement,
  historyRestore,
  navigationRestoreGeneration,
  navigationRequestGeneration,
  navigationRequestCellKey,
  navigationRequestRange,
  onNavigationSettled,
  onReferenceViewport,
}: SheetGridProps) {
  const focusTargetsRef = useRef(new Map<string, HTMLElement>());
  // Remember acknowledgements because virtualization can rerun a live request effect.
  const consumedKeyboardFocusRequestIds = useRef(new Set<number>());
  const revealedHistoryIdentity = useRef<string>(undefined);
  const revealedNavigationIdentity = useRef<number>(undefined);
  const gridRef = useRef<HTMLDivElement>(null);
  const nextGridFocusRequestId = useRef(1);
  const columnHeaderRef = useRef<HTMLDivElement>(null);
  const rowHeaderRef = useRef<HTMLDivElement>(null);
  const { rows: savedRows, columns: savedColumns } = sheet;
  const axisProjection = useMemo(() => suppliedAxisProjection ?? projectGridAxes({ rows: savedRows, columns: savedColumns }, creatingAxes),
    [suppliedAxisProjection, savedRows, savedColumns, creatingAxes]);
  const { columns, rows } = axisProjection;
  const selectionPresentation = useMemo(() => gridSelectionPresentation(sheet, logicalSelection, selectedRange), [sheet, logicalSelection, selectedRange]);
  const resize = useAxisResize({ sheet, selection: logicalSelection, selectionOwner, activeSheetId, commit: onWriteAxisSizes, interactionsEnabled });
  const projectedMetrics = useMemo(() => createSheetGridAxisMetrics(axisProjection, presentation, resize.preview),
    [axisProjection, presentation, resize.preview]);
  const rowMetrics = axisMetrics?.rows ?? projectedMetrics.rows;
  const columnMetrics = axisMetrics?.columns ?? projectedMetrics.columns;
  const gather = useAxisGather({ sheet, selection: logicalSelection, selectionOwner, activeSheetId,
    enabled: interactionsEnabled, allowColumns: allowColumnGather, modelId, columns, rows, columnLabels, columnMetrics, rowMetrics,
    gridRef, scrollContainerRef, select: onSelectAxis, settle: cellInteraction.settleSelectionGesture, focus: cellInteraction.focusSelection, gather: onGatherAxis });
  const motion = useGridAxisMotion({ gridRef, scrollContainerRef, projection: axisProjection, rowMetrics, columnMetrics,
    sheetId: sheet.id, activeSheetId, owner: selectionOwner, drop: gather.flight?.drop, shift: axisShift, enabled: interactionsEnabled, sortingDialogOpen });
  useOwnedScroll(scrollContainerRef, ownedScroll);
  const [gridEntryFocusIntent, setGridEntryFocusIntent] = useState<GridFocusIntent | null>(null);
  const [navigationFocusIntent, setNavigationFocusIntent] = useState<NavigationFocusIntent | null>(null);
  // Derive application focus during render so a newer request atomically replaces an older one.
  const keyboardFocusIntent = useMemo<GridFocusIntent | null>(() => (
    keyboardFocusRequest?.targetKey
      ? { id: `keyboard-${keyboardFocusRequest.id}`, requestId: keyboardFocusRequest.id, targetKey: keyboardFocusRequest.targetKey }
      : null
  ), [keyboardFocusRequest?.id, keyboardFocusRequest?.targetKey]);
  const focusIntent = keyboardFocusIntent ?? gridEntryFocusIntent;
  const pointer = useGridPointerSelection({ activeSheetId, cellInteraction, columnMetrics, columns,
    onSelectAxis, onAxisPress: (event, axis, id) => gather.press(event, axis, id),
    rowMetrics, rows, scrollContainerRef, selection: logicalSelection, selectionOwner, sheet, interactionsEnabled });
  const { dragging, beginDrag, moveDrag, completeDrag, cancelDrag, finishDrag, openDoubleClick } = pointer;
  useEffect(() => {
    const active = dragging || gather.active || resize.preview !== null;
    onPointerInteractionChange?.(sheet.id, active);
    return () => {
      if (active) onPointerInteractionChange?.(sheet.id, false);
    };
  }, [dragging, gather.active, onPointerInteractionChange, resize.preview, sheet.id]);
  // An application request permanently supersedes every older grid-entry request.
  useEffect(() => {
    if (keyboardFocusIntent) {
      setGridEntryFocusIntent(null);
    }
  }, [keyboardFocusIntent]);
  const { rowVirtualizer, columnVirtualizer } = useGridViewport({ scrollContainerRef, onScrollContainerAvailable,
    onReferenceViewport, onUserViewportMovement, sheetId: sheet.id, rowMetrics, columnMetrics });
  const activeAddress = parseCellAddress(activeCellKey, sheet);
  const keyboardFocusAddress = parseCellAddress(keyboardFocusRequest?.targetKey ?? null, sheet);
  const focusIntentAddress = parseCellAddress(focusIntent?.targetKey ?? null, sheet);
  const editingAddress = cellKeyForTarget(sheet, editingCell?.target ?? null)
    ? parseCellAddress(cellKeyForTarget(sheet, editingCell?.target ?? null), sheet)
    : undefined;
  const navigationAddress = navigationRequestCellKey
    ? parseCellAddress(navigationRequestCellKey, sheet)
    : navigationRequestRange?.start
      ?? (navigationHighlightCellKey ? parseCellAddress(navigationHighlightCellKey, sheet) : navigationHighlightRange?.start);
  const historyAddress = parseCellAddress(historyRevealCells?.keys().next().value ?? null, sheet);
  // Keep the selected cell mounted so native focus survives manual scrolling.
  const pinnedAddresses = [
    activeAddress,
    editingAddress,
    keyboardFocusAddress,
    focusIntentAddress,
    navigationAddress,
    historyAddress,
    navigationRequestRange?.end,
    navigationHighlightRange?.end,
  ]
    .filter(Boolean) as CellAddress[];
  const resizeRowIndex = resize.preview?.axis === 'row' ? sheet.rows.indexOf(resize.preview.originId) : -1;
  const resizeColumnIndex = resize.preview?.axis === 'column' ? sheet.columns.indexOf(resize.preview.originId) : -1;
  const pinnedRows = pinnedAxisIndices(rows, [...pinnedAddresses.map((address) => address.rowIndex), resizeRowIndex]);
  const pinnedColumns = pinnedAxisIndices(columns, [...pinnedAddresses.map((address) => address.columnIndex), resizeColumnIndex]);
  const windowedRows = rowVirtualizer.getVirtualItems();
  const windowedColumns = columnVirtualizer.getVirtualItems();
  const virtualRows = mergeVirtualIndexes(
    virtualItemsOrTestFallback(windowedRows, rowMetrics, GRID_COLUMN_HEADER_HEIGHT),
    [...pinnedRows, ...(motion?.rows.map((item) => item.index) ?? [])],
    rowVirtualizer,
    GRID_COLUMN_HEADER_HEIGHT,
    rowMetrics,
  );
  const virtualColumns = mergeVirtualIndexes(
    virtualItemsOrTestFallback(windowedColumns, columnMetrics, GRID_ROW_HEADER_WIDTH),
    [...pinnedColumns, ...(motion?.columns.map((item) => item.index) ?? [])],
    columnVirtualizer,
    GRID_ROW_HEADER_WIDTH,
    columnMetrics,
  );
  const activeIsMounted = Boolean(activeAddress
    && virtualRows.some((virtualRow) => {
      const row = rows[virtualRow.index];
      return row?.kind === 'saved' && row.durableIndex === activeAddress.rowIndex;
    })
    && virtualColumns.some((virtualColumn) => {
      const column = columns[virtualColumn.index];
      return column?.kind === 'saved' && column.durableIndex === activeAddress.columnIndex;
    }));
  const nativeRows = virtualItemsOrTestFallback(windowedRows, rowMetrics, GRID_COLUMN_HEADER_HEIGHT);
  const nativeColumns = virtualItemsOrTestFallback(windowedColumns, columnMetrics, GRID_ROW_HEADER_WIDTH);
  const focusIntentIsInWindow = Boolean(focusIntentAddress
    && nativeRows.some((virtualRow) => hasDurableIndex(rows[virtualRow.index], focusIntentAddress.rowIndex))
    && nativeColumns.some((virtualColumn) => hasDurableIndex(columns[virtualColumn.index], focusIntentAddress.columnIndex)));
  const registerCell = useCallback((key: string, cellElement: HTMLElement | null) => {
    if (cellElement) focusTargetsRef.current.set(key, cellElement);
    else focusTargetsRef.current.delete(key);
  }, []);
  useEffect(() => {
    if (!revealEnabled || !focusIntent || editingCell) return;
    // Native focus can cancel the lease before changed props reach this effect.
    if (focusIntent.requestId !== undefined && ownsKeyboardFocusRequest?.(focusIntent.requestId) === false) return;
    if (document.activeElement?.closest('form, [role="dialog"]')) return;
    const address = parseCellAddress(focusIntent.targetKey, sheet);
    if (!address) return;
    const rowIndex = axisIndexForDurableIndex(rows, address.rowIndex);
    const columnIndex = axisIndexForDurableIndex(columns, address.columnIndex);
    if (rowIndex !== undefined) rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' });
    if (columnIndex !== undefined) columnVirtualizer.scrollToIndex(columnIndex, { align: 'auto' });
    if (!focusIntentIsInWindow) gridRef.current?.focus({ preventScroll: true });
  }, [revealEnabled, columns, editingCell, focusIntent, ownsKeyboardFocusRequest, focusIntentIsInWindow, rowVirtualizer, columnVirtualizer, rows, sheet]);
  useEffect(() => {
    if (!revealEnabled || !focusIntent || editingCell || !focusIntentIsInWindow) return;
    if (document.activeElement?.closest('form, [role="dialog"]')) return;
    // A newer application request supersedes this effect before it can move DOM
    // focus or acknowledge the old request. Grid-entry intents are local and do
    // not have an application request ID to compare.
    if (focusIntent.requestId !== undefined
      && (keyboardFocusRequest?.id !== focusIntent.requestId || ownsKeyboardFocusRequest?.(focusIntent.requestId) === false)) return;
    const registeredTarget = focusTargetsRef.current.get(focusIntent.targetKey);
    if (!registeredTarget) return;
    const completedIntent = focusIntent;
    registeredTarget.focus({ preventScroll: true });
    if (scrollContainerRef.current) {
      ensureCellVisibleOutsideStickyHeaders(
        registeredTarget,
        scrollContainerRef.current,
        columnHeaderRef.current,
        rowHeaderRef.current,
      );
    }
    if (completedIntent.requestId === undefined) {
      setGridEntryFocusIntent((current) => current?.id === completedIntent.id ? null : current);
    } else if (
      keyboardFocusRequest?.id === completedIntent.requestId
      && !consumedKeyboardFocusRequestIds.current.has(completedIntent.requestId)
    ) {
      consumedKeyboardFocusRequestIds.current.add(completedIntent.requestId);
      onKeyboardFocusRequestConsumed(completedIntent.requestId);
    }
  }, [revealEnabled, editingCell, focusIntent, focusIntentIsInWindow, keyboardFocusRequest?.id, onKeyboardFocusRequestConsumed, ownsKeyboardFocusRequest, scrollContainerRef, virtualColumns, virtualRows]);
  const revealedActiveCell = useRef<string | null>(null);
  useEffect(() => {
    if (!activeAddress) { revealedActiveCell.current = null; return; }
    if (!revealEnabled) return;
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;
    const identity = `${sheet.id}:${activeCellKey}`;
    if (dragging || gather.active) { revealedActiveCell.current = identity; return; }
    if (revealedActiveCell.current === identity) return;
    const rowIndex = axisIndexForDurableIndex(rows, activeAddress.rowIndex);
    const columnIndex = axisIndexForDurableIndex(columns, activeAddress.columnIndex);
    if (rowIndex === undefined || columnIndex === undefined) return;
    revealedActiveCell.current = identity;
    if (scrollContainer.clientWidth && scrollContainer.clientHeight) {
      const reveal = gridCellReveal({ rows: rowMetrics, columns: columnMetrics }, { row: rowIndex, column: columnIndex }, {
        width: scrollContainer.clientWidth, height: scrollContainer.clientHeight,
        left: scrollContainer.scrollLeft, top: scrollContainer.scrollTop,
      });
      if (reveal.row) scrollContainer.scrollTop = reveal.row.scroll;
      if (reveal.column) scrollContainer.scrollLeft = reveal.column.scroll;
    } else {
      rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' });
      columnVirtualizer.scrollToIndex(columnIndex, { align: 'auto' });
    }
  }, [revealEnabled, dragging, gather.active, activeAddress, activeCellKey, columnMetrics, rowMetrics, columnVirtualizer, rowVirtualizer, columns, rows, scrollContainerRef, sheet.id]);
  useEffect(() => {
    if (navigationRequestGeneration == null) return;
    if (!revealEnabled || (ownsGridRestore && !ownsGridRestore(sheet.id, navigationRequestGeneration))) return;
    if (revealedNavigationIdentity.current === navigationRequestGeneration) return;
    const parsedCell = navigationRequestCellKey
      ? parseA1Address(navigationRequestCellKey, sheetBounds(sheet))
      : undefined;
    const range = navigationRequestRange
      ?? (parsedCell?.ok
        ? { start: parsedCell.value, end: parsedCell.value }
        : undefined);
    if (!range) {
      return;
    }
    const rowIndex = axisIndexForDurableIndex(rows, range.start.rowIndex);
    const columnIndex = axisIndexForDurableIndex(columns, range.start.columnIndex);
    if (rowIndex === undefined || columnIndex === undefined) return;
    const targetKey = navigationRequestCellKey ?? cellKey(range.start);
    // The virtualizer and focus effects own the target lifecycle.  Do not
    // acknowledge from this request effect: their work can commit a later
    // native reveal that would otherwise overwrite the captured arrival.
    rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' });
    columnVirtualizer.scrollToIndex(columnIndex, { align: 'auto' });
    setNavigationFocusIntent({ generation: navigationRequestGeneration, range, targetKey });
  }, [revealEnabled, ownsGridRestore, columnVirtualizer, columns, navigationRequestCellKey, navigationRequestGeneration, navigationRequestRange, rowVirtualizer, rows, sheet]);
  useEffect(() => {
    if (!navigationFocusIntent || navigationFocusIntent.generation !== navigationRequestGeneration) return;
    if (!revealEnabled || (ownsGridRestore && !ownsGridRestore(sheet.id, navigationFocusIntent.generation))) return;
    const scrollContainer = scrollContainerRef.current;
    if (requireMeasuredViewport && (!scrollContainer?.clientWidth || !scrollContainer.clientHeight)) return;
    const targetElement = focusTargetsRef.current.get(navigationFocusIntent.targetKey)
      ?? [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-cell-key]') ?? [])]
        .find((element) => element.dataset.cellKey === navigationFocusIntent.targetKey) ?? null;
    if (!scrollContainer || !targetElement) return;
    // This is deliberately after the virtualizer and regular focus effects.
    // It is the grid's final reveal/focus phase and therefore the only point
    // at which the workspace operation may capture its arrival.
    if (interactionsEnabled && !editingCell && !document.activeElement?.closest('form, [role="dialog"], [data-workspace-sheet-editor]')) {
      targetElement.focus({ preventScroll: true });
    }
    if (ownsGridRestore && !ownsGridRestore(sheet.id, navigationFocusIntent.generation)) return;
    ensureCellVisibleOutsideStickyHeaders(
      targetElement,
      scrollContainer,
      columnHeaderRef.current,
      rowHeaderRef.current,
    );
    const { range } = navigationFocusIntent;
    const rowIndex = axisIndexForDurableIndex(rows, range.start.rowIndex);
    const columnIndex = axisIndexForDurableIndex(columns, range.start.columnIndex);
    const endRowIndex = axisIndexForDurableIndex(rows, range.end.rowIndex);
    const endColumnIndex = axisIndexForDurableIndex(columns, range.end.columnIndex);
    if (rowIndex === undefined || columnIndex === undefined || endRowIndex === undefined || endColumnIndex === undefined) return;
    const reveal = gridRangeReveal({ rows: rowMetrics, columns: columnMetrics }, {
      start: { row: rowIndex, column: columnIndex }, end: { row: endRowIndex, column: endColumnIndex },
    }, {
      width: scrollContainer.clientWidth, height: scrollContainer.clientHeight,
      left: scrollContainer.scrollLeft, top: scrollContainer.scrollTop,
    });
    if (!reveal.row || !reveal.column) return;
    revealedNavigationIdentity.current = navigationFocusIntent.generation;
    scrollContainer.scrollLeft = reveal.column.scroll;
    scrollContainer.scrollTop = reveal.row.scroll;
    setNavigationFocusIntent(null);
    onNavigationSettled?.(navigationFocusIntent.generation);
  }, [revealEnabled, ownsGridRestore, requireMeasuredViewport, sheet.id, columnMetrics, columns, editingCell, interactionsEnabled, navigationFocusIntent, navigationRequestGeneration, onNavigationSettled, rowMetrics, rows, scrollContainerRef, virtualColumns, virtualRows]);
  useEffect(() => {
    // Presentation-only highlights still reveal their range for consumers that
    // do not participate in a workspace navigation operation. An operation
    // request owns its reveal above, so a cancelled request can never be
    // revived by its retained highlight.
    if (!revealEnabled || navigationRequestGeneration !== undefined || onNavigationSettled) return;
    if (navigationHighlightIdentity !== undefined
      && revealedNavigationIdentity.current === navigationHighlightIdentity) return;
    if (!navigationHighlightRange && !navigationHighlightCellKey) return;
    const parsedCell = navigationHighlightCellKey
      ? parseA1Address(navigationHighlightCellKey, sheetBounds(sheet))
      : undefined;
    const range = navigationHighlightRange
      ?? (parsedCell?.ok ? { start: parsedCell.value, end: parsedCell.value } : undefined);
    const scrollContainer = scrollContainerRef.current;
    if (!range || !scrollContainer) return;
    const rowIndex = axisIndexForDurableIndex(rows, range.start.rowIndex);
    const columnIndex = axisIndexForDurableIndex(columns, range.start.columnIndex);
    const endRowIndex = axisIndexForDurableIndex(rows, range.end.rowIndex);
    const endColumnIndex = axisIndexForDurableIndex(columns, range.end.columnIndex);
    if (rowIndex === undefined || columnIndex === undefined || endRowIndex === undefined || endColumnIndex === undefined) return;
    const reveal = gridRangeReveal({ rows: rowMetrics, columns: columnMetrics }, {
      start: { row: rowIndex, column: columnIndex }, end: { row: endRowIndex, column: endColumnIndex },
    }, {
      width: scrollContainer.clientWidth, height: scrollContainer.clientHeight,
      left: scrollContainer.scrollLeft, top: scrollContainer.scrollTop,
    });
    if (!reveal.row || !reveal.column) return;
    revealedNavigationIdentity.current = navigationHighlightIdentity;
    scrollContainer.scrollLeft = reveal.column.scroll;
    scrollContainer.scrollTop = reveal.row.scroll;
  }, [revealEnabled, columnMetrics, columns, navigationHighlightCellKey, navigationHighlightIdentity, navigationHighlightRange, navigationRequestGeneration, onNavigationSettled, rowMetrics, rows, scrollContainerRef, sheet]);
  useEffect(() => {
    if (!historyRevealReady || !historyAddress || !historyFeedbackIdentity || revealedHistoryIdentity.current === historyFeedbackIdentity) return;
    if (canRevealHistory && !canRevealHistory(sheet.id, historyFeedbackIdentity)) return;
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;
    if (requireMeasuredViewport && (!scrollContainer.clientWidth || !scrollContainer.clientHeight)) return;
    const rowIndex = axisIndexForDurableIndex(rows, historyAddress.rowIndex);
    const columnIndex = axisIndexForDurableIndex(columns, historyAddress.columnIndex);
    const reveal = gridCellReveal({ rows: rowMetrics, columns: columnMetrics }, { row: rowIndex, column: columnIndex }, {
      width: scrollContainer.clientWidth, height: scrollContainer.clientHeight,
      left: scrollContainer.scrollLeft, top: scrollContainer.scrollTop,
    });
    if (!reveal.row || !reveal.column) return;
    revealedHistoryIdentity.current = historyFeedbackIdentity;
    scrollContainer.scrollLeft = reveal.column.scroll;
    scrollContainer.scrollTop = reveal.row.scroll;
    onHistoryRevealConsumed?.(sheet.id, historyFeedbackIdentity);
  }, [requireMeasuredViewport, canRevealHistory, columnMetrics, historyAddress, historyFeedbackIdentity, historyRevealReady, onHistoryRevealConsumed, rowMetrics, rows, columns, scrollContainerRef, sheet.id]);
  useGridHistoryRestore({ navigationGeneration: navigationRestoreGeneration, onSettled: onNavigationSettled, restore: historyRestore, scrollContainerRef,
    canRestore: (generation) => revealEnabled && (!ownsGridRestore || ownsGridRestore(sheet.id, generation))
      && (!requireMeasuredViewport || Boolean(scrollContainerRef.current?.clientWidth && scrollContainerRef.current.clientHeight)),
  });
  function enterGrid(event: FocusEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (focusIntent) return;
    if (activeCellKey) {
      setGridEntryFocusIntent({ id: `entry-${nextGridFocusRequestId.current++}`, targetKey: activeCellKey });
      return;
    }
    const firstRow = rows.find((row) => row.kind === 'saved');
    const firstColumn = columns.find((column) => column.kind === 'saved');
    if (!firstRow && entryRow) {
      gridRef.current?.querySelector<HTMLElement>('.model-entry-cell')?.focus();
      return;
    }
    if (!firstRow || !firstColumn) return;
    const key = cellKey({ columnIndex: firstColumn.durableIndex, rowIndex: firstRow.durableIndex });
    const target = cellTargetAt(sheet, key);
    if (!target) return;

    cellInteraction.select(target);
    setGridEntryFocusIntent({ id: `entry-${nextGridFocusRequestId.current++}`, targetKey: key });
  }

  const { copySelection, cutSelection, pasteSelection } = gridClipboardHandlers(clipboardInteraction);

  const blockDisabledInteraction = (event: SyntheticEvent) => {
    if (interactionsEnabled) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      aria-label={`${sheet.name} grid`}
      aria-colcount={savedColumns.length + 1}
      aria-rowcount={savedRows.length + 1 + (entryRow ? 1 : 0)}
      className="sheet-grid"
      data-testid="sheet-grid"
      data-workspace-navigation
      onClickCapture={blockDisabledInteraction}
      onDoubleClickCapture={blockDisabledInteraction}
      onFocusCapture={blockDisabledInteraction}
      onCopyCapture={blockDisabledInteraction}
      onCutCapture={blockDisabledInteraction}
      onPasteCapture={blockDisabledInteraction}
      onFocus={enterGrid}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        // Internal focus movement (including editor focus) retains the gesture.
        // A null target can be caused by virtualizing the focused cell, so window
        // blur remains the reliable cancellation path for that case.
        if (next && !event.currentTarget.contains(next)) finishDrag();
      }}
      onKeyDownCapture={(event) => {
        if (!interactionsEnabled) { blockDisabledInteraction(event); return; }
        if (!entryRow || !matchesShortcut(event, 'grid-down') || matchesShortcut(event, 'edit-cell') || !(event.target instanceof HTMLElement)) return;
        const key = event.target.dataset.cellKey;
        const address = key && parseA1Address(key);
        if (key !== activeCellKey || !address || !address.ok || address.value.rowIndex !== sheet.rows.length - 1) return;
        const cell = gridRef.current?.querySelectorAll<HTMLElement>('.model-entry-cell')[address.value.columnIndex];
        if (!cell) return;
        event.preventDefault();
        event.stopPropagation();
        cell.focus();
      }}
      onKeyDown={(event) => {
        if (matchesShortcut(event, 'cancel')) {
          finishDrag();
          if (!isNativeEditorTarget(event.target)) clipboardInteraction?.cancelCut?.();
        }
      }}
      onCopy={copySelection}
      onCut={cutSelection}
      onPaste={pasteSelection}
      onDoubleClick={openDoubleClick}
      onPointerDownCapture={beginDrag}
      onPointerMove={(event) => { moveDrag(event); gather.move(event); }}
      onPointerUp={(event) => { completeDrag(event); gather.stop(event); }}
      onPointerCancel={(event) => { cancelDrag(event); gather.interrupt(event); }}
      onLostPointerCapture={(event) => {
        finishDrag(event.pointerId);
        gather.interrupt(event);
      }}
      ref={gridRef}
      role="table"
      style={{
        '--grid-cell-height': cssRemFromPixels(GRID_CELL_HEIGHT),
        '--grid-cell-width': cssRemFromPixels(GRID_CELL_WIDTH),
        '--grid-row-header-width': cssRemFromPixels(GRID_ROW_HEADER_WIDTH),
        // CSSOM scroll extents are integer pixels. Reserve the fractional tail
        // rather than letting browser rounding make the last cell unrevealable.
        height: Math.ceil(GRID_COLUMN_HEADER_HEIGHT + rowMetrics.totalSize + (entryRow ? GRID_CELL_HEIGHT : 0)),
        width: Math.ceil(GRID_ROW_HEADER_WIDTH + columnMetrics.totalSize),
      } as CSSProperties}
      tabIndex={!activeCellKey || !activeIsMounted ? 0 : -1}
    >
      <SheetGridHeaders
        columnHeaderRef={columnHeaderRef}
        columns={columns}
        columnLabels={columnLabels}
        sorting={sorting}
        virtualColumns={virtualColumns}
        resize={onWriteAxisSizes ? resize : undefined}
        selectedColumnIndices={(selectionPresentation.mode ?? selectionMode) === 'columns' ? selectionPresentation.columns : undefined}
      />
      <SheetGridRows {...{ activeCellKey, selectionTransition, calculatedColumnIds, cellInteraction, columns, editingCell, editorInteraction, focusIntent, formulaResults, gridRef, historyFeedbackCells, navigationHighlightCellKey, navigationHighlightIdentity, navigationHighlightRange, onNativeFocusTarget, onWriteAxisSizes, pendingCutCells, presentation, registerCell, resize, rowHeaderRef, rows, selectionPresentation, selectionMode, sheet, virtualColumns, virtualRows }} />
      {gather.preview && <div aria-hidden="true" data-testid="axis-gather-line" className={`sheet-grid-gather-line sheet-grid-gather-line-${gather.preview.axis}`} style={gather.preview.axis === 'row'
        ? { top: GRID_COLUMN_HEADER_HEIGHT + gather.preview.line - 1, left: 0, right: 0, height: 2 }
        : { left: GRID_ROW_HEADER_WIDTH + gather.preview.line - 1, top: 0, bottom: 0, width: 2 }} />}
      <AxisGatherOverlay deck={gather.deck} flight={gather.flight} />
      {entryRow && <ModelEntryRow {...entryRow} editorInteraction={editorInteraction} sheetId={sheet.id} sheetName={sheet.name} onNavigateUp={(columnIndex) => {
        if (!sheet.rows.length || columnIndex >= sheet.columns.length) return;
        const key = cellKey({ columnIndex, rowIndex: sheet.rows.length - 1 });
        const target = cellTargetAt(sheet, key);
        if (!target) return;
        cellInteraction.select(target);
        setGridEntryFocusIntent({ id: `entry-${nextGridFocusRequestId.current++}`, targetKey: key });
      }} columnWidths={entryRow.model.columns.map((_, index) => columnMetrics.itemSize(index) ?? GRID_CELL_WIDTH)} style={{ position: 'absolute', top: GRID_COLUMN_HEADER_HEIGHT + rowMetrics.totalSize, left: 0, height: GRID_CELL_HEIGHT }} />}
    </div>
  );
}

export { savedAxisIndexAtOffset } from './sheetGridProjection';
