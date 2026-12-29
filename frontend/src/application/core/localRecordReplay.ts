import type { CellFormat, SheetDocument, Workbook } from '@workbook/core/model';
import { cellIdentityFromKey } from '@workbook/core/cellIdentity';
import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { appendAndSortModelEntry } from './modelRowAppend';
import { deleteRow } from './deleteRow';
import { equal } from './structuralEquality';

export type LocalRecordDelta = {
  sheetId: string;
  rowId: string;
  cells: Record<string, string>;
  deleted?: true;
  height?: number;
  rowFormat?: CellFormat;
  cellFormats: Record<string, CellFormat>;
  orders: { sheetId: string; before: string[]; after: string[] }[];
};

export function admitLocalRecord(before: Workbook, sheetId: string, modelId: string, rowId: string, values: Readonly<Record<string, string>>, calculator: FormulaCalculation) {
  const { workbook } = appendAndSortModelEntry(before, sheetId, modelId, rowId, values, calculator);
  return { workbook, delta: captureLocalRecord(before, workbook, sheetId, rowId) };
}

function rowEntries<T>(values: Record<string, T>, rowId: string) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => cellIdentityFromKey(key)?.rowId === rowId));
}

function rowSnapshot(sheet: SheetDocument, rowId: string) {
  return {
    cells: rowEntries(sheet.content.cells, rowId),
    height: sheet.presentation.rowHeights[rowId],
    rowFormat: sheet.presentation.formatOverrides?.rows[rowId],
    cellFormats: rowEntries(sheet.presentation.formatOverrides?.cells ?? {}, rowId),
  };
}

export function captureLocalRecord(before: Workbook, after: Workbook, sheetId: string, rowId: string): LocalRecordDelta {
  const deleted = before.documents[sheetId].content.rows.includes(rowId);
  const row = rowSnapshot((deleted ? before : after).documents[sheetId], rowId);
  const orders = Object.keys(after.documents).flatMap((id) => {
    const prior = before.documents[id]?.content.rows;
    const next = after.documents[id].content.rows;
    return prior && (id === sheetId || !equal(prior, next))
      ? [{ sheetId: id, before: [...prior], after: [...next] }] : [];
  });
  return { sheetId, rowId, ...row, ...(deleted && { deleted: true as const }), orders };
}

export function replayLocalRecord(workbook: Workbook, delta: LocalRecordDelta, direction: 'undo' | 'redo'): Workbook {
  const sheet = workbook.documents[delta.sheetId];
  if (!sheet) throw new Error('The record sheet is missing.');
  const remove = (direction === 'undo') !== Boolean(delta.deleted);
  for (const order of delta.orders) {
    const current = workbook.documents[order.sheetId];
    if (!current || !equal(current.content.rows, order[direction === 'undo' ? 'after' : 'before'])) throw new Error('The record order changed.');
  }
  const expected = remove ? { cells: delta.cells, height: delta.height, rowFormat: delta.rowFormat, cellFormats: delta.cellFormats }
    : { cells: {}, height: undefined, rowFormat: undefined, cellFormats: {} };
  if (!equal(rowSnapshot(sheet, delta.rowId), expected) ||
    [...Object.keys(delta.cells), ...Object.keys(delta.cellFormats)].some((key) => !sheet.content.columns.includes(cellIdentityFromKey(key)!.columnId))) throw new Error('The record cells changed.');
  const documents = { ...workbook.documents };
  if (remove) {
    const result = deleteRow(workbook, delta.sheetId, delta.rowId);
    if (!result.ok) throw new Error('The record is missing.');
    documents[delta.sheetId] = result.value.documents[delta.sheetId];
  } else {
    const formats = sheet.presentation.formatOverrides;
    const presentation = {
      ...sheet.presentation,
      rowHeights: { ...sheet.presentation.rowHeights, ...(delta.height !== undefined && { [delta.rowId]: delta.height }) },
      ...(formats || delta.rowFormat || Object.keys(delta.cellFormats).length ? { formatOverrides: {
        rows: { ...formats?.rows, ...(delta.rowFormat && { [delta.rowId]: delta.rowFormat }) },
        columns: formats?.columns ?? {},
        cells: { ...formats?.cells, ...delta.cellFormats },
      } } : {}),
    };
    documents[delta.sheetId] = { ...sheet, presentation, content: { ...sheet.content, cells: { ...sheet.content.cells, ...delta.cells } } };
  }
  for (const order of delta.orders) {
    const current = documents[order.sheetId];
    documents[order.sheetId] = { ...current, content: { ...current.content, rows: [...order[direction === 'undo' ? 'before' : 'after']] } };
  }
  return { ...workbook, documents };
}
