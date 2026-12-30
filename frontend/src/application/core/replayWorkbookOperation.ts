import type { Workbook } from '@workbook/core/model';
import { applyWorkbookOperation, type WorkbookOperationInverse, type WorkbookOperationResult } from './userActions';
import { equal } from './structuralEquality';

export function replayWorkbookOperation(workbook: Workbook, expected: WorkbookOperationInverse, target: WorkbookOperationInverse): WorkbookOperationResult {
  if (target.kind === 'change-sheet-z-order') {
    if (expected.kind !== target.kind || expected.updates.some(({ sheetId, zIndex }) => workbook.documents[sheetId]?.frame.zIndex !== zIndex)) return { ok: false, reason: 'unknown-sheet' };
    const documents = { ...workbook.documents };
    for (const { sheetId, zIndex } of target.updates) {
      const sheet = documents[sheetId];
      if (!sheet) return { ok: false, reason: 'unknown-sheet' };
      documents[sheetId] = { ...sheet, frame: { ...sheet.frame, zIndex } };
    }
    return { ok: true, value: { nextWorkbook: { ...workbook, documents }, changed: true, calculationImpact: { kind: 'none' },
      persistence: { kind: 'update-sheet-z-order', updates: target.updates }, affected: { sheetIds: target.updates.map(({ sheetId }) => sheetId), cells: [] }, inverse: expected } };
  }
  const result = applyWorkbookOperation(workbook, { ...target, operationId: '' });
  return result.ok && !equal(result.value.inverse, expected) ? { ok: false, reason: 'invalid-cell' } : result;
}
