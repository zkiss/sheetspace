import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { deleteRow } from './deleteRow';
import type { RecordDeletionRequest, RecordDeletionResult } from './recordReplay';
import { applyRecordReceipt } from './scopedRecord';
import { settleSortingIfNeeded } from './settleSorting';
import { MutationRejected, withCurrentSheetRevisions, type WorkbookTransactionContext, type WorkbookTransactionCoordinator } from './workbookTransaction';
import { captureLocalRecord } from './localRecordReplay';

export type RecordDeletionOptions = WorkbookTransactionContext & {
  coordinator: WorkbookTransactionCoordinator;
  calculator: FormulaCalculation;
  deleteRecord: (sheetId: string, rowId: string, request: RecordDeletionRequest) => Promise<RecordDeletionResult>;
};

export async function deleteEntryRecord(sheetId: string, rowId: string, options: RecordDeletionOptions) {
  return options.coordinator.serializeWorkbook(async () => {
    const before = withCurrentSheetRevisions(options.currentWorkbook(), options.coordinator);
    const sheet = before.documents[sheetId];
    if (!sheet?.modelId || !before.dataModels?.[sheet.modelId]) throw new MutationRejected('The record is no longer available.');
    const candidate = deleteRow(before, sheetId, rowId);
    if (!candidate.ok) throw new MutationRejected('The record is no longer available.');
    const orders = settleSortingIfNeeded(candidate.value, options.calculator, { kind: 'structure' }).orders.map(({ sheetId, after }) => ({ sheetId, order: after }));
    const saved = await options.deleteRecord(sheetId, rowId, { before, rowOrders: orders });
    if (!saved.receipt || saved.rowId !== saved.receipt.rowId || saved.rowId.toLowerCase() !== rowId.toLowerCase()) throw new Error('The deletion response did not match the operation.');
    const latest = withCurrentSheetRevisions(options.currentWorkbook(), options.coordinator);
    const workbook = applyRecordReceipt(latest, sheetId, rowId, orders, saved.receipt, false);
    options.coordinator.recordRevisions(saved.receipt.sheets);
    const delta = captureLocalRecord(before, workbook, sheetId, rowId);
    options.reconcile(workbook);
    return { ...saved, workbook, delta };
  });
}
