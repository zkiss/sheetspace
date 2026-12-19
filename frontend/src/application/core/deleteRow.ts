import { cellIdentityFromKey } from '@workbook/core/cellIdentity';
import type { Workbook } from '@workbook/core/model';

export function deleteRow(workbook: Workbook, sheetId: string, rowId: string) {
  return removeRows(workbook, sheetId, [rowId], false);
}

export function deleteRows(workbook: Workbook, sheetId: string, rowIds: readonly string[]) {
  return removeRows(workbook, sheetId, rowIds, true);
}

function removeRows(workbook: Workbook, sheetId: string, rowIds: readonly string[], unboundOnly: boolean) {
  const sheet = workbook.documents[sheetId];
  if (!sheet || !rowIds.length || rowIds.some((id) => !sheet.content.rows.includes(id))) return { ok: false, reason: 'unknown-row' } as const;
  if (unboundOnly && sheet.modelId) return { ok: false, reason: 'bound-sheet-structure' } as const;
  const deleted = new Set(rowIds);
  const withoutRow = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([id]) => !deleted.has(id)));
  const withoutRowCells = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([key]) => !deleted.has(cellIdentityFromKey(key)?.rowId ?? '')));
  const formats = sheet.presentation.formatOverrides;
  const next = {
    ...sheet,
    content: { ...sheet.content, rows: sheet.content.rows.filter((id) => !deleted.has(id)), cells: withoutRowCells(sheet.content.cells) },
    presentation: {
      ...sheet.presentation,
      rowHeights: withoutRow(sheet.presentation.rowHeights),
      ...(formats ? { formatOverrides: { ...formats, rows: withoutRow(formats.rows), cells: withoutRowCells(formats.cells) } } : {}),
    },
  };
  return { ok: true, value: { ...workbook, documents: { ...workbook.documents, [sheetId]: next } } } as const;
}
