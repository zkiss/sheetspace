import { cellKey } from '@workbook/core/address';
import { cellAddressOf, cellIdentityKey } from '@workbook/core/cellIdentity';
import type { SheetDocument } from '@workbook/core/model';
import { historyRevealTargets } from '@application/react/cellHistoryFeedback';
import type { ContentHistoryFeedback } from '@application/react/workbookControllerTypes';
import type { GridHistoryFeedback } from '@grid/gridHistoryFeedback';

export function historyFeedbackForSheet(feedback: ContentHistoryFeedback, sheetId: string): GridHistoryFeedback | undefined {
  const scope = feedback.scope?.sheetId === sheetId ? feedback.scope : undefined;
  const before = new Map(feedback.before.filter((cell) => cell.sheetId === sheetId).map((cell) => [cellIdentityKey(cell), cell]));
  const changes = new Map(feedback.after.filter((cell) => cell.sheetId === sheetId).map((cell) => {
    const prior = before.get(cellIdentityKey(cell));
    return [cellIdentityKey(cell), { before: prior?.raw ?? null, beforeDisplay: prior?.display ?? null, after: cell.raw }] as const;
  }));
  if (!scope && !changes.size) return undefined;
  return { identity: feedback.identity, rows: scope?.rows, columns: scope?.columns, cells: scope?.cells, changes };
}

export function historyRevealCellKey(feedback: ContentHistoryFeedback, sheet: SheetDocument) {
  const target = historyRevealTargets(feedback).find((cell) => cell.sheetId === sheet.id);
  const address = target && cellAddressOf(sheet.content, target);
  return address && cellKey(address);
}
