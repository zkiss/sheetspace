import type { AffectedWorkbookEntities, CellPersistenceWrite } from '@application/core/userActions';
import { displayCellText, type FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { cellKey } from '@workbook/core/address';
import { cellAddressOf, cellIdentityFromKey } from '@workbook/core/cellIdentity';
import { decodeCellTextLiteral } from '@workbook/core/cellLiteral';
import { emptySheetFormatOverrides, resolveNumberFormat } from '@workbook/core/numberFormat';
import { findSheetById } from '@workbook/read/queries';
import type { AppearanceWrite, SheetDocument, Workbook } from '@workbook/core/model';
import type { ContentHistoryFeedback, ContentHistoryCellSnapshot, HistoryCellTarget } from './workbookControllerTypes';

export function cellHistoryFeedback(identity: string, writes: readonly CellPersistenceWrite[], affected: AffectedWorkbookEntities,
  before: Workbook, formulaResults: FormulaEvaluationSnapshot): ContentHistoryFeedback {
  return Object.freeze({ identity, affected: contentHistoryAffectedSnapshot(affected),
    before: contentHistorySnapshot(writes, 'beforeRaw', before, formulaResults),
    after: contentHistorySnapshot(writes, 'afterRaw'),
  });
}

/** Snapshot replay may reorder axes as well as change cells. Compare durable, sparse content, not addresses or the entire grid. */
export function snapshotCellHistoryFeedback(before: Workbook, after: Workbook, formulaResults: FormulaEvaluationSnapshot) {
  const writes: CellPersistenceWrite[] = [];
  for (const [sheetId, sheet] of Object.entries(after.documents)) {
    const prior = before.documents[sheetId];
    if (!prior || prior.content.cells === sheet.content.cells) continue;
    const rows = new Set(sheet.content.rows); const columns = new Set(sheet.content.columns);
    for (const key of new Set([...Object.keys(prior.content.cells), ...Object.keys(sheet.content.cells)])) {
      const beforeRaw = prior.content.cells[key] ?? null; const afterRaw = sheet.content.cells[key] ?? null;
      if (beforeRaw === afterRaw) continue;
      const cell = cellIdentityFromKey(key);
      if (!cell || !rows.has(cell.rowId) || !columns.has(cell.columnId)) continue;
      writes.push({ sheetId, ...cell, beforeRaw, afterRaw });
    }
  }
  if (!writes.length) return undefined;
  const affected = { sheetIds: [...new Set(writes.map(({ sheetId }) => sheetId))], cells: writes.map(({ sheetId, rowId, columnId }) => ({ sheetId, cell: { rowId, columnId } })) };
  return cellHistoryFeedback(crypto.randomUUID(), writes, affected, before, formulaResults);
}

export function scopedHistoryFeedback(identity: string, sheet: SheetDocument, writes: readonly AppearanceWrite[]): ContentHistoryFeedback {
  const rows = new Set<string>(); const columns = new Set<string>(); const cells = new Set<string>();
  for (const write of writes) (write.scope === 'row' ? rows : write.scope === 'column' ? columns : cells).add(write.targetId);
  // Retain sparse targets; only one cell is needed to reveal the affected sheet.
  const first = writes[0]!;
  const anchor = first.scope === 'cell' ? cellIdentityFromKey(first.targetId) : {
    rowId: first.scope === 'row' ? first.targetId : sheet.content.rows[0],
    columnId: first.scope === 'column' ? first.targetId : sheet.content.columns[0],
  };
  const reveal = anchor?.rowId && anchor.columnId ? [{ sheetId: sheet.id, rowId: anchor.rowId, columnId: anchor.columnId }] : [];
  return { identity, affected: { sheetIds: [sheet.id], cells: [] }, before: [], after: [], reveal,
    scope: { sheetId: sheet.id, rows, columns, cells } };
}

export function historyRevealTargets(feedback: ContentHistoryFeedback): readonly HistoryCellTarget[] {
  return feedback.reveal ?? feedback.after;
}

function contentHistorySnapshot(
  writes: readonly CellPersistenceWrite[],
  raw: 'beforeRaw' | 'afterRaw',
  workbook?: Workbook,
  formulaResults?: FormulaEvaluationSnapshot,
): readonly ContentHistoryCellSnapshot[] {
  return Object.freeze(writes.map((write) => {
    const sheet = workbook && findSheetById(workbook, write.sheetId);
    const address = sheet && cellAddressOf(sheet.content, write);
    const value = write[raw];
    const ordinaryValue = value === null ? null : decodeCellTextLiteral(value) ?? value;
    return Object.freeze({
      sheetId: write.sheetId,
      rowId: write.rowId,
      columnId: write.columnId,
      raw: value,
      display: address && sheet ? displayCellText(value ?? undefined, formulaResults?.[write.sheetId]?.[cellKey(address)], resolveNumberFormat(sheet.presentation.formatOverrides ?? emptySheetFormatOverrides(), write)) : ordinaryValue,
    });
  }));
}

function contentHistoryAffectedSnapshot(affected: AffectedWorkbookEntities): AffectedWorkbookEntities {
  return Object.freeze({
    sheetIds: Object.freeze([...affected.sheetIds]),
    cells: Object.freeze(affected.cells.map(({ sheetId, cell }) => Object.freeze({
      sheetId,
      cell: Object.freeze({ ...cell }),
    }))),
  });
}
