import { describe, expect, it, vi } from 'vitest';
import { deferred, scopedTestLifecycle } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { WorkbookOutbox } from './workbookOutbox';
import { WorkbookPersistenceTransport } from './workbookPersistenceTransport';
import { WorkbookPersistenceCoordinator } from './workbookPersistenceCoordinator';

function boundary(outbox: WorkbookOutbox) {
  const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
  outbox.enqueue('boundary', { kind: 'model-lifecycle', before: workbook, after: workbook });
  return workbook;
}

describe('structural persistence barriers', () => {
  it('associates a receipt with its operation and protects it from external mutation', async () => {
    const outbox = new WorkbookOutbox();
    const workbook = boundary(outbox);
    const receipt = { workbook };
    await outbox.executeNext({ execute: async () => ({ kind: 'saved', revisions: [], receipt }) });
    receipt.workbook.documents.one!.name = 'changed';
    const observed = outbox.inspect('boundary')!;
    expect(observed.receipt!.workbook.documents.one!.name).toBe('One');
    observed.receipt!.workbook.documents.one!.name = 'also changed';
    expect(outbox.inspect('boundary')!.receipt!.workbook.documents.one!.name).toBe('One');
  });
  it('reserves the union of created and removed sheet identities', () => {
    const outbox = new WorkbookOutbox();
    const before = workbookWithSheets([sheetDocument({ id: 'old', name: 'Old' })]);
    const after = workbookWithSheets([sheetDocument({ id: 'new', name: 'New' })]);
    const entry = outbox.enqueue('transition', { kind: 'model-lifecycle', before, after });
    expect(entry.affectedSheetIds).toEqual(['old', 'new']);
  });

  it('allows recreation after a snapshot removal and replaces the prior revision', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const original = workbookWithSheets([sheetDocument({ id: 'one', name: 'One', revision: 9 })]);
    const empty = workbookWithSheets([]);
    const recreated = workbookWithSheets([sheetDocument({ id: 'one', name: 'One', revision: 0 })]);
    const admitModelLifecycle = vi.fn(async (before, after) => scopedTestLifecycle(before, after));
    const transport = new WorkbookPersistenceTransport({ admitModelLifecycle }, coordinator);
    coordinator.recordRevision('one', 9);
    const outbox = new WorkbookOutbox();
    outbox.enqueue('undo', { kind: 'model-lifecycle', before: original, after: empty });
    await outbox.executeNext(transport);
    expect(coordinator.isSheetMissing('one')).toBe(true);
    const removed = outbox.inspect('undo')!.receipt!.workbook;
    outbox.enqueue('redo', { kind: 'model-lifecycle', before: removed, after: { ...recreated, manifest: { ...recreated.manifest, revision: removed.manifest.revision } } });
    await outbox.executeNext(transport);
    expect(outbox.inspect('redo')!.status).toBe('succeeded');
    expect(coordinator.isSheetMissing('one')).toBe(false);
    expect(coordinator.revision('one')).toBe(0);
    expect(admitModelLifecycle).toHaveBeenCalledTimes(2);
  });

  it('preserves pre-boundary writes and frame coalescing when a later deletion supersedes newer work', () => {
    const outbox = new WorkbookOutbox();
    outbox.enqueue('old-frame', { kind: 'update-sheet-position', sheetId: 'one', position: { x: 1, y: 2 } });
    outbox.enqueue('old-cell', { kind: 'write-cells', writes: [{ sheetId: 'one', rowId: 'row', columnId: 'column', beforeRaw: null, afterRaw: '3' }] });
    boundary(outbox);
    outbox.enqueue('new-frame', { kind: 'update-sheet-position', sheetId: 'one', position: { x: 3, y: 4 } });
    outbox.supersedeSheetOperations('one');

    expect(outbox.inspect('old-frame')!.status).toBe('queued');
    expect(outbox.inspect('old-cell')!.status).toBe('queued');
    expect(outbox.inspect('boundary')!.status).toBe('queued');
    expect(outbox.inspect('new-frame')).toBeUndefined();
  });

  it('feeds structural and later work into the shared FIFO', async () => {
    const outbox = new WorkbookOutbox();
    const coordinator = new WorkbookPersistenceCoordinator();
    const pending = deferred<void>();
    const calls: string[] = [];
    const transport = { execute: (entry: { operationId: string; affectedSheetIds: readonly string[] }) => coordinator.serialize(entry.affectedSheetIds, async () => {
      calls.push(entry.operationId);
      if (calls.length === 1) await pending.promise;
      return { kind: 'saved' as const, revisions: [] };
    }) };
    const empty = workbookWithSheets([]);
    outbox.enqueue('delete-removed', { kind: 'delete-sheet', sheetId: 'already-removed', before: empty, after: empty });
    boundary(outbox);
    outbox.enqueue('later', { kind: 'rename-sheet', sheetId: 'unrelated', name: 'Later' });
    const running = outbox.executeAvailable(transport);
    await Promise.resolve();
    expect(calls).toEqual(['delete-removed']);
    pending.resolve();
    await Promise.all(running);
    expect(calls).toEqual(['delete-removed', 'boundary', 'later']);
  });

  it('blocks the whole structural snapshot when one sheet is missing rather than marking a partial save successful', async () => {
    const outbox = new WorkbookOutbox();
    boundary(outbox);
    outbox.supersedeMissingSheetOperations('one');
    const coordinator = new WorkbookPersistenceCoordinator();
    coordinator.confirmSheetMissing('one');
    const admitModelLifecycle = vi.fn();

    const result = await outbox.executeNext(new WorkbookPersistenceTransport({ admitModelLifecycle }, coordinator));

    expect(result!.status).toBe('failed');
    expect(admitModelLifecycle).not.toHaveBeenCalled();
  });
});

it('does not send dependent work after an uncertain save failure', async () => {
  const outbox = new WorkbookOutbox();
  const coordinator = new WorkbookPersistenceCoordinator();
  boundary(outbox);
  outbox.enqueue('next', { kind: 'rename-sheet', sheetId: 'one', name: 'New' });
  const execute = vi.fn().mockRejectedValue(new Error('save failed'));
  const running = outbox.executeAvailable({ execute: (entry) => coordinator.serialize(entry.affectedSheetIds, execute) });
  expect((await running[0]).status).toBe('failed');
  expect((await running[1]).status).toBe('blocked');
  outbox.discardUnsettled();
  expect(outbox.snapshot()).toEqual([]);
  expect(execute).toHaveBeenCalledOnce();
});
