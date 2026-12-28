import { cellIdentityKey } from '@workbook/core/cellIdentity';
import type { CellAddress } from '@workbook/core/address';
import type { SheetTabularProjection } from '@workbook/core/model';

export type GridHistoryFeedback = Readonly<{
  identity: string;
  rows?: ReadonlySet<string>;
  columns?: ReadonlySet<string>;
  cells?: ReadonlySet<string>;
  changes: ReadonlyMap<string, { before: string | null; beforeDisplay: string | null; after: string | null }>;
}>;

export function historyCellPresentation(feedback: GridHistoryFeedback | undefined, sheet: SheetTabularProjection, address: CellAddress) {
  if (!feedback) return undefined;
  const identityAt = (rowIndex: number, columnIndex: number) => {
    const rowId = sheet.rows[rowIndex]; const columnId = sheet.columns[columnIndex];
    return rowId !== undefined && columnId !== undefined ? { rowId, columnId } : undefined;
  };
  const contains = (rowIndex: number, columnIndex: number) => {
    const target = identityAt(rowIndex, columnIndex);
    if (!target) return false;
    const key = cellIdentityKey(target);
    return feedback.rows?.has(target.rowId) || feedback.columns?.has(target.columnId) || feedback.cells?.has(key) || feedback.changes.has(key);
  };
  const { rowIndex, columnIndex } = address;
  if (!contains(rowIndex, columnIndex)) return undefined;
  const change = feedback.changes.get(cellIdentityKey(identityAt(rowIndex, columnIndex)!));
  const edges = [
    !contains(rowIndex - 1, columnIndex) ? 'sheet-grid-history-top' : '',
    !contains(rowIndex + 1, columnIndex) ? 'sheet-grid-history-bottom' : '',
    !contains(rowIndex, columnIndex - 1) ? 'sheet-grid-history-left' : '',
    !contains(rowIndex, columnIndex + 1) ? 'sheet-grid-history-right' : '',
  ].filter(Boolean).join(' ');
  return { identity: feedback.identity, edges, beforeDisplay: change?.beforeDisplay,
    transition: change ? change.before === null ? 'insertion' as const : change.after === null ? 'removal' as const : 'replacement' as const : undefined };
}
