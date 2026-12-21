import type { ContentHistory } from '@application/core/contentHistory';
import type { AppliedWorkbookOperation, WorkbookOperation } from '@application/core/userActions';

export type WorkbookOperationInput = WorkbookOperation extends infer Operation ? Operation extends unknown ? Omit<Operation, 'operationId'> : never : never;

export function recordActionHistory(history: ContentHistory, operation: WorkbookOperation, applied: AppliedWorkbookOperation): boolean {
  if (operation.kind === 'write-cells' && applied.persistence?.kind === 'write-cells') {
    history.record(applied.persistence.writes, applied.affected);
    return true;
  }
  if (applied.persistence?.kind === 'write-number-formats' && applied.inverse?.kind === 'write-number-formats') {
    history.recordFormatting({ sheetId: applied.persistence.sheetId, before: applied.inverse.writes, after: applied.persistence.writes });
    return true;
  }
  return false;
}
