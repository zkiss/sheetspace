import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { deleteRow } from './deleteRow';
import type { RecordDeletionRequest, RecordDeletionResult } from './recordReplay';
import { settleSortingIfNeeded } from './settleSorting';
import type { WorkbookTransactionContext, WorkbookTransactionCoordinator } from './workbookTransaction';
import { captureLocalRecord } from './localRecordReplay';

export type RecordDeletionOptions = WorkbookTransactionContext & {
  coordinator: WorkbookTransactionCoordinator;
  waitForPredecessors: () => Promise<void>;
  calculator: FormulaCalculation;
  deleteRecord: (sheetId: string, rowId: string, request: RecordDeletionRequest) => Promise<RecordDeletionResult>;
};

export function deleteEntryRecord(sheetId: string, rowId: string, options: RecordDeletionOptions) {
  return options.coordinator.transactWorkbook(options, async ({ capture, adopt, dispatch }) => {
    const before = await capture();
    const sheet = before.documents[sheetId];
    if (!sheet?.modelId || !before.dataModels?.[sheet.modelId]) throw new Error('The record is no longer available.');
    const candidate = deleteRow(before, sheetId, rowId);
    if (!candidate.ok) throw new Error('The record is no longer available.');
    const orders = settleSortingIfNeeded(candidate.value, options.calculator, { kind: 'structure' }).orders;
    const result = await dispatch(async () => {
      const saved = await options.deleteRecord(sheetId, rowId, { before, rowOrders: orders.map(({ sheetId, after }) => ({ sheetId, order: after })) });
      if (saved.rowId.toLowerCase() !== rowId.toLowerCase() || !saved.workbook.documents[sheetId] ||
        saved.workbook.documents[sheetId].content.rows.includes(rowId)) throw new Error('The deletion response did not match the operation.');
      return saved;
    });
    const delta = captureLocalRecord(before, result.workbook, sheetId, rowId);
    adopt(result.workbook);
    return { ...result, delta };
  });
}
