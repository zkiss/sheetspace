import { type SheetDocument, type SheetId } from '@workbook/core/model';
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

  async execute(entry: Pick<OutboxEntry, 'intent' | 'affectedSheetIds'> & Partial<Pick<OutboxEntry, 'operationId'>>): Promise<TransportResult> {
    const { intent, affectedSheetIds } = entry;
    try { return await this.coordinator.serialize(affectedSheetIds, () => this.executeKnownSheets(intent, affectedSheetIds)); }
    catch (failure) {
      if (isMissingSheet(failure) && affectedSheetIds.length === 1) return { kind: 'missing-sheet', sheetIds: [affectedSheetIds[0]] };
      throw failure;
    }
  }
  private async executeKnownSheets(intent: WorkbookPersistenceIntent, affectedSheetIds: readonly SheetId[]): Promise<TransportResult> {
    if (intent.kind === 'model-lifecycle') {
      if (intent.before.manifest.sheetIds.some((id) => this.coordinator.isSheetMissing(id))) return { kind: 'blocked', reason: 'Structural snapshot includes a missing sheet; reload required.' };
      return this.executeMutation(intent);
    }
    const missingSheetIds = affectedSheetIds.filter((sheetId) => this.coordinator.isSheetMissing(sheetId));
    if (missingSheetIds.length === 0) return this.executeMutation(intent);
    if (intent.kind !== 'update-sheet-z-order') return { kind: 'missing-sheet', sheetIds: missingSheetIds };
    const updates = intent.updates.filter(({ sheetId }) => !missingSheetIds.includes(sheetId));
    if (updates.length === 0) return { kind: 'missing-sheet', sheetIds: missingSheetIds };
    const result = await this.executeMutation({ kind: 'update-sheet-z-order', updates });
    if (result.kind === 'saved') return { ...result, missingSheetIds: [...missingSheetIds, ...result.missingSheetIds ?? []] };
    if (result.kind === 'missing-sheet') return { ...result, sheetIds: [...missingSheetIds, ...result.sheetIds] };
    return result;
  }

  private executeMutation(intent: WorkbookPersistenceIntent): Promise<TransportResult> {
    if (intent.kind === 'model-lifecycle') return this.requestLifecycle(intent);
    if (intent.kind === 'write-sorting') return this.writeSorting(intent);
    if (intent.kind === 'write-axis-order') return this.writeAxisOrder(intent);
    return this.request(intent);
  }
  private async writeSorting(intent: Extract<WorkbookPersistenceIntent, { kind: 'write-sorting' }>): Promise<TransportResult> {
    if (this.revision(intent.sheetId) === undefined) return { kind: 'blocked', reason: 'Missing revision for sorting.' };
    const matches = (sheet: SheetDocument, state: typeof intent.before) =>
      sheet.content.rows.length === state.rows.length && sheet.content.rows.every((id, index) => id === state.rows[index])
      && (sheet.sorting ?? []).length === state.sorting.length && (sheet.sorting ?? []).every((criterion, index) =>
        criterion.columnId === state.sorting[index].columnId && criterion.direction === state.sorting[index].direction);
    return this.writeGuardedSheetState(
      intent.sheetId, (sheet) => matches(sheet, intent.before),
      (revision) => this.method('writeSorting')(intent.sheetId, intent.after.sorting, intent.after.rows, revision),
      'Sorting differs from the expected prior state.',
    );
  }
  private async writeAxisOrder(intent: Extract<WorkbookPersistenceIntent, { kind: 'write-axis-order' }>): Promise<TransportResult> {
    if (this.revision(intent.sheetId) === undefined) return { kind: 'blocked', reason: 'Missing revision for an axis order.' };
    const matches = (sheet: SheetDocument, expected: readonly string[]) => {
      const order = intent.axis === 'row' ? sheet.content.rows : sheet.content.columns;
      return order.length === expected.length && order.every((id, index) => id === expected[index]);
    };
    return this.writeGuardedSheetState(
      intent.sheetId, (sheet) => matches(sheet, intent.before),
      (revision) => this.method('writeAxisOrder')(intent.sheetId, intent.axis, intent.after, revision),
      'Axis order differs from the expected prior order.',
    );
  }
  private async writeGuardedSheetState(
    sheetId: SheetId,
    matchesBefore: (sheet: SheetDocument) => boolean,
    write: (revision: number) => Promise<SheetDocument>,
    mismatch: string,
  ): Promise<TransportResult> {
    const sheet = await this.method('loadSheet')(sheetId);
    if (sheet.id !== sheetId || sheet.revision !== this.revision(sheetId) || !matchesBefore(sheet)) throw new Error(mismatch);
    const saved = await write(sheet.revision);
    return this.recordMany([{ sheetId: saved.id, revision: saved.revision }]);
  }
  private async requestLifecycle(intent: Extract<WorkbookPersistenceIntent, { kind: 'model-lifecycle' }>): Promise<TransportResult> {
    const receipt = await this.method('admitModelLifecycle')(intent.before, intent.after);
    if (!receipt || !validLifecycleWorkbook(receipt.workbook)) throw new Error('Invalid workbook mutation response.');
    const revisions = Object.values(receipt.workbook.documents).map(({ id, revision }) => ({ sheetId: id, revision }));
    const removed = intent.before.manifest.sheetIds.filter((id) => !receipt.workbook.manifest.sheetIds.includes(id));
    return { kind: 'saved', revisions: this.coordinator.recordSnapshot(revisions, removed), receipt };
  }
  private async request(intent: WorkbookPersistenceIntent): Promise<TransportResult> {
    if (intent.kind === 'write-sorting') throw new Error('Sorting requires guarded execution.');
    if (intent.kind === 'write-axis-order') throw new Error('Axis order requires guarded execution.');
    if (intent.kind === 'model-lifecycle') throw new Error('Model transitions require an operation ID.');
    if (intent.kind === 'write-axis-sizes') return this.record(await this.method('writeAxisSizes')(intent.sheetId, intent.writes, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'write-number-formats') return this.record(await this.method('writeNumberFormats')(intent.sheetId, intent.writes, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'write-cells') {
      const expectedRevisions = cellPatchSheetIds(intent).map((sheetId) => {
        const revision = this.revision(sheetId);
        return revision === undefined ? undefined : { sheetId, revision };
      });
      if (expectedRevisions.some((revision) => revision === undefined)) return { kind: 'blocked', reason: 'Missing revision for a cell patch.' };
      const response = await this.method('writeCells')(
        expectedRevisions as { sheetId: SheetId; revision: number }[],
        intent.writes.map(({ sheetId, rowId, columnId, afterRaw }) => ({ sheetId, rowId, columnId, raw: afterRaw ?? '' })),
      );
      return this.recordMany(response.sheets);
    }
    if (intent.kind === 'delete-sheet') { await this.method('deleteSheet')(intent.sheetId, { revision: this.revision(intent.sheetId) }); return { kind: 'saved', revisions: [] }; }
    if (intent.kind === 'rename-sheet') return this.record(await this.method('renameSheet')(intent.sheetId, intent.name, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'update-sheet-position') return this.record(await this.method('updateSheetPosition')(intent.sheetId, intent.position, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'update-sheet-frame-layout') return this.record(await this.method('updateSheetFrameLayout')(intent.sheetId, intent.position, intent.size, { revision: this.revision(intent.sheetId) }));
    if (intent.kind === 'update-sheet-visual-scale') return this.record(await this.method('updateSheetVisualScale')(intent.sheetId, intent.visualScale, { revision: this.revision(intent.sheetId) }));
    const updates = intent.updates.map((update) => { const expectedRevision = this.revision(update.sheetId); return expectedRevision === undefined ? undefined : { ...update, expectedRevision }; });
    if (updates.some((update) => update === undefined)) return { kind: 'blocked', reason: 'Missing revision for a z-order update.' };
    return this.recordMany((await this.method('updateSheetZOrder')(updates as { sheetId: SheetId; zIndex: number; expectedRevision: number }[])).sheets);
  }
  private record(response: { sheetId: SheetId; revision: number }) { return this.recordMany([response]); }
  private recordMany(revisions: readonly { sheetId: SheetId; revision: number }[]): TransportResult { return { kind: 'saved', revisions: this.coordinator.recordRevisions(revisions) }; }
  private method<K extends keyof WorkbookApi>(name: K): WorkbookApi[K] { return (this.api[name] ?? workbookApi[name]) as WorkbookApi[K]; }
}

function isMissingSheet(error: unknown) { return error instanceof WorkbookApiError && error.status === 404 && error.code === 'sheet-not-found'; }
type CellPatchIntent = Extract<WorkbookPersistenceIntent, { kind: 'write-cells' }>;
function cellPatchSheetIds(intent: CellPatchIntent) {
  return [...new Set(intent.writes.map(({ sheetId }) => sheetId))];
}
