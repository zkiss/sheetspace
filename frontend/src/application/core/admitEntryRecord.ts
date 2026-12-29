import type { Workbook } from '@workbook/core/model';
import type { EntrySubmission } from './modelEntrySession';
import type { RecordAdmissionRequest, RecordAdmissionResult } from './recordAdmission';
import type { WorkbookTransactionContext, WorkbookTransactionCoordinator } from './workbookTransaction';
import { captureLocalRecord } from './localRecordReplay';

/** The caller holds a workbook mutation fence through drain, capture, dispatch and adoption. */
export async function admitEntryRecord(options: WorkbookTransactionContext & {
  sheetId: string;
  submission: EntrySubmission;
  coordinator: WorkbookTransactionCoordinator;
  waitForPredecessors: () => Promise<void>;
  prepare?: (before: Workbook) => RecordAdmissionRequest['rowOrders'];
  admit: (sheetId: string, request: RecordAdmissionRequest) => Promise<RecordAdmissionResult>;
}) {
  const { sheetId, submission, coordinator } = options;
  return coordinator.transactWorkbook(options, async ({ capture, adopt, dispatch }) => {
    const before = await capture();
    const sheet = before.documents[sheetId];
    if (!sheet) throw new Error('The sheet is no longer available.');
    const request = { rowId: submission.rowId, values: submission.values, revision: sheet.revision, before, rowOrders: options.prepare?.(before) ?? [] };
    const result = await dispatch(async () => {
      const saved = await options.admit(sheetId, request);
      if (saved.rowId.toLowerCase() !== request.rowId.toLowerCase() || !saved.workbook.documents[sheetId]?.content.rows.includes(saved.rowId)) {
        throw new Error('The saved record response did not match the submission.');
      }
      return saved;
    });
    const delta = captureLocalRecord(before, result.workbook, sheetId, result.rowId);
    adopt(result.workbook);
    return { rowId: result.rowId, sheet: result.workbook.documents[sheetId], delta };
  });
}
