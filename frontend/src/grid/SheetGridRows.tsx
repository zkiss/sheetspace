import { Component, useMemo, type CSSProperties, type RefObject } from 'react';
import type { VirtualItem } from '@tanstack/react-virtual';
import { cellKey } from '@workbook/core/address';
import { cellKeyForTarget } from '@grid/cellInteraction';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { resolveCellAppearance } from '@workbook/core/numberFormat';
import type { FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import type { AxisSizeWrite, SheetPresentation, SheetTabularProjection } from '@workbook/core/model';
import type { GridAxisProjection } from '@grid/gridAxisProjection';
import type { CellEditSession, CellSelectionMode, CellTarget } from './cellInteractionContracts';
import { SheetGridCell, type SheetGridCellInteraction } from './SheetGridCell';
import type { SheetGridCellEditorInteraction } from './SheetGridCellEditor';
import { AxisResizeHandle } from './AxisResizeHandle';
import { getSheetCellDisplayText } from './sheetGridModel';
import { axisKey, isAddressInRange } from './sheetGridProjection';
import type { useAxisResize } from './useAxisResize';
import type { gridSelectionPresentation } from './gridSelectionPresentation';

type HistoryFeedback = { before: string | null; beforeDisplay: string | null; after: string | null };
type SheetGridRowsProps = {
  activeCellKey: string | null;
  selectionTransition?: { from: CellTarget; to: CellTarget; id: number } | null;
  calculatedColumnIds?: ReadonlySet<string>;
  cellInteraction: SheetGridCellInteraction;
  columns: GridAxisProjection['columns'];
  editingCell: CellEditSession | null;
  editorInteraction: SheetGridCellEditorInteraction;
  focusIntent: { targetKey: string } | null;
  gridRef: RefObject<HTMLDivElement | null>;
  formulaResults: FormulaEvaluationSnapshot;
  historyFeedbackCells?: ReadonlyMap<string, HistoryFeedback>;
  navigationHighlightCellKey: string | null;
  navigationHighlightIdentity?: number;
  navigationHighlightRange?: { start: { columnIndex: number; rowIndex: number }; end: { columnIndex: number; rowIndex: number } };
  onNativeFocusTarget?: (target: CellTarget) => void;
  onWriteAxisSizes?: (writes: readonly AxisSizeWrite[]) => void;
  pendingCutCells?: ReadonlySet<string>;
  presentation?: SheetPresentation;
  registerCell: (cellKey: string, element: HTMLElement | null) => void;
  resize: ReturnType<typeof useAxisResize>;
  rowHeaderRef: RefObject<HTMLDivElement | null>;
  rows: GridAxisProjection['rows'];
  selectionPresentation: ReturnType<typeof gridSelectionPresentation>;
  selectionMode?: CellSelectionMode;
  sheet: SheetTabularProjection;
  virtualColumns: readonly VirtualItem[];
  virtualRows: readonly VirtualItem[];
};

const EMPTY_FORMAT_OVERRIDES = { rows: {}, columns: {}, cells: {} };

export class SheetGridRows extends Component<SheetGridRowsProps> {
  getSnapshotBeforeUpdate(previous: SheetGridRowsProps) {
    if (previous.sheet.rows === this.props.sheet.rows && previous.sheet.columns === this.props.sheet.columns) return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active.dataset.activeCell !== 'true') return null;
    if (!this.props.gridRef.current?.contains(active)) return null;
    return active;
  }

  componentDidUpdate(_previous: SheetGridRowsProps, _state: unknown, focusedCell: HTMLElement | null) {
    // Moving a focused DOM subtree can blur it in browsers, even though React preserves the node.
    if (focusedCell?.isConnected && focusedCell.dataset.activeCell === 'true' && document.activeElement === document.body) {
      focusedCell.focus({ preventScroll: true });
    }
  }

  render() {
    const props = this.props;
    return <>
      {props.virtualRows.map((virtualRow) => (
        <SheetGridRow key={axisKey(props.rows[virtualRow.index])} props={props} virtualRow={virtualRow} />
      ))}
    </>;
  }
}

function SheetGridRow({ props, virtualRow }: { props: SheetGridRowsProps; virtualRow: VirtualItem }) {
  const row = props.rows[virtualRow.index];
  if (!row) return null;

  return (
    <div
      aria-hidden={row.kind === 'creating' ? true : undefined}
      aria-rowindex={row.kind === 'saved' ? row.durableIndex + 2 : undefined}
      className="sheet-grid-row"
      data-motion-row={row.kind === 'saved' ? row.id : undefined}
      role="row"
      style={{ height: virtualRow.size, top: virtualRow.start }}
    >
      <RowHeader props={props} row={row} virtualRow={virtualRow} />
      {props.virtualColumns.map((virtualColumn) => (
        <SheetGridRowCell
          key={axisKey(props.columns[virtualColumn.index])}
          props={props}
          row={row}
          virtualColumn={virtualColumn}
          virtualRow={virtualRow}
        />
      ))}
    </div>
  );
}

function RowHeader({ props, row, virtualRow }: {
  props: SheetGridRowsProps;
  row: GridAxisProjection['rows'][number];
  virtualRow: VirtualItem;
}) {
  const selected = row.kind === 'saved'
    && (props.selectionPresentation.mode ?? props.selectionMode) === 'rows'
    && props.selectionPresentation.rows.has(row.durableIndex);
  return (
    <div
      aria-label={row.kind === 'creating' ? 'Creating row' : undefined}
      aria-colindex={1}
      className={`sheet-grid-row-header${row.kind === 'creating' ? ' sheet-grid-axis-creating' : ''}${
        selected ? ' sheet-grid-axis-selected' : ''
      }`}
      data-axis-durable-index={row.kind === 'saved' ? row.durableIndex : undefined}
      data-axis-selection-mode={row.kind === 'saved' ? 'rows' : undefined}
      data-axis-id={row.kind === 'saved' ? row.id : undefined}
      ref={row.kind === 'saved' && row.durableIndex === 0 ? props.rowHeaderRef : undefined}
      role="rowheader"
      style={{ height: virtualRow.size, left: 0, position: 'sticky' }}
    >
      {row.kind === 'creating' ? 'Creating…' : row.durableIndex + 1}
      {row.kind === 'saved' && props.onWriteAxisSizes && (
        <AxisResizeHandle axis="row" id={row.id} label={String(row.durableIndex + 1)} size={virtualRow.size} resize={props.resize} />
      )}
    </div>
  );
}

function SheetGridRowCell({ props, row, virtualColumn, virtualRow }: {
  props: SheetGridRowsProps;
  row: GridAxisProjection['rows'][number];
  virtualColumn: VirtualItem;
  virtualRow: VirtualItem;
}) {
  const column = props.columns[virtualColumn.index];
  if (!column) return null;
  if (row.kind === 'creating' || column.kind === 'creating') {
    return <CreatingCell column={column} virtualColumn={virtualColumn} virtualRow={virtualRow} />;
  }
  return <SavedCell
    column={column}
    props={props}
    row={row}
    virtualColumn={virtualColumn}
    virtualRow={virtualRow}
  />;
}

function CreatingCell({ column, virtualColumn, virtualRow }: {
  column: GridAxisProjection['columns'][number];
  virtualColumn: VirtualItem;
  virtualRow: VirtualItem;
}) {
  return <div
    aria-hidden="true"
    aria-label="Creating cell"
    aria-colindex={column.kind === 'saved' ? column.durableIndex + 2 : undefined}
    className="sheet-grid-cell sheet-grid-cell-creating"
    key={column.kind === 'creating' ? column.operationId : column.id}
    role="cell"
    style={cellStyle(virtualColumn, virtualRow)}
  />;
}

function SavedCell({ column, props, row, virtualColumn, virtualRow }: {
  column: Extract<GridAxisProjection['columns'][number], { kind: 'saved' }>;
  props: SheetGridRowsProps;
  row: Extract<GridAxisProjection['rows'][number], { kind: 'saved' }>;
  virtualColumn: VirtualItem;
  virtualRow: VirtualItem;
}) {
  const address = { columnIndex: column.durableIndex, rowIndex: row.durableIndex };
  const key = cellKey(address);
  const rangeSelected = props.selectionPresentation.rows.has(address.rowIndex) && props.selectionPresentation.columns.has(address.columnIndex);
  const historyFeedback = props.historyFeedbackCells?.get(key);
  const formatOverrides = props.presentation?.formatOverrides ?? EMPTY_FORMAT_OVERRIDES;
  const appearance = useMemo(() => resolveCellAppearance(formatOverrides, { rowId: row.id, columnId: column.id }),
    [formatOverrides, row.id, column.id]);
  const target = useMemo<CellTarget>(() => ({ sheetId: props.sheet.id, cell: { rowId: row.id, columnId: column.id } }),
    [props.sheet.id, row.id, column.id]);
  const cells = props.sheet.cells;
  const raw = useMemo(() => cells[cellIdentityKey(target.cell)], [cells, target]);
  const formulaResult = props.formulaResults[props.sheet.id]?.[key];
  const displayText = useMemo(() => getSheetCellDisplayText(raw, formulaResult, appearance.numberFormat),
    [raw, formulaResult, appearance.numberFormat]);

  return <SheetGridCell
    cellInteraction={props.cellInteraction}
    isCalculated={props.calculatedColumnIds?.has(column.id) ?? false}
    cellKey={key}
    columnIndex={column.durableIndex + 2}
    motionColumnId={column.id}
    displayText={displayText}
    hasRawContent={Boolean(raw)}
    editingCell={props.editingCell}
    editorInteraction={props.editorInteraction}
    historyEdges={historyFeedback ? historySelectionEdges(address, props.historyFeedbackCells) : undefined}
    historyFeedback={historyFeedback}
    isActive={props.activeCellKey === key}
    selectionFadeOut={cellKeyForTarget(props.sheet, props.selectionTransition?.from ?? null) === key ? props.selectionTransition?.id : undefined}
    selectionFadeIn={cellKeyForTarget(props.sheet, props.selectionTransition?.to ?? null) === key ? props.selectionTransition?.id : undefined}
    isEditing={cellKeyForTarget(props.sheet, props.editingCell?.target ?? null) === key}
    isFocusTarget={props.focusIntent?.targetKey === key}
    isNavigationTarget={props.navigationHighlightRange
      ? isAddressInRange(address, props.navigationHighlightRange)
      : props.navigationHighlightCellKey === key}
    isPendingCut={props.pendingCutCells?.has(key) ?? false}
    isRangeSelected={rangeSelected}
    navigationHighlightIdentity={props.navigationHighlightIdentity}
    onNativeFocusTarget={props.onNativeFocusTarget}
    registerCell={props.registerCell}
    selectionEdges={rangeSelected ? selectionEdges(address, props.selectionPresentation) : undefined}
    sheetName={props.sheet.name}
    target={target}
    style={cellStyle(virtualColumn, virtualRow, appearance)}
    tabIndex={props.activeCellKey === key ? 0 : -1}
  />;
}

function cellStyle(virtualColumn: VirtualItem, virtualRow: VirtualItem, appearance?: ReturnType<typeof resolveCellAppearance>): CSSProperties {
  return {
    backgroundColor: appearance?.fillColor === 'none' ? '#ffffff' : appearance?.fillColor,
    color: appearance?.textColor === 'automatic' ? undefined : appearance?.textColor,
    fontWeight: appearance?.fontWeight,
    height: virtualRow.size,
    left: virtualColumn.start,
    lineHeight: `${virtualRow.size}px`,
    minWidth: virtualColumn.size,
    position: 'absolute',
    textAlign: appearance?.horizontalAlignment === 'general' ? undefined : appearance?.horizontalAlignment,
    width: virtualColumn.size,
  };
}

function selectionEdges(address: { columnIndex: number; rowIndex: number }, selection: SheetGridRowsProps['selectionPresentation']) {
  return [
    !selection.rows.has(address.rowIndex - 1) ? 'sheet-grid-selection-top' : '',
    !selection.rows.has(address.rowIndex + 1) ? 'sheet-grid-selection-bottom' : '',
    !selection.columns.has(address.columnIndex - 1) ? 'sheet-grid-selection-left' : '',
    !selection.columns.has(address.columnIndex + 1) ? 'sheet-grid-selection-right' : '',
  ].filter(Boolean).join(' ');
}

function historySelectionEdges(address: { columnIndex: number; rowIndex: number }, cells?: ReadonlyMap<string, HistoryFeedback>) {
  const hasNeighbor = (rowIndex: number, columnIndex: number) => rowIndex >= 0
    && columnIndex >= 0
    && cells?.has(cellKey({ rowIndex, columnIndex }));
  return [
    !hasNeighbor(address.rowIndex - 1, address.columnIndex) ? 'sheet-grid-history-top' : '',
    !hasNeighbor(address.rowIndex + 1, address.columnIndex) ? 'sheet-grid-history-bottom' : '',
    !hasNeighbor(address.rowIndex, address.columnIndex - 1) ? 'sheet-grid-history-left' : '',
    !hasNeighbor(address.rowIndex, address.columnIndex + 1) ? 'sheet-grid-history-right' : '',
  ].filter(Boolean).join(' ');
}
