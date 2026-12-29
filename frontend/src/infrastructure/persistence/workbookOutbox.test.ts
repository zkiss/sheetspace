import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@test-support/apiClients';
import { WorkbookOutbox } from '@infrastructure/persistence/workbookOutbox';
import type { Workbook } from '@workbook/core/model';

const rename = (sheetId: string, name: string) => ({ kind: 'rename-sheet', sheetId, name } as const);

describe('WorkbookOutbox', () => {
  it('waits for every pending model transition and identifies failed prerequisites', async () => {
    const outbox = new WorkbookOutbox();
    const workbook = { manifest: { version: 1, revision: 0, sheetIds: [] }, documents: {} } as Workbook;
    expect(outbox.waitForModelTransitions()).toBeUndefined();
    expect(outbox.modelTransitionIsBlockedByFailedPrerequisite('missing')).toBe(false);
    outbox.enqueue('save', rename('a', 'Name'));
    outbox.enqueue('model', { kind: 'model-lifecycle', before: workbook, after: workbook });
    const finished = vi.fn();
    const waiting = outbox.waitForModelTransitions()!.then(finished);
    await outbox.executeNext({ execute: async () => { throw new Error('offline'); } });
    expect(outbox.modelTransitionIsBlockedByFailedPrerequisite('save')).toBe(false);
    expect(outbox.modelTransitionIsBlockedByFailedPrerequisite('model')).toBe(true);
    expect(finished).not.toHaveBeenCalled();
    outbox.discardUnsettled();
    await waiting;
    expect(finished).toHaveBeenCalledOnce();
    expect(outbox.hasModelTransition()).toBe(false);
  });

  it('preserves model boundaries while superseding obsolete sheet operations', () => {
    const outbox = new WorkbookOutbox();
    const workbook = { manifest: { version: 1, revision: 0, sheetIds: ['a'] }, documents: {} } as Workbook;
    outbox.enqueue('before', rename('a', 'Before'));
    outbox.enqueue('model', { kind: 'model-lifecycle', before: workbook, after: workbook });
    outbox.enqueue('keep', rename('a', 'Keep'));
    outbox.enqueue('obsolete', rename('a', 'Obsolete'));
    outbox.enqueue('z', { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 1 }] });
    outbox.supersedeSheetOperations('a', 'keep');
    expect(outbox.snapshot().map(({ status }) => status)).toEqual(['queued', 'queued', 'queued', 'superseded', 'queued']);
    outbox.supersedeMissingSheetOperations('a', 'keep');
    expect(outbox.snapshot().map(({ status }) => status)).toEqual(['superseded', 'queued', 'queued', 'superseded', 'superseded']);
  });
  it('orders dependent work while allowing independent sheets to progress', async () => {
    const first = deferred<void>(); const calls: string[] = [];
    const transport = { execute: vi.fn(async (entry) => { calls.push(entry.intent.kind === 'rename-sheet' ? entry.intent.name : ''); if (entry.intent.kind === 'rename-sheet' && entry.intent.name === 'first') await first.promise; return { kind: 'saved', revisions: [] } as const; }) };
    const outbox = new WorkbookOutbox(); outbox.enqueue('1', rename('a', 'first')); outbox.enqueue('2', rename('a', 'second')); outbox.enqueue('3', rename('b', 'other'));
    const running = outbox.executeNext(transport); await outbox.executeNext(transport);
    expect(calls).toEqual(['first', 'other']); first.resolve(); await running; await outbox.executeNext(transport); expect(calls).toEqual(['first', 'other', 'second']);
  });
  it('treats z-order operations as dependencies of every affected sheet', async () => {
    const outbox = new WorkbookOutbox(); const calls: string[] = [];
    outbox.enqueue('z', { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 2 }, { sheetId: 'b', zIndex: 1 }] }); outbox.enqueue('a', rename('a', 'after'));
    await outbox.executeNext({ execute: async (entry) => { calls.push(entry.intent.kind); return { kind: 'saved', revisions: [] }; } }); await outbox.executeNext({ execute: async (entry) => { calls.push(entry.intent.kind); return { kind: 'saved', revisions: [] }; } }); expect(calls).toEqual(['update-sheet-z-order', 'rename-sheet']);
  });
  it('retains an in-flight resize and only the latest queued layout payload', async () => {
    const firstRequest = deferred<void>();
    const outbox = new WorkbookOutbox();
    const layouts: Array<{ x: number; width: number }> = [];
    const transport = {
      execute: vi.fn(async (entry) => {
        if (entry.intent.kind !== 'update-sheet-frame-layout') throw new Error('Unexpected intent.');
        layouts.push({ x: entry.intent.position.x, width: entry.intent.size.width });
        if (layouts.length === 1) await firstRequest.promise;
        return { kind: 'saved', revisions: [] } as const;
      }),
    };
    const resize = (x: number, width: number) => ({
      kind: 'update-sheet-frame-layout' as const,
      sheetId: 'a',
      position: { x, y: 1 },
      size: { width, height: 2 },
    });

    outbox.enqueue('resize-1', resize(1, 10));
    const running = outbox.executeNext(transport);
    outbox.enqueue('resize-2', resize(2, 20));
    outbox.enqueue('resize-3', resize(3, 30));

    expect(outbox.inspect('resize-1')?.status).toBe('superseded');
    expect(outbox.inspect('resize-2')?.status).toBe('superseded');
    expect(outbox.inspect('resize-3')?.status).toBe('queued');
    expect(await outbox.executeNext(transport)).toBeUndefined();
    firstRequest.resolve();
    await running;
    await outbox.executeNext(transport);

    expect(layouts).toEqual([{ x: 1, width: 10 }, { x: 3, width: 30 }]);
  });
  it('waits for a superseded in-flight move before sending its replacement', async () => {
    const request = deferred<void>(); const outbox = new WorkbookOutbox(); const calls: string[] = [];
    outbox.enqueue('old', { kind: 'update-sheet-position', sheetId: 'a', position: { x: 1, y: 1 } });
    const running = outbox.executeNext({ execute: async () => { calls.push('old'); await request.promise; return { kind: 'saved', revisions: [] }; } });
    outbox.enqueue('new', { kind: 'update-sheet-position', sheetId: 'a', position: { x: 2, y: 2 } });
    expect(await outbox.executeNext({ execute: async () => { calls.push('new'); return { kind: 'saved', revisions: [] }; } })).toBeUndefined();
    request.resolve(); await running; await outbox.executeNext({ execute: async () => { calls.push('new'); return { kind: 'saved', revisions: [] }; } }); expect(calls).toEqual(['old', 'new']);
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
    expect(outbox.inspect('cell')?.intent).toEqual({
      kind: 'write-cells', writes: [{ sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: ' before ', afterRaw: '=@a[1]' }],
    });
  });
  it('blocks a queued model transition when an earlier ordinary save fails', async () => {
    const outbox = new WorkbookOutbox();
    const workbook = { manifest: { version: 1, revision: 0, sheetIds: [] }, documents: {} } as Workbook;
    outbox.enqueue('ordinary', rename('a', 'Unsaved'));
    outbox.enqueue('model', { kind: 'model-lifecycle', before: workbook, after: workbook });
    const completion = outbox.waitFor('model');

    await outbox.executeNext({ execute: async () => { throw new Error('offline'); } });

    await expect(completion).resolves.toMatchObject({ operationId: 'model', status: 'blocked' });
    expect(outbox.hasFailedPrerequisiteForModelTransition()).toBe(true);
    expect(outbox.inspect('model')?.failure).toBeInstanceOf(Error);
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

it('does not resurrect an in-flight write when a deleted sheet invalidates it before its rejection', async () => {
  const outbox = new WorkbookOutbox();
  const request = deferred<void>();
  const transport = { execute: vi.fn(async (entry: { operationId: string }) => {
    if (entry.operationId === 'write') await request.promise;
    return { kind: 'saved' as const, revisions: [] };
  }) };
  outbox.enqueue('write', rename('a', 'Obsolete'));
  const running = outbox.executeNext(transport);
  outbox.enqueue('delete', { kind: 'delete-sheet', sheetId: 'a' });
  outbox.supersedeSheetOperations('a', 'delete');
  expect(outbox.inspect('write')?.status).toBe('superseded');
  await expect(outbox.executeNext(transport)).resolves.toBeUndefined();

  request.reject(new Error('remote write failed'));
  await expect(running).resolves.toMatchObject({ operationId: 'write', status: 'superseded', failure: undefined });
  await expect(outbox.executeNext(transport)).resolves.toMatchObject({ operationId: 'delete', status: 'succeeded' });
  expect(transport.execute.mock.calls.map(([entry]) => entry.operationId)).toEqual(['write', 'delete']);
});

it.each(['failed', 'blocked'] as const)('allows a delete to supersede a %s ordinary write on the same sheet', async (outcome) => {
  const outbox = new WorkbookOutbox();
  outbox.enqueue('write', rename('a', 'Obsolete'));
  const execute = vi.fn(async () => {
    if (outcome === 'failed') throw new Error('write failed');
    return { kind: 'blocked' as const, reason: 'write blocked' };
  });
  await expect(outbox.executeNext({ execute })).resolves.toMatchObject({ status: outcome });
  outbox.enqueue('delete', { kind: 'delete-sheet', sheetId: 'a' });
  const remove = vi.fn(async () => ({ kind: 'saved' as const, revisions: [] }));

  await expect(outbox.executeNext({ execute: remove })).resolves.toMatchObject({ operationId: 'delete', status: 'succeeded' });
  expect(remove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId: 'delete' }));
  outbox.supersedeSheetOperations('a', 'delete');
  expect(outbox.inspect('write')?.status).toBe('superseded');
});
