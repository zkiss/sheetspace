import { type SheetId } from '@workbook/core/model';
import type { WorkbookPersistenceIntent } from '@application/core/userActions';
import { WorkbookApiError, workbookApi, type WorkbookApi } from './workbookApi';
import { type OutboxEntry, type PersistenceTransport, type TransportResult } from './workbookOutbox';
import { WorkbookPersistenceCoordinator } from './workbookPersistenceCoordinator';
import { validLifecycleWorkbook } from './lifecycleWorkbookValidation';

/** Concrete HTTP adapter for the framework-independent outbox state machine. */
export class WorkbookPersistenceTransport implements PersistenceTransport {
  constructor(
    private readonly api: Partial<WorkbookApi> = {},
    private readonly coordinator = new WorkbookPersistenceCoordinator(),
  ) {}
  revision(sheetId: SheetId) { return this.coordinator.revision(sheetId); }
  recordRevision(sheetId: SheetId, revision: number) { return this.coordinator.recordRevision(sheetId, revision); }

  async execute(entry: Pick<OutboxEntry, 'intent' | 'affectedSheetIds'> & Partial<Pick<OutboxEntry, 'operationId'>>, settle?: (result: TransportResult) => void, isObsolete?: () => boolean): Promise<TransportResult> {
    const { intent, affectedSheetIds } = entry;
    const execute = async () => {
      if (isObsolete?.()) return { kind: 'saved' as const, revisions: [] };
      let result: TransportResult;
      try { result = await this.executeKnownSheets(intent, affectedSheetIds); }
      catch (failure) {
        if (!isMissingSheet(failure) || affectedSheetIds.length !== 1) throw failure;
        result = { kind: 'missing-sheet', sheetIds: [affectedSheetIds[0]] };
      }
      settle?.(result);
      return result;
    };
    return intent.kind === 'delete-sheet'
      ? this.coordinator.serializeWorkbook(execute)
      : this.coordinator.serialize(affectedSheetIds, execute, intent.kind === 'model-lifecycle');
  }
  private async executeKnownSheets(intent: WorkbookPersistenceIntent, affectedSheetIds: readonly SheetId[]): Promise<TransportResult> {
    if (intent.kind === 'model-lifecycle') {
      if (intent.before.manifest.sheetIds.some((id) => this.coordinator.isSheetMissing(id))) throw new Error('Structural snapshot includes a missing sheet; reload required.');
      return this.executeMutation(intent);
    }
    const missingSheetIds = affectedSheetIds.filter((sheetId) => this.coordinator.isSheetMissing(sheetId));
    if (missingSheetIds.length === 0) return this.executeMutation(intent);
    if (intent.kind !== 'update-sheet-z-order') return { kind: 'missing-sheet', sheetIds: missingSheetIds };
    const updates = intent.updates.filter(({ sheetId }) => !missingSheetIds.includes(sheetId));
    if (updates.length === 0) return { kind: 'missing-sheet', sheetIds: missingSheetIds };
    const result = await this.executeMutation({ kind: 'update-sheet-z-order', updates });
    return { ...result, missingSheetIds };
  }

  private executeMutation(intent: WorkbookPersistenceIntent): Promise<SavedResult> {
    if (intent.kind === 'model-lifecycle' || intent.kind === 'delete-sheet') return this.requestLifecycle(intent);
    if (intent.kind === 'write-axis-order') return this.writeAxisOrder(intent);
    return this.request(intent);
  }
  private async writeAxisOrder(intent: Extract<WorkbookPersistenceIntent, { kind: 'write-axis-order' }>): Promise<SavedResult> {
    const revision = this.revision(intent.sheetId);
    if (revision === undefined) throw new Error('Missing revision for an axis order.');
    const saved = await this.method('writeAxisOrder')(intent.sheetId, intent.axis, intent.after, revision);
    if (!saved || saved.sheetId !== intent.sheetId || !Number.isSafeInteger(saved.revision) || (saved.revision < revision || saved.revision > revision + 1)) throw new Error('Invalid axis order response.');
    return this.record(saved);
  }
  private async requestLifecycle(intent: Extract<WorkbookPersistenceIntent, { kind: 'model-lifecycle' | 'delete-sheet' }>): Promise<SavedResult> {
    const before = { ...intent.before, manifest: { ...intent.before.manifest, revision: Math.max(intent.before.manifest.revision, this.coordinator.currentMembershipRevision() ?? intent.before.manifest.revision) }, documents: Object.fromEntries(Object.entries(intent.before.documents).map(([id, sheet]) =>
      [id, { ...sheet, revision: Math.max(sheet.revision, this.coordinator.revision(id) ?? sheet.revision) }])) };
    const receipt = await this.method('admitModelLifecycle')(before, intent.after);
    if (!receipt?.scope || !validLifecycleWorkbook(receipt.workbook)) throw new Error('Invalid workbook mutation response.');
    if (receipt.scope.membershipChanged) this.coordinator.recordMembershipRevision(receipt.workbook.manifest.revision);
    const ids = receipt.scope.changedSheets;
    const revisions = ids.map((id) => ({ sheetId: id, revision: receipt.workbook.documents[id].revision }));
    const removed = receipt.scope.deletedSheets;
    return { kind: 'saved', revisions: this.coordinator.recordSnapshot(revisions, removed), receipt };
  }
  private async request(intent: Exclude<WorkbookPersistenceIntent, { kind: 'write-axis-order' | 'model-lifecycle' | 'delete-sheet' }>): Promise<SavedResult> {
    if (intent.kind === 'write-axis-sizes') return this.record(await this.method('writeAxisSizes')(intent.sheetId, intent.writes, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'write-number-formats') return this.record(await this.method('writeNumberFormats')(intent.sheetId, intent.writes, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'write-cells') {
      const expectedRevisions = cellPatchSheetIds(intent).map((sheetId) => {
        const revision = this.revision(sheetId);
        return revision === undefined ? undefined : { sheetId, revision };
      });
      if (expectedRevisions.some((revision) => revision === undefined)) throw new Error('Missing revision for a cell patch.');
      const response = await this.method('writeCells')(
        expectedRevisions as { sheetId: SheetId; revision: number }[],
        intent.writes.map(({ sheetId, rowId, columnId, afterRaw }) => ({ sheetId, rowId, columnId, raw: afterRaw ?? '' })),
      );
      const ids = [...new Set(intent.writes.map(({ sheetId }) => sheetId))];
      if (!response || !Array.isArray(response.sheets) || response.sheets.length !== ids.length ||
        new Set(response.sheets.map(({ sheetId }) => sheetId)).size !== ids.length || response.sheets.some(({ sheetId, revision }) => {
          const expected = this.revision(sheetId);
          return !ids.includes(sheetId) || expected === undefined || !Number.isSafeInteger(revision) || revision < expected || revision > expected + 1;
        })) throw new Error('Invalid cell patch response.');
      return this.recordMany(response.sheets);
    }
    if (intent.kind === 'rename-sheet') return this.record(await this.method('renameSheet')(intent.sheetId, intent.name, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'update-sheet-position') return this.record(await this.method('updateSheetPosition')(intent.sheetId, intent.position, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'update-sheet-frame-layout') return this.record(await this.method('updateSheetFrameLayout')(intent.sheetId, intent.position, intent.size, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'update-sheet-visual-scale') return this.record(await this.method('updateSheetVisualScale')(intent.sheetId, intent.visualScale, { revision: this.revision(intent.sheetId) }, ...(intent.position ? [intent.position] as const : [])));
    const updates = intent.updates.map((update) => { const expectedRevision = this.revision(update.sheetId); return expectedRevision === undefined ? undefined : { ...update, expectedRevision }; });
    if (updates.some((update) => update === undefined)) throw new Error('Missing revision for a z-order update.');
    return this.recordMany((await this.method('updateSheetZOrder')(updates as { sheetId: SheetId; zIndex: number; expectedRevision: number }[])).sheets);
  }
  private record(response: { sheetId: SheetId; revision: number }) { return this.recordMany([response]); }
  private recordMany(revisions: readonly { sheetId: SheetId; revision: number }[]): SavedResult { return { kind: 'saved', revisions: this.coordinator.recordRevisions(revisions) }; }
  private method<K extends keyof WorkbookApi>(name: K): WorkbookApi[K] { return (this.api[name] ?? workbookApi[name]) as WorkbookApi[K]; }
}

type SavedResult = Extract<TransportResult, { kind: 'saved' }>;

function isMissingSheet(error: unknown) { return error instanceof WorkbookApiError && error.status === 404 && error.code === 'sheet-not-found'; }
type CellPatchIntent = Extract<WorkbookPersistenceIntent, { kind: 'write-cells' }>;
function cellPatchSheetIds(intent: CellPatchIntent) {
  return [...new Set(intent.writes.map(({ sheetId }) => sheetId))];
}
