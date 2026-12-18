import { retainSortingColumns } from '@workbook/core/sorting';
import { cellIdentityFromKey } from '@workbook/core/cellIdentity';
import type { Workbook } from '@workbook/core/model';

export function deleteColumn(workbook: Workbook, sheetId: string, columnId: string) {
  return deleteColumns(workbook, sheetId, [columnId]);
}

export function deleteColumns(workbook: Workbook, sheetId: string, columnIds: readonly string[]) {
  const sheet = workbook.documents[sheetId];
  if (!sheet || !columnIds.length || columnIds.some((id) => !sheet.content.columns.includes(id))) return { ok: false, reason: 'unknown-column' } as const;
  if (sheet.modelId) return { ok: false, reason: 'bound-sheet-structure' } as const;
  const deleted = new Set(columnIds);
  const columns = sheet.content.columns.filter((id) => !deleted.has(id));
  const withoutColumn = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([id]) => !deleted.has(id)));
  const withoutColumnCells = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([key]) => !deleted.has(cellIdentityFromKey(key)?.columnId ?? '')));
  const formats = sheet.presentation.formatOverrides;
  const next = {
    ...sheet,
    sorting: retainSortingColumns(sheet, columns),
    columnNames: sheet.columnNames && withoutColumn(sheet.columnNames),
    content: { ...sheet.content, columns, cells: withoutColumnCells(sheet.content.cells) },
    presentation: {
      ...sheet.presentation,
      columnWidths: withoutColumn(sheet.presentation.columnWidths),
      ...(formats ? { formatOverrides: { ...formats, columns: withoutColumn(formats.columns), cells: withoutColumnCells(formats.cells) } } : {}),
    },
  };
  return { ok: true, value: { ...workbook, documents: { ...workbook.documents, [sheetId]: next } } } as const;
}
