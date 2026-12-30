import type { ContentHistory } from '@application/core/contentHistory';
import type { AppliedWorkbookOperation, WorkbookOperation } from '@application/core/userActions';

export type WorkbookOperationInput = WorkbookOperation extends infer Operation ? Operation extends unknown ? Omit<Operation, 'operationId'> : never : never;

export function recordActionHistory(history: ContentHistory, operation: WorkbookOperation, applied: AppliedWorkbookOperation): boolean {
  if (operation.kind === 'write-cells' && applied.persistence?.kind === 'write-cells') {
    history.record(applied.persistence.writes, applied.affected);
    return true;
  }
  if (applied.persistence?.kind === 'write-axis-sizes' && applied.inverse?.kind === 'write-axis-sizes') {
    history.recordAxisSize({ sheetId: applied.persistence.sheetId, before: applied.inverse.writes, after: applied.persistence.writes });
    return true;
  }
  if (applied.persistence?.kind === 'write-number-formats' && applied.inverse?.kind === 'write-number-formats') {
    history.recordFormatting({ sheetId: applied.persistence.sheetId, before: applied.inverse.writes, after: applied.persistence.writes });
    return true;
  }
  if (!applied.inverse) return false;
  const { operationId, ...forward } = operation;
  void operationId;
  if (forward.kind === 'change-sheet-z-order' && applied.persistence?.kind === 'update-sheet-z-order') {
    history.recordOperation({ before: applied.inverse, after: { kind: 'change-sheet-z-order', updates: applied.persistence.updates } }, applied.affected);
    return true;
  }
  if (forward.kind === 'rename-sheet' || forward.kind === 'move-sheet-frame' || forward.kind === 'resize-sheet-frame' || forward.kind === 'set-sheet-visual-scale') {
    history.recordOperation({ before: applied.inverse, after: forward }, applied.affected);
    return true;
  }
  return false;
}
