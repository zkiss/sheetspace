import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { sheetsInOrder } from '@workbook/read/queries';
import { settleSorting } from './settleSorting';
import type { RowId, SheetId, Workbook } from '@workbook/core/model';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { instantiateModelFormula } from '@workbook/formula/modelTemplate';

/**
 * Mirrors the derived contents that the backend materializes for an appended row.
 *
 * The append route owns that calculation and persists it, so the frontend only reflects
 * the derived instance locally. A protected write is never sent on the ordinary route,
 * and a property without a persisted template keeps its cell untouched.
 */
export function materializeAppendedModelRow(workbook: Workbook, sheetId: SheetId, rowId: RowId): Workbook {
  const sheet = workbook.documents[sheetId];
  const model = sheet?.modelId === undefined ? undefined : workbook.dataModels?.[sheet.modelId];
  const templates = sheet?.modelFormulaBindings;
  if (!sheet || !model || !templates) return workbook;
  const rowIndex = sheet.content.rows.indexOf(rowId);
  if (rowIndex < 0) return workbook;
  const cells = { ...sheet.content.cells };
  let changed = false;
  for (const property of model.columns) {
    if (property.kind !== 'calculated') continue;
    const columnId = sheet.modelColumnBindings?.[property.id];
    const template = templates[property.id];
    if (!columnId || !template || !sheet.content.columns.includes(columnId)) continue;
    const key = cellIdentityKey({ rowId, columnId });
    const raw = instantiateModelFormula(template, workbook, rowIndex, property.formula, sheetId);
    if (cells[key] === raw) continue;
    cells[key] = raw;
    changed = true;
  }
  if (!changed) return workbook;
  return { ...workbook, documents: { ...workbook.documents, [sheetId]: { ...sheet, content: { ...sheet.content, cells } } } };
}

export function appendModelEntry(workbook: Workbook, sheetId: SheetId, modelId: string, rowId: RowId, values: Readonly<Record<string, string>>): Workbook {
  const sheet = workbook.documents[sheetId];
  if (!sheet || sheet.modelId !== modelId) throw new Error('The sheet is no longer available.');
  const cells = { ...sheet.content.cells };
  for (const [propertyId, value] of Object.entries(values)) {
    const columnId = sheet.modelColumnBindings?.[propertyId];
    if (!columnId || !sheet.content.columns.includes(columnId)) throw new Error('The model bindings changed.');
    if (value !== '') cells[cellIdentityKey({ rowId, columnId })] = value;
  }
  const nextSheet = { ...sheet, content: { ...sheet.content, rows: [...sheet.content.rows, rowId], cells } };
  return materializeAppendedModelRow({ ...workbook, documents: { ...workbook.documents, [sheetId]: nextSheet } }, sheetId, rowId);
}

export function appendAndSortModelEntry(workbook: Workbook, sheetId: SheetId, modelId: string, rowId: RowId, values: Readonly<Record<string, string>>, calculation: FormulaCalculation) {
  const candidate = appendModelEntry(workbook, sheetId, modelId, rowId, values);
  return sheetsInOrder(candidate).some((sheet) => sheet.sorting?.length)
    ? settleSorting(candidate, calculation, { kind: 'structure' })
    : { workbook: candidate, orders: [] };
}
