import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { WorkbookOutbox, type TransportResult } from './workbookOutbox';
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
    const admitModelLifecycle = vi.fn().mockResolvedValueOnce({ workbook: empty }).mockResolvedValueOnce({ workbook: recreated });
    const transport = new WorkbookPersistenceTransport({ admitModelLifecycle }, coordinator);
    coordinator.recordRevision('one', 9);
    const outbox = new WorkbookOutbox();
    outbox.enqueue('undo', { kind: 'model-lifecycle', before: original, after: empty });
    await outbox.executeNext(transport);
    expect(coordinator.isSheetMissing('one')).toBe(true);
    outbox.enqueue('redo', { kind: 'model-lifecycle', before: empty, after: recreated });
    await outbox.executeNext(transport);
    expect(outbox.inspect('redo')!.status).toBe('succeeded');
    expect(coordinator.isSheetMissing('one')).toBe(false);
    expect(coordinator.revision('one')).toBe(0);
    expect(admitModelLifecycle.mock.calls).toEqual([[original, empty], [empty, recreated]]);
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
    expect(outbox.inspect('new-frame')!.status).toBe('superseded');
  });

  it('waits for every predecessor even when deletion has removed its sheet from the structural snapshot', async () => {
    const outbox = new WorkbookOutbox();
    const pending = deferred<TransportResult>();
    const transport = { execute: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({ kind: 'saved', revisions: [] }) };
    outbox.enqueue('delete-removed', { kind: 'delete-sheet', sheetId: 'already-removed' });
    boundary(outbox);
    outbox.enqueue('later', { kind: 'rename-sheet', sheetId: 'unrelated', name: 'Later' });
    const [deletion] = outbox.executeAvailable(transport);
    expect(transport.execute).toHaveBeenCalledTimes(1);
    pending.resolve({ kind: 'saved', revisions: [] });
    await deletion;
    await outbox.executeNext(transport);
    await outbox.executeNext(transport);
    expect(transport.execute.mock.calls.map(([entry]) => entry.operationId)).toEqual(['delete-removed', 'boundary', 'later']);
  });

  it('blocks the whole structural snapshot when one sheet is missing rather than marking a partial save successful', async () => {
    const outbox = new WorkbookOutbox();
    boundary(outbox);
    outbox.supersedeMissingSheetOperations('one');
    const coordinator = new WorkbookPersistenceCoordinator();
    coordinator.confirmSheetMissing('one');
    const admitModelLifecycle = vi.fn();

    const result = await outbox.executeNext(new WorkbookPersistenceTransport({ admitModelLifecycle }, coordinator));

    expect(result!.status).toBe('blocked');
    expect(admitModelLifecycle).not.toHaveBeenCalled();
  });
});

it('does not requeue an uncertain save or a dependent write when reloaded authority is adopted', async () => {
  const outbox = new WorkbookOutbox();
  boundary(outbox);
  outbox.enqueue('next', { kind: 'rename-sheet', sheetId: 'one', name: 'New' });
  const execute = vi.fn().mockRejectedValue(new Error('save failed'));
  await outbox.executeNext({ execute });
  expect(await outbox.executeNext({ execute })).toBeUndefined();
  outbox.discardUnsettled();
  expect(outbox.snapshot().map((entry) => entry.status)).toEqual(['superseded', 'superseded']);
  expect(execute).toHaveBeenCalledOnce();
});
