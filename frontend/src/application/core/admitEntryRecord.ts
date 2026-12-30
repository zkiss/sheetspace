import type { EntrySubmission } from './modelEntrySession';
import type { RecordAdmissionRequest, RecordAdmissionResult } from './recordAdmission';
import { applyRecordReceipt } from './scopedRecord';
import { MutationRejected, withCurrentSheetRevisions, type WorkbookTransactionContext, type WorkbookTransactionCoordinator } from './workbookTransaction';
import { captureLocalRecord } from './localRecordReplay';

/** The caller holds a workbook mutation fence while the request settles. */
export async function admitEntryRecord(options: WorkbookTransactionContext & {
  sheetId: string;
  submission: EntrySubmission;
  coordinator: WorkbookTransactionCoordinator;
  prepare?: (before: ReturnType<WorkbookTransactionContext['currentWorkbook']>) => RecordAdmissionRequest['rowOrders'];
  admit: (sheetId: string, request: RecordAdmissionRequest) => Promise<RecordAdmissionResult>;
}) {
  const { sheetId, submission, coordinator } = options;
  return coordinator.serializeWorkbook(async () => {
    const before = withCurrentSheetRevisions(options.currentWorkbook(), coordinator);
    const sheet = before.documents[sheetId];
    if (!sheet) throw new MutationRejected('The sheet is no longer available.');
    const request = { rowId: submission.rowId, values: submission.values, revision: sheet.revision, before, rowOrders: options.prepare?.(before) ?? [] };
    const saved = await options.admit(sheetId, request);
    if (!saved.receipt || saved.rowId !== saved.receipt.rowId || saved.rowId.toLowerCase() !== request.rowId.toLowerCase()) throw new Error('The saved record response did not match the submission.');
    const latest = withCurrentSheetRevisions(options.currentWorkbook(), coordinator);
    const workbook = applyRecordReceipt(latest, sheetId, request.rowId, request.rowOrders, saved.receipt, true, request.values);
    options.coordinator.recordRevisions(saved.receipt.sheets);
    const delta = captureLocalRecord(before, workbook, sheetId, saved.rowId);
    options.reconcile(workbook);
    return { rowId: saved.rowId, sheet: workbook.documents[sheetId], delta };
  });
}
