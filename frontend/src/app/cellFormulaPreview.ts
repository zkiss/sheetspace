import { prepareCellEdit } from '@application/core/cellInputPreparation';
import { evaluateStoredCell } from '@calculation/formulaEvaluator';
import { displayFormulaValue, type FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import type { CellTarget } from '@grid/cellInteractionContracts';
import { cellKey } from '@workbook/core/address';
import { cellAddressOf, cellIdentityKey } from '@workbook/core/cellIdentity';
import type { Workbook } from '@workbook/core/model';
import { emptySheetFormatOverrides, resolveNumberFormat } from '@workbook/core/numberFormat';
import { calculationProjection } from '@workbook/read/calculationProjection';

export function cellFormulaPreview(workbook: Workbook, target: CellTarget, draft: string, results: FormulaEvaluationSnapshot): string {
  const sheet = workbook.documents[target.sheetId];
  const address = sheet && cellAddressOf(sheet.content, target.cell);
  if (!sheet || !address) return '#REF!';
  const key = cellIdentityKey(target.cell);
  const original = sheet.content.cells[key];
  const prepared = prepareCellEdit(draft, workbook, sheet.id, original);
  if (!prepared.ok) return '#VALUE!';
  const raw = prepared.raw;
  const format = resolveNumberFormat(sheet.presentation.formatOverrides ?? emptySheetFormatOverrides(), target.cell);
  const current = results[sheet.id]?.[cellKey(address)];
  if (raw === original && current) return displayFormulaValue(current, format).display;

  // Override the cell in a private projection so self-references see the draft,
  // not the saved contents. Never send this snapshot to a controller or store.
  const projection = calculationProjection(workbook);
  const draftProjection = {
    ...projection,
    sheets: projection.sheets.map((entry) => entry.id === sheet.id
      ? { ...entry, cells: { ...entry.cells, [key]: raw } }
      : entry),
  };
  return displayFormulaValue(evaluateStoredCell(draftProjection, workbook, sheet.id, target.cell), format).display;
}
