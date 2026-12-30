import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@test-support/apiClients';
import { WorkbookOutbox, type PersistenceTransport } from '@infrastructure/persistence/workbookOutbox';
import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import type { Workbook } from '@workbook/core/model';

const rename = (sheetId: string, name: string) => ({ kind: 'rename-sheet', sheetId, name } as const);

describe('WorkbookOutbox', () => {
  it('preserves model boundaries while superseding obsolete sheet operations', () => {
    const outbox = new WorkbookOutbox();
    const workbook = { manifest: { version: 1, revision: 0, sheetIds: ['a'] }, documents: {} } as Workbook;
    outbox.enqueue('before', rename('a', 'Before'));
    outbox.enqueue('model', { kind: 'model-lifecycle', before: workbook, after: workbook });
    outbox.enqueue('keep', rename('a', 'Keep'));
    outbox.enqueue('obsolete', rename('a', 'Obsolete'));
    outbox.enqueue('z', { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 1 }] });
    outbox.supersedeSheetOperations('a', 'keep');
    expect(outbox.snapshot().map(({ status }) => status)).toEqual(['queued', 'queued', 'queued', 'queued']);
    outbox.supersedeMissingSheetOperations('a', 'keep');
    expect(outbox.snapshot().map(({ status }) => status)).toEqual(['queued', 'queued']);
  });
  it('feeds every mutation to the shared FIFO in submission order', async () => {
    const first = deferred<void>(); const calls: string[] = [];
    const coordinator = new WorkbookPersistenceCoordinator();
    const transport: PersistenceTransport = { execute: (entry) => coordinator.serialize(entry.affectedSheetIds, async () => {
      if (entry.intent.kind === 'rename-sheet') calls.push(entry.intent.name);
      if (calls.length === 1) await first.promise;
      return { kind: 'saved', revisions: [] };
    }) };
    const outbox = new WorkbookOutbox();
    outbox.enqueue('1', rename('a', 'first')); outbox.enqueue('2', rename('a', 'second')); outbox.enqueue('3', rename('b', 'other'));
    const pending = outbox.executeAvailable(transport);
    await Promise.resolve();
    expect(calls).toEqual(['first']);
    first.resolve(); await Promise.all(pending);
    expect(calls).toEqual(['first', 'second', 'other']);
    expect(outbox.snapshot()).toEqual([]);
  });
  it('treats z-order operations as dependencies of every affected sheet', async () => {
    const outbox = new WorkbookOutbox(); const calls: string[] = [];
    outbox.enqueue('z', { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 2 }, { sheetId: 'b', zIndex: 1 }] }); outbox.enqueue('a', rename('a', 'after'));
    await outbox.executeNext({ execute: async (entry) => { calls.push(entry.intent.kind); return { kind: 'saved', revisions: [] }; } }); await outbox.executeNext({ execute: async (entry) => { calls.push(entry.intent.kind); return { kind: 'saved', revisions: [] }; } }); expect(calls).toEqual(['update-sheet-z-order', 'rename-sheet']);
  });
  it('clones every cell transition at enqueue, snapshot, and transport boundaries', async () => {
    const outbox = new WorkbookOutbox();
    const intent = { kind: 'write-cells' as const, writes: [{ sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: ' before ', afterRaw: '=@a[1]' }] };
    outbox.enqueue('cell', intent);
    intent.writes[0].beforeRaw = 'mutated source';
    intent.writes[0].afterRaw = 'mutated source';
    const snapshot = outbox.snapshot()[0]!;
    if (snapshot.intent.kind === 'write-cells') snapshot.intent.writes[0].afterRaw = 'mutated snapshot';

    let delivered: unknown;
    const execute = vi.fn(async (entry) => {
      delivered = structuredClone(entry.intent);
      if (entry.intent.kind === 'write-cells') entry.intent.writes[0].beforeRaw = 'mutated transport';
      return { kind: 'saved', revisions: [] } as const;
    });
    await outbox.executeNext({ execute });

    expect(delivered).toEqual({
      kind: 'write-cells', writes: [{ sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: ' before ', afterRaw: '=@a[1]' }],
    });
    expect(outbox.inspect('cell')).toBeUndefined();
  });
  it('blocks a model transition after an earlier uncertain save fails', async () => {
    const outbox = new WorkbookOutbox();
    const workbook = { manifest: { version: 1, revision: 0, sheetIds: [] }, documents: {} } as Workbook;
    const coordinator = new WorkbookPersistenceCoordinator();
    const execute = vi.fn(async () => { throw new Error('offline'); });
    const transport: PersistenceTransport = { execute: (entry) => coordinator.serialize(entry.affectedSheetIds, execute) };
    outbox.enqueue('ordinary', rename('a', 'Unsaved'));
    outbox.enqueue('model', { kind: 'model-lifecycle', before: workbook, after: workbook });
    const [ordinary, model] = outbox.executeAvailable(transport);
    expect((await ordinary).status).toBe('failed');
    expect((await model).status).toBe('blocked');
    expect(outbox.hasFailedPrerequisiteForModelTransition()).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
  });
  it('does not expose a failed entry returned by executeNext for mutation', async () => {
    const outbox = new WorkbookOutbox();
    outbox.enqueue('move', { kind: 'update-sheet-position', sheetId: 'a', position: { x: 1, y: 2 } });
    const returned = await outbox.executeNext({ execute: async () => { throw new Error('offline'); } });

    expect(returned).toMatchObject({ status: 'failed' });
    returned!.status = 'succeeded';
    returned!.affectedSheetIds = ['other'];
    if (returned!.intent.kind === 'update-sheet-position') returned!.intent.position.x = 99;

    expect(outbox.inspect('move')).toMatchObject({ status: 'failed', affectedSheetIds: ['a'] });
    expect(outbox.inspect('move')!.intent).toEqual({ kind: 'update-sheet-position', sheetId: 'a', position: { x: 1, y: 2 } });
  });
});

it('retains an uncertain in-flight failure even if the work was superseded', async () => {
  const outbox = new WorkbookOutbox();
  const pending = deferred<void>();
  outbox.enqueue('write', rename('a', 'Obsolete'));
  const running = outbox.executeNext({ execute: async () => { await pending.promise; return { kind: 'saved', revisions: [] }; } });
  outbox.supersedeSheetOperations('a');
  expect(outbox.inspect('write')?.status).toBe('superseded');
  pending.reject(new Error('offline'));
  await expect(running).resolves.toMatchObject({ status: 'failed' });
  expect(outbox.inspect('write')?.status).toBe('failed');
});
