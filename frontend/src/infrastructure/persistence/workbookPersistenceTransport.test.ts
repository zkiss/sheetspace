import { describe, expect, it, vi } from 'vitest';
import { WorkbookApiError, type WorkbookApi } from '@infrastructure/persistence/workbookApi';
import { WorkbookPersistenceTransport } from '@infrastructure/persistence/workbookPersistenceTransport';

const rename = (sheetId: string, name: string) => ({ kind: 'rename-sheet', sheetId, name } as const);

describe('WorkbookPersistenceTransport', () => {
  it('sends a multi-sheet atomic patch with stable identities and all expected revisions', async () => {
    const writeCells = vi.fn().mockResolvedValue({ sheets: [{ sheetId: 'a', revision: 2 }, { sheetId: 'b', revision: 4 }] });
    const transport = new WorkbookPersistenceTransport({ writeCells } as Partial<WorkbookApi>);
    transport.recordRevision('a', 1); transport.recordRevision('b', 3);
    await expect(transport.execute({ intent: { kind: 'write-cells', writes: [
      { sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: null, afterRaw: '1' },
      { sheetId: 'b', rowId: 'r', columnId: 'd', beforeRaw: 'old', afterRaw: null },
    ] }, affectedSheetIds: ['a', 'b'] })).resolves.toEqual({ kind: 'saved', revisions: [{ sheetId: 'a', revision: 2 }, { sheetId: 'b', revision: 4 }] });
    expect(writeCells).toHaveBeenCalledWith(
      [{ sheetId: 'a', revision: 1 }, { sheetId: 'b', revision: 3 }],
      [{ sheetId: 'a', rowId: 'r', columnId: 'c', raw: '1' }, { sheetId: 'b', rowId: 'r', columnId: 'd', raw: '' }],
    );
  });
  it('sends an ordinary cell patch without any template bindings', async () => {
    const writeCells = vi.fn().mockResolvedValue({ sheets: [{ sheetId: 'a', revision: 2 }] });
    const transport = new WorkbookPersistenceTransport({ writeCells } as Partial<WorkbookApi>);
    transport.recordRevision('a', 1);

    await expect(transport.execute({ intent: { kind: 'write-cells', writes: [
      { sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: null, afterRaw: 'value' },
    ] }, affectedSheetIds: ['a'] })).resolves.toEqual({ kind: 'saved', revisions: [{ sheetId: 'a', revision: 2 }] });

    expect(writeCells).toHaveBeenCalledWith(
      [{ sheetId: 'a', revision: 1 }],
      [{ sheetId: 'a', rowId: 'r', columnId: 'c', raw: 'value' }],
    );
  });
  it.each([
    { sheets: [] }, { sheets: [{ sheetId: 'a', revision: 2 }, { sheetId: 'a', revision: 2 }] },
    { sheets: [{ sheetId: 'other', revision: 2 }] }, { sheets: [{ sheetId: 'a', revision: 9 }] },
  ])('rejects malformed or out-of-scope cell receipts', async ({ sheets }) => {
    const transport = new WorkbookPersistenceTransport({ writeCells: vi.fn().mockResolvedValue({ sheets }) });
    transport.recordRevision('a', 1);
    await expect(transport.execute({ intent: { kind: 'write-cells', writes: [
      { sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: null, afterRaw: 'value' },
    ] }, affectedSheetIds: ['a'] })).rejects.toThrow('Invalid cell patch response.');
    expect(transport.revision('a')).toBe(1);
  });
  it('does not retry a stale atomic z-order update', async () => {
    const failure = new WorkbookApiError('conflict', 409, 'sheet-revision-conflict');
    const write = vi.fn().mockRejectedValue(failure);
    const loadSheet = vi.fn();
    const transport = new WorkbookPersistenceTransport({ updateSheetZOrder: write, loadSheet });
    transport.recordRevision('a', 1);
    transport.recordRevision('b', 1);
    await expect(transport.execute({ intent: { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 2 }, { sheetId: 'b', zIndex: 1 }] }, affectedSheetIds: ['a', 'b'] })).rejects.toBe(failure);
    expect(write).toHaveBeenCalledOnce();
    expect(loadSheet).not.toHaveBeenCalled();
  });
  it('does not interpret an ambiguous multi-sheet request 404 as all sheets missing', async () => {
    const failure = new WorkbookApiError('missing', 404, 'sheet-not-found');
    const transport = new WorkbookPersistenceTransport({
      updateSheetZOrder: vi.fn().mockRejectedValue(failure),
    } as Partial<WorkbookApi>);
    transport.recordRevision('a', 1);
    transport.recordRevision('b', 1);

    await expect(transport.execute({
      intent: { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 2 }, { sheetId: 'b', zIndex: 1 }] },
      affectedSheetIds: ['a', 'b'],
    })).rejects.toBe(failure);
  });

  it('maps each ordinary persistence intent to its revision-aware API request', async () => {
    const api = {
      writeAxisSizes: vi.fn().mockResolvedValue({ sheetId: 'a', revision: 2 }),
      renameSheet: vi.fn().mockResolvedValue({ sheetId: 'a', revision: 3 }),
      updateSheetPosition: vi.fn().mockResolvedValue({ sheetId: 'a', revision: 4 }),
      updateSheetFrameLayout: vi.fn().mockResolvedValue({ sheetId: 'a', revision: 5 }),
      updateSheetVisualScale: vi.fn().mockResolvedValue({ sheetId: 'a', revision: 6 }),
    } as Partial<WorkbookApi>;
    const transport = new WorkbookPersistenceTransport(api);
    transport.recordRevision('a', 1);
    const entries = [
      { intent: { kind: 'write-axis-sizes' as const, sheetId: 'a', writes: [{ axis: 'row' as const, axisId: 'r', size: 30 }] }, affectedSheetIds: ['a'] },
      { intent: rename('a', 'renamed'), affectedSheetIds: ['a'] },
      { intent: { kind: 'update-sheet-position' as const, sheetId: 'a', position: { x: 3, y: 4 } }, affectedSheetIds: ['a'] },
      { intent: { kind: 'update-sheet-frame-layout' as const, sheetId: 'a', position: { x: 3, y: 4 }, size: { width: 300, height: 200 } }, affectedSheetIds: ['a'] },
      { intent: { kind: 'update-sheet-visual-scale' as const, sheetId: 'a', visualScale: 0.75 }, affectedSheetIds: ['a'] },
    ];
    for (const entry of entries) await transport.execute(entry);
    expect(api.writeAxisSizes).toHaveBeenCalledWith('a', [{ axis: 'row', axisId: 'r', size: 30 }], { revision: 1 });
    expect(api.renameSheet).toHaveBeenCalledWith('a', 'renamed', { revision: 2 });
    expect(api.updateSheetPosition).toHaveBeenCalledWith('a', { x: 3, y: 4 }, { revision: 3 });
    expect(api.updateSheetFrameLayout).toHaveBeenCalledWith('a', { x: 3, y: 4 }, { width: 300, height: 200 }, { revision: 4 });
    expect(api.updateSheetVisualScale).toHaveBeenCalledWith('a', 0.75, { revision: 5 });
  });

  it('stops queued writes when an expected revision is unknown', async () => {
    const writeCells = vi.fn(), updateSheetZOrder = vi.fn();
    const transport = new WorkbookPersistenceTransport({ writeCells, updateSheetZOrder } as Partial<WorkbookApi>);
    await expect(transport.execute({
      intent: { kind: 'write-cells', writes: [{ sheetId: 'a', rowId: 'r', columnId: 'c', beforeRaw: null, afterRaw: 'value' }] },
      affectedSheetIds: ['a'],
    })).rejects.toThrow('Missing revision for a cell patch.');
    await expect(transport.execute({
      intent: { kind: 'update-sheet-z-order', updates: [{ sheetId: 'a', zIndex: 1 }] },
      affectedSheetIds: ['a'],
    })).rejects.toThrow('previous save failed');
    expect(writeCells).not.toHaveBeenCalled();
    expect(updateSheetZOrder).not.toHaveBeenCalled();
  });

  it.each([undefined, { sheetId: 'other', revision: 2 }, { sheetId: 'a', revision: 3 }])(
    'rejects an invalid axis receipt and prevents the next queued write', async (receipt) => {
      const writeAxisOrder = vi.fn().mockResolvedValue(receipt);
      const renameSheet = vi.fn();
      const transport = new WorkbookPersistenceTransport({ writeAxisOrder, renameSheet });
      transport.recordRevision('a', 1);
      const first = transport.execute({ intent: { kind: 'write-axis-order', sheetId: 'a', axis: 'row', before: ['r'], after: ['r'] }, affectedSheetIds: ['a'] });
      const second = transport.execute({ intent: rename('a', 'later'), affectedSheetIds: ['a'] });

      await expect(first).rejects.toThrow('Invalid axis order response.');
      await expect(second).rejects.toThrow('previous save failed');
      expect(writeAxisOrder).toHaveBeenCalledOnce();
      expect(renameSheet).not.toHaveBeenCalled();
      expect(transport.revision('a')).toBe(1);
    },
  );

  it('does not dispatch an axis order without its revision guard', async () => {
    const writeAxisOrder = vi.fn();
    const transport = new WorkbookPersistenceTransport({ writeAxisOrder });
    await expect(transport.execute({ intent: { kind: 'write-axis-order', sheetId: 'a', axis: 'row', before: ['r'], after: ['r'] }, affectedSheetIds: ['a'] }))
      .rejects.toThrow('Missing revision for an axis order.');
    expect(writeAxisOrder).not.toHaveBeenCalled();
  });

  it('does not dispatch z-order when all targets are known missing', async () => {
    const { WorkbookPersistenceCoordinator } = await import('@infrastructure/persistence/workbookPersistenceCoordinator');
    const coordinator = new WorkbookPersistenceCoordinator();
    coordinator.confirmSheetMissing('gone');
    const updateSheetZOrder = vi.fn();
    const transport = new WorkbookPersistenceTransport({ updateSheetZOrder }, coordinator);
    await expect(transport.execute({ intent: { kind: 'update-sheet-z-order', updates: [{ sheetId: 'gone', zIndex: 1 }] }, affectedSheetIds: ['gone'] }))
      .resolves.toEqual({ kind: 'missing-sheet', sheetIds: ['gone'] });
    expect(updateSheetZOrder).not.toHaveBeenCalled();
  });

  it('short-circuits known missing sheets and preserves surviving z-order work', async () => {
    const coordinator = new (await import('@infrastructure/persistence/workbookPersistenceCoordinator')).WorkbookPersistenceCoordinator();
    coordinator.confirmSheetMissing('missing');
    const updateSheetZOrder = vi.fn().mockResolvedValue({ sheets: [{ sheetId: 'live', revision: 2 }] });
    const transport = new WorkbookPersistenceTransport({ updateSheetZOrder } as Partial<WorkbookApi>, coordinator);
    transport.recordRevision('live', 1);
    await expect(transport.execute({ intent: rename('missing', 'gone'), affectedSheetIds: ['missing'] }))
      .resolves.toEqual({ kind: 'missing-sheet', sheetIds: ['missing'] });
    await expect(transport.execute({
      intent: { kind: 'update-sheet-z-order', updates: [{ sheetId: 'missing', zIndex: 1 }, { sheetId: 'live', zIndex: 2 }] },
      affectedSheetIds: ['missing', 'live'],
    })).resolves.toEqual({ kind: 'saved', revisions: [{ sheetId: 'live', revision: 2 }], missingSheetIds: ['missing'] });
  });

  it('turns a single-request not-found response into a missing-sheet result', async () => {
    const transport = new WorkbookPersistenceTransport({
      renameSheet: vi.fn().mockRejectedValue(new WorkbookApiError('missing', 404, 'sheet-not-found')),
    } as Partial<WorkbookApi>);
    await expect(transport.execute({ intent: rename('gone', 'unused'), affectedSheetIds: ['gone'] }))
      .resolves.toEqual({ kind: 'missing-sheet', sheetIds: ['gone'] });
  });

  it('propagates an ordinary API failure without attempting conflict recovery', async () => {
    const failure = new WorkbookApiError('server error', 500, 'server-error');
    const loadSheet = vi.fn();
    const transport = new WorkbookPersistenceTransport({
      writeCells: vi.fn().mockRejectedValue(failure),
      loadSheet,
    } as Partial<WorkbookApi>);
    transport.recordRevision('a', 1);

    await expect(transport.execute({
      intent: { kind: 'write-cells', writes: [
        { sheetId: 'a', rowId: 'a:row:1', columnId: 'a:column:1', beforeRaw: null, afterRaw: 'local' },
      ] },
      affectedSheetIds: ['a'],
    })).rejects.toBe(failure);
    expect(loadSheet).not.toHaveBeenCalled();
  });

  it('preserves blocked and newly missing outcomes while filtering a known-missing z-order target', async () => {
    const { WorkbookPersistenceCoordinator } = await import('@infrastructure/persistence/workbookPersistenceCoordinator');
    const blockedCoordinator = new WorkbookPersistenceCoordinator();
    blockedCoordinator.confirmSheetMissing('known-missing');
    const blocked = new WorkbookPersistenceTransport({ updateSheetZOrder: vi.fn() } as Partial<WorkbookApi>, blockedCoordinator);
    const intent = {
      kind: 'update-sheet-z-order' as const,
      updates: [{ sheetId: 'known-missing', zIndex: 1 }, { sheetId: 'live', zIndex: 2 }],
    };

    await expect(blocked.execute({ intent, affectedSheetIds: ['known-missing', 'live'] }))
      .rejects.toThrow('Missing revision for a z-order update.');

    const missingCoordinator = new WorkbookPersistenceCoordinator();
    missingCoordinator.confirmSheetMissing('known-missing');
    const missing = new WorkbookPersistenceTransport({
      updateSheetZOrder: vi.fn().mockRejectedValue(new WorkbookApiError('conflict', 409, 'sheet-revision-conflict')),
      loadSheet: vi.fn().mockRejectedValue(new WorkbookApiError('missing', 404, 'sheet-not-found')),
    } as Partial<WorkbookApi>, missingCoordinator);
    missing.recordRevision('live', 1);

    await expect(missing.execute({ intent, affectedSheetIds: ['known-missing', 'live'] }))
      .rejects.toMatchObject({ status: 409 });
  });
});
