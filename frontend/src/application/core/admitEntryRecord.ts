import type { Workbook } from '@workbook/core/model';
import type { EntrySubmission } from './modelEntrySession';
import type { RecordAdmissionRequest, RecordAdmissionResult } from './recordAdmission';
import type { WorkbookTransactionContext, WorkbookTransactionCoordinator } from './workbookTransaction';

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
    if (!submission.request) {
      const before = await capture();
      const sheet = before.documents[sheetId];
      if (!sheet) throw new Error('The sheet is no longer available.');
      submission.request = structuredClone({ rowId: submission.rowId, values: submission.values, revision: sheet.revision, before, rowOrders: options.prepare?.(before) ?? [] });
    }
    const request = submission.request;
    const result = await dispatch(() => options.admit(sheetId, structuredClone(request)));
    if (result.rowId.toLowerCase() !== request.rowId.toLowerCase() || typeof result.alreadyCommitted !== 'boolean' ||
      (!result.alreadyCommitted && !result.workbook.documents[sheetId]?.content.rows.includes(result.rowId))) {
      throw new Error('The saved record response did not match the submission. Retry to confirm it.');
    }
    adopt(result.workbook);
    return { rowId: result.rowId, sheet: result.workbook.documents[sheetId] };
  });
}
