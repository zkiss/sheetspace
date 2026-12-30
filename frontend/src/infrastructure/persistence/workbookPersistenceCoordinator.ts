import type { SheetId, Workbook } from '@workbook/core/model';
import { MutationRejected, type WorkbookSnapshotContext, type WorkbookTransaction, type WorkbookTransactionContext, type WorkbookTransactionCoordinator } from '@application/core/workbookTransaction';
import type { WorkbookOperationId } from '@application/core/userActions';

export type MissingSheetSource = {
  savedOperationId?: WorkbookOperationId;
  axisOperationId?: string;
};

export class PreviousSaveFailed extends Error {
  constructor() { super('A previous save failed. Reload the workbook before continuing.'); }
}

type MissingSheetListener = (sheetId: SheetId, source: MissingSheetSource) => void;

/** Shared backend-authoritative sheet lifecycle and revision state for all persistence queues. */
export class WorkbookPersistenceCoordinator implements WorkbookTransactionCoordinator {
  private tail: Promise<void> = Promise.resolve();
  private generation = 0;
  private failed = false;
  private insideSubmission = false;
  private recovery?: WorkbookSnapshotContext;
  private failedSnapshot?: Workbook;
  private readonly revisions = new Map<SheetId, number>();
  private membershipRevision?: number;
  private readonly missingSheetIds = new Set<SheetId>();
  private readonly missingSheetListeners = new Set<MissingSheetListener>();
  async transactWorkbook<T>(context: WorkbookTransactionContext, request: (transaction: WorkbookTransaction) => Promise<T>): Promise<T> {
    return this.schedule(async () => {
      const adopt = (workbook: Workbook) => this.adoptWorkbookSnapshot(workbook, context);
      const capture = async () => {
        const workbook = await context.loadWorkbook();
        adopt(workbook);
        return workbook;
      };
      return request({
        capture,
        adopt,
        dispatch: (send) => send(),
      });
    }, true);
  }

  adoptWorkbookSnapshot(workbook: Workbook, context: WorkbookSnapshotContext) {
    const current = context.currentWorkbook();
    if (!workbook?.manifest || !workbook.documents || workbook.manifest.revision < current.manifest.revision || Object.values(workbook.documents).some((sheet) =>
      sheet.revision < Math.max(this.revision(sheet.id) ?? 0, current.documents[sheet.id]?.revision ?? 0))) {
      throw new Error('Could not load the latest workbook. Try again.');
    }
    const removed = current.manifest.sheetIds.filter((id) => !workbook.documents[id]);
    this.failed = false;
    this.generation++;
    this.membershipRevision = workbook.manifest.revision;
    this.recordSnapshot(Object.values(workbook.documents).map(({ id, revision }) => ({ sheetId: id, revision })), removed);
    removed.forEach((id) => this.confirmSheetMissing(id));
    context.reconcile(sameWorkbookSnapshot(current, workbook) ? current : workbook);
  }

  setRecovery(context: WorkbookSnapshotContext) { this.recovery = context; }
  recoveryFailed() { return this.failed; }
  beforeRecovery() { const snapshot = this.failedSnapshot; this.failedSnapshot = undefined; return snapshot; }

  /** Every mutation reserves its place immediately, while optimistic UI updates remain local. */
  serializeWorkbook<T>(request: () => Promise<T>, captureFailureSnapshot = false): Promise<T> {
    return this.schedule(request, false, captureFailureSnapshot);
  }

  serialize<T>(sheetIds: readonly SheetId[], request: () => Promise<T>, captureFailureSnapshot = false): Promise<T> {
    void sheetIds;
    return this.schedule(request, false, captureFailureSnapshot);
  }

  /** A mutation already holding the FIFO slot may submit its aggregate transport in that slot. */
  submitInCurrentSlot<T>(submit: () => T): T {
    this.insideSubmission = true;
    try { return submit(); }
    finally { this.insideSubmission = false; }
  }

  private schedule<T>(request: () => Promise<T>, recovery = false, captureFailureSnapshot = false): Promise<T> {
    if (this.insideSubmission) return request();
    const generation = this.generation;
    const result = this.tail.then(async () => {
      if (!recovery && (this.failed || generation !== this.generation)) {
        throw new PreviousSaveFailed();
      }
      try {
        return await request();
      } catch (error) {
        if (error instanceof MutationRejected) throw error;
        // Recovery within the request may already have adopted a fresh snapshot.
        if (generation === this.generation) {
          this.failed = true;
          this.generation++;
          if (this.recovery && !recovery) {
            this.failedSnapshot = captureFailureSnapshot ? this.recovery.currentWorkbook() : undefined;
            try { this.adoptWorkbookSnapshot(await this.recovery.loadWorkbook(), this.recovery); }
            catch { throw new Error('Could not save or reload the workbook. Reload before continuing.'); }
          }
        }
        throw error;
      }
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  seedMembershipRevision(revision: number) { if (this.membershipRevision === undefined) this.membershipRevision = revision; }
  currentMembershipRevision() { return this.membershipRevision; }
  recordMembershipRevision(revision: number) { this.membershipRevision = Math.max(this.membershipRevision ?? revision, revision); }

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
