import type { SheetId, Workbook } from '@workbook/core/model';
import type { WorkbookSnapshotContext, WorkbookTransaction, WorkbookTransactionContext, WorkbookTransactionCoordinator } from '@application/core/workbookTransaction';
import type { WorkbookOperationId } from '@application/core/userActions';

export type MissingSheetSource = {
  savedOperationId?: WorkbookOperationId;
  axisOperationId?: string;
};

type MissingSheetListener = (sheetId: SheetId, source: MissingSheetSource) => void;

/** Shared backend-authoritative sheet lifecycle and revision state for all persistence queues. */
export class WorkbookPersistenceCoordinator implements WorkbookTransactionCoordinator {
  private readonly writeTails = new Map<SheetId, Promise<void>>();
  private readonly revisions = new Map<SheetId, number>();
  private readonly missingSheetIds = new Set<SheetId>();
  private readonly missingSheetListeners = new Set<MissingSheetListener>();
  private workbookTail?: Promise<void>;
  private replayPending = false;

  beginRecordReplay() {
    if (this.replayPending) throw new Error('Record replay is already pending.');
    this.replayPending = true;
    return () => { this.replayPending = false; };
  }

  async transactWorkbook<T>(context: WorkbookTransactionContext, request: (transaction: WorkbookTransaction) => Promise<T>): Promise<T> {
    if (context.waitForPredecessors) await context.waitForPredecessors();
    return this.serializeWorkbook(async () => {
      const adopt = (workbook: Workbook) => this.adoptWorkbookSnapshot(workbook, context);
      const capture = async () => {
        const workbook = await context.loadWorkbook();
        adopt(workbook);
        return workbook;
      };
      return request({
        capture,
        adopt,
        dispatch: (send, onReconciledRejection) => send().catch((error: unknown) => {
          if (!context.recover) throw error;
          return context.recover(error, async () => {
            await capture();
            onReconciledRejection?.();
          });
        }),
      });
    });
  }

  private adoptWorkbookSnapshot(workbook: Workbook, context: WorkbookSnapshotContext) {
    const current = context.currentWorkbook();
    if (!workbook?.manifest || !workbook.documents || workbook.manifest.revision < current.manifest.revision || Object.values(workbook.documents).some((sheet) =>
      sheet.revision < Math.max(this.revision(sheet.id) ?? 0, current.documents[sheet.id]?.revision ?? 0))) {
      throw new Error('Could not load the latest workbook. Try again.');
    }
    const removed = current.manifest.sheetIds.filter((id) => !workbook.documents[id]);
    this.recordSnapshot(Object.values(workbook.documents).map(({ id, revision }) => ({ sheetId: id, revision })), removed);
    removed.forEach((id) => this.confirmSheetMissing(id));
    context.reconcile(sameWorkbookSnapshot(current, workbook) ? current : workbook);
  }

  async serializeWorkbook<T>(request: () => Promise<T>): Promise<T> {
    const predecessors = [...this.writeTails.values(), ...(this.workbookTail ? [this.workbookTail] : [])];
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    this.workbookTail = tail;
    await Promise.all(predecessors);
    try { return await request(); }
    finally { release(); if (this.workbookTail === tail) this.workbookTail = undefined; }
  }

  /** Reserve all affected sheets together; requests read revisions only after their predecessors finish. */
  async serialize<T>(sheetIds: readonly SheetId[], request: () => Promise<T>): Promise<T> {
    const ids = [...new Set(sheetIds)];
    const predecessors = [...(this.workbookTail ? [this.workbookTail] : []), ...ids.flatMap((id) => { const tail = this.writeTails.get(id); return tail ? [tail] : []; })];
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    ids.forEach((id) => this.writeTails.set(id, tail));
    if (predecessors.length > 0) await Promise.all(predecessors);
    try { return await request(); }
    finally {
      release();
      ids.forEach((id) => { if (this.writeTails.get(id) === tail) this.writeTails.delete(id); });
    }
  }

  revision(sheetId: SheetId) {
    return this.revisions.get(sheetId);
  }

  seedRevision(sheetId: SheetId, revision: number) {
    if (!this.revisions.has(sheetId) && !this.missingSheetIds.has(sheetId)) this.revisions.set(sheetId, revision);
  }

  recordRevision(sheetId: SheetId, revision: number) {
    const recorded = Math.max(this.revisions.get(sheetId) ?? revision, revision);
    this.revisions.set(sheetId, recorded);
    return recorded;
  }

  recordRevisions(revisions: readonly { sheetId: SheetId; revision: number }[]) {
    return revisions.map(({ sheetId, revision }) => ({
      sheetId,
      revision: this.recordRevision(sheetId, revision),
    }));
  }

  isSheetMissing(sheetId: SheetId) {
    return this.missingSheetIds.has(sheetId);
  }

  recordSnapshot(revisions: readonly { sheetId: SheetId; revision: number }[], removed: readonly SheetId[]) {
    removed.forEach((id) => { this.revisions.delete(id); this.missingSheetIds.add(id); });
    revisions.forEach(({ sheetId, revision }) => {
      this.missingSheetIds.delete(sheetId);
      this.revisions.set(sheetId, revision);
    });
    return revisions;
  }

  subscribeToMissingSheets(listener: MissingSheetListener) {
    this.missingSheetListeners.add(listener);
    return () => {
      this.missingSheetListeners.delete(listener);
    };
  }

  confirmSheetMissing(sheetId: SheetId, source: MissingSheetSource = {}) {
    this.missingSheetIds.add(sheetId);
    for (const listener of this.missingSheetListeners) listener(sheetId, source);
  }
}

function sameWorkbookSnapshot(current: Workbook, incoming: Workbook) {
  return current === incoming || (
    current.manifest.revision === incoming.manifest.revision &&
    current.manifest.sheetIds.length === incoming.manifest.sheetIds.length &&
    Object.values(incoming.documents).every((sheet) => current.documents[sheet.id]?.revision === sheet.revision) &&
    JSON.stringify(current) === JSON.stringify(incoming)
  );
}
