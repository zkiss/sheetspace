import type { Workbook } from '@workbook/core/model';

/** A local rejection before any request was sent; it does not invalidate later saves. */
export class MutationRejected extends Error {}

export type WorkbookSnapshotContext = {
  currentWorkbook: () => Workbook;
  loadWorkbook: () => Promise<Workbook>;
  reconcile: (workbook: Workbook) => void;
};

export type WorkbookTransactionContext = WorkbookSnapshotContext;

export type WorkbookTransaction = {
  capture: () => Promise<Workbook>;
  adopt: (workbook: Workbook) => void;
  dispatch<T>(request: () => Promise<T>): Promise<T>;
};

export type WorkbookTransactionCoordinator = {
  revision(sheetId: string): number | undefined;
  currentMembershipRevision(): number | undefined;
  adoptWorkbookSnapshot(workbook: Workbook, context: WorkbookSnapshotContext): void;
  recordRevisions(revisions: readonly { sheetId: string; revision: number }[]): readonly { sheetId: string; revision: number }[];
  serializeWorkbook<T>(request: () => Promise<T>): Promise<T>;
  transactWorkbook<T>(context: WorkbookTransactionContext, request: (transaction: WorkbookTransaction) => Promise<T>): Promise<T>;
};

export function withCurrentSheetRevisions(workbook: Workbook, coordinator: WorkbookTransactionCoordinator): Workbook {
  return { ...workbook, manifest: { ...workbook.manifest, revision: Math.max(workbook.manifest.revision, coordinator.currentMembershipRevision() ?? workbook.manifest.revision) }, documents: Object.fromEntries(Object.entries(workbook.documents).map(([id, sheet]) =>
    [id, { ...sheet, revision: Math.max(sheet.revision, coordinator.revision(id) ?? sheet.revision) }])) };
}
