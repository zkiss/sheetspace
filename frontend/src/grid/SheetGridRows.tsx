import { historyCellPresentation, type GridHistoryFeedback } from './gridHistoryFeedback';
import { Component, memo, useMemo, type CSSProperties, type RefObject } from 'react';
import type { VirtualItem } from '@tanstack/react-virtual';
import { cellKey, type CellAddress } from '@workbook/core/address';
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

type SheetGridRowsProps = {
  activeCellKey: string | null;
  activeAddress?: CellAddress;
  focusIntentAddress?: CellAddress;
  selectionTransition?: { from: CellTarget; to: CellTarget; id: number } | null;
  calculatedColumnIds?: ReadonlySet<string>;
  cellInteraction: SheetGridCellInteraction;
  columns: GridAxisProjection['columns'];
  editingCell: CellEditSession | null;
  editorInteraction: SheetGridCellEditorInteraction;
  focusIntent: { targetKey: string } | null;
  gridRef: RefObject<HTMLDivElement | null>;
  formulaResults: FormulaEvaluationSnapshot;
  historyFeedback?: GridHistoryFeedback;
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
  const { activeAddress, focusIntentAddress, selectionPresentation, sheet } = props;
  const rowIndex = row.kind === 'saved' ? row.durableIndex : undefined;
  const matchesRow = (target: CellTarget | undefined) => row.kind === 'saved' && target?.sheetId === sheet.id && target.cell.rowId === row.id;
  const selected = rowIndex !== undefined && selectionPresentation.rows.has(rowIndex);
  const editingCell = matchesRow(props.editingCell?.target) ? props.editingCell : null;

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
      <RowCells
        row={row}
        height={virtualRow.size}
        columns={props.columns}
        virtualColumns={props.virtualColumns}
        sheet={sheet}
        presentation={props.presentation}
        formulaResults={props.formulaResults[sheet.id]}
        calculatedColumnIds={props.calculatedColumnIds}
        cellInteraction={props.cellInteraction}
        onNativeFocusTarget={props.onNativeFocusTarget}
        registerCell={props.registerCell}
        activeCellKey={rowIndex === activeAddress?.rowIndex ? props.activeCellKey : null}
        focusKey={rowIndex === focusIntentAddress?.rowIndex ? props.focusIntent?.targetKey : undefined}
        editingCell={editingCell}
        editorInteraction={editingCell ? props.editorInteraction : undefined}
        fadeOut={matchesRow(props.selectionTransition?.from) ? props.selectionTransition : undefined}
        fadeIn={matchesRow(props.selectionTransition?.to) ? props.selectionTransition : undefined}
        selectedColumns={selected ? selectionPresentation.columns : undefined}
        selectionTop={selected && !selectionPresentation.rows.has(rowIndex - 1)}
        selectionBottom={selected && !selectionPresentation.rows.has(rowIndex + 1)}
        historyFeedback={props.historyFeedback}
        navigationHighlightCellKey={props.navigationHighlightCellKey}
        navigationHighlightIdentity={props.navigationHighlightIdentity}
        navigationHighlightRange={props.navigationHighlightRange}
        pendingCutCells={props.pendingCutCells}
      />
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

type RowCellsProps = Pick<SheetGridRowsProps, 'activeCellKey' | 'calculatedColumnIds' | 'cellInteraction' | 'columns'
  | 'editingCell' | 'historyFeedback' | 'navigationHighlightCellKey' | 'navigationHighlightIdentity'
  | 'navigationHighlightRange' | 'onNativeFocusTarget' | 'pendingCutCells' | 'presentation' | 'registerCell'
  | 'sheet' | 'virtualColumns'> & {
  row: GridAxisProjection['rows'][number];
  height: number;
  editorInteraction?: SheetGridCellEditorInteraction;
  formulaResults: FormulaEvaluationSnapshot[string] | undefined;
  fadeIn?: SheetGridRowsProps['selectionTransition'];
  fadeOut?: SheetGridRowsProps['selectionTransition'];
  focusKey?: string;
  selectedColumns?: ReadonlySet<number>;
  selectionTop: boolean;
  selectionBottom: boolean;
};

const RowCells = memo(function RowCells(props: RowCellsProps) {
  const { row, height } = props;
  return props.virtualColumns.map((virtualColumn) => {
    const column = props.columns[virtualColumn.index];
    if (!column) return null;
    return row.kind === 'creating' || column.kind === 'creating'
      ? <CreatingCell key={axisKey(column)} column={column} virtualColumn={virtualColumn} height={height} />
      : <SavedCell key={column.id} column={column} props={props} row={row} virtualColumn={virtualColumn} />;
  });
});

function CreatingCell({ column, virtualColumn, height }: {
  column: GridAxisProjection['columns'][number];
  virtualColumn: VirtualItem;
  height: number;
}) {
  return <div
    aria-hidden="true"
    aria-label="Creating cell"
    aria-colindex={column.kind === 'saved' ? column.durableIndex + 2 : undefined}
    className="sheet-grid-cell sheet-grid-cell-creating"
    role="cell"
    style={cellStyle(virtualColumn, height)}
  />;
}

function SavedCell({ column, props, row, virtualColumn }: {
  column: Extract<GridAxisProjection['columns'][number], { kind: 'saved' }>;
  props: RowCellsProps;
  row: Extract<GridAxisProjection['rows'][number], { kind: 'saved' }>;
  virtualColumn: VirtualItem;
}) {
  const address = { columnIndex: column.durableIndex, rowIndex: row.durableIndex };
  const key = cellKey(address);
  const rangeSelected = props.selectedColumns?.has(address.columnIndex) ?? false;
  const history = historyCellPresentation(props.historyFeedback, props.sheet, address);
  const formatOverrides = props.presentation?.formatOverrides ?? EMPTY_FORMAT_OVERRIDES;
  const appearance = useMemo(() => resolveCellAppearance(formatOverrides, { rowId: row.id, columnId: column.id }),
    [formatOverrides, row.id, column.id]);
  const target = useMemo<CellTarget>(() => ({ sheetId: props.sheet.id, cell: { rowId: row.id, columnId: column.id } }),
    [props.sheet.id, row.id, column.id]);
  const cells = props.sheet.cells;
  const raw = useMemo(() => cells[cellIdentityKey(target.cell)], [cells, target]);
  const formulaResult = props.formulaResults?.[key];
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
    historyEdges={history?.edges}
    historyIdentity={history?.identity}
    historyTransition={history?.transition}
    historyBeforeDisplay={history?.beforeDisplay}
    isActive={props.activeCellKey === key}
    selectionFadeOut={props.fadeOut?.from.cell.columnId === column.id ? props.fadeOut.id : undefined}
    selectionFadeIn={props.fadeIn?.to.cell.columnId === column.id ? props.fadeIn.id : undefined}
    isEditing={props.editingCell?.target.cell.columnId === column.id}
    isFocusTarget={props.focusKey === key}
    isNavigationTarget={props.navigationHighlightRange
      ? isAddressInRange(address, props.navigationHighlightRange)
      : props.navigationHighlightCellKey === key}
    isPendingCut={props.pendingCutCells?.has(key) ?? false}
    isRangeSelected={rangeSelected}
    navigationHighlightIdentity={props.navigationHighlightIdentity}
    onNativeFocusTarget={props.onNativeFocusTarget}
    registerCell={props.registerCell}
    selectionEdges={rangeSelected ? selectionEdges(address.columnIndex, props) : undefined}
    sheetName={props.sheet.name}
    target={target}
    style={cellStyle(virtualColumn, props.height, appearance)}
    tabIndex={props.activeCellKey === key ? 0 : -1}
  />;
}

function cellStyle(virtualColumn: VirtualItem, height: number, appearance?: ReturnType<typeof resolveCellAppearance>): CSSProperties {
  return {
    backgroundColor: appearance?.fillColor === 'none' ? '#ffffff' : appearance?.fillColor,
    color: appearance?.textColor === 'automatic' ? undefined : appearance?.textColor,
    fontWeight: appearance?.fontWeight,
    height,
    left: virtualColumn.start,
    lineHeight: `${height}px`,
    minWidth: virtualColumn.size,
    position: 'absolute',
    textAlign: appearance?.horizontalAlignment === 'general' ? undefined : appearance?.horizontalAlignment,
    width: virtualColumn.size,
  };
}

function selectionEdges(columnIndex: number, props: RowCellsProps) {
  return [
    props.selectionTop ? 'sheet-grid-selection-top' : '',
    props.selectionBottom ? 'sheet-grid-selection-bottom' : '',
    !props.selectedColumns?.has(columnIndex - 1) ? 'sheet-grid-selection-left' : '',
    !props.selectedColumns?.has(columnIndex + 1) ? 'sheet-grid-selection-right' : '',
  ].filter(Boolean).join(' ');
}
