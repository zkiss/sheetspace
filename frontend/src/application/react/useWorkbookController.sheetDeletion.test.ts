import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { sheetsInOrder } from '@workbook/read/queries';
import type { Workbook } from '@workbook/core/model';

function deletionReceipt(before: Workbook, after: Workbook) {
  const deletedSheets = before.manifest.sheetIds.filter((id) => !after.manifest.sheetIds.includes(id));
  return { workbook: { ...after, manifest: { ...after.manifest, revision: before.manifest.revision + 1 } }, scope: { changedSheets: [], deletedSheets, changedModels: [], deletedModels: [], membershipChanged: true, functionsChanged: false } };
}

import { useWorkbookController } from '@test-support/testWorkbookController';
import { autosaveClient, deferred } from '@test-support/apiClients';
import { positionedSheet, sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';

describe('useWorkbookController sheet deletion', () => {
  it('deletes saved sheets optimistically and persists deletion with the current revision token', async () => {
    const deletedSheet = { ...positionedSheet('sheet-inputs', 'Inputs', { x: 10, y: 20 }), revision: 4 };
    const remainingSheet = { ...positionedSheet('sheet-outputs', 'Outputs', { x: 300, y: 20 }), revision: 6 };
    const apiClient = autosaveClient({
      admitModelLifecycle: vi.fn(async (before, after) => deletionReceipt(before, after)),
    });
    const { result } = renderHook(() =>
      useWorkbookController({
        apiClient,
        initialWorkbook: workbookWithSheets([deletedSheet, remainingSheet]),
      }),
    );

    act(() => expect(result.current.commands.deleteSheet('sheet-inputs')).toMatchObject({
      ok: true,
      value: { changed: true },
    }));

    expect(sheetsInOrder(result.current.workbook).map((sheet) => sheet.id)).toEqual(['sheet-outputs']);
    await waitFor(() => expect(apiClient.admitModelLifecycle).toHaveBeenCalledWith(expect.objectContaining({ documents: expect.objectContaining({ 'sheet-inputs': expect.objectContaining({ revision: 4 }) }) }), expect.anything()));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  });

  it('drops queued saved-sheet mutations and waits for running saves before deleting', async () => {
    const initialSheet = { ...positionedSheet('sheet-inputs', 'Inputs', { x: 0, y: 0 }), revision: 0 };
    let resolveRunningSave!: (response: { sheets: Array<{ sheetId: string; revision: number }> }) => void;
    const runningSave = new Promise<{ sheets: Array<{ sheetId: string; revision: number }> }>((resolve) => {
      resolveRunningSave = resolve;
    });
    let resolveDeleteSave!: () => void;
    const deleteSave = new Promise<void>((resolve) => {
      resolveDeleteSave = resolve;
    });
    const apiClient = autosaveClient({
      writeCells: vi.fn().mockReturnValue(runningSave),
      admitModelLifecycle: vi.fn(async (before, after) => { await deleteSave; return deletionReceipt(before, after); }),
    });
    const { result } = renderHook(() =>
      useWorkbookController({
        apiClient,
        initialWorkbook: workbookWithSheets([initialSheet]),
      }),
    );

    act(() => result.current.commands.updateCellContent('sheet-inputs', 'A1', 'first'));
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledOnce());
    act(() => {
      result.current.commands.updateCellContent('sheet-inputs', 'A1', 'second');
      result.current.commands.deleteSheet('sheet-inputs');
    });

    expect(sheetsInOrder(result.current.workbook)).toHaveLength(0);
    expect(apiClient.writeCells).toHaveBeenCalledTimes(1);
    expect(apiClient.admitModelLifecycle).not.toHaveBeenCalled();

    await act(async () => {
      resolveRunningSave({ sheets: [{ sheetId: initialSheet.id, revision: 1 }] });
      await runningSave;
    });

    await waitFor(() => expect(apiClient.admitModelLifecycle).toHaveBeenCalledWith(expect.objectContaining({ documents: expect.objectContaining({ 'sheet-inputs': expect.objectContaining({ revision: 1 }) }) }), expect.anything()));
    expect(apiClient.writeCells).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveDeleteSave();
      await deleteSave;
    });

    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  });

  it('preserves unrelated queued mutations when deleting a saved sheet', async () => {
    const inputs = { ...positionedSheet('sheet-inputs', 'Inputs', { x: 0, y: 0 }), revision: 0 };
    const outputs = { ...positionedSheet('sheet-outputs', 'Outputs', { x: 300, y: 0 }), revision: 0 };
    let resolveFirstOutputSave!: (response: { sheets: Array<{ sheetId: string; revision: number }> }) => void;
    const firstOutputSave = new Promise<{ sheets: Array<{ sheetId: string; revision: number }> }>((resolve) => {
      resolveFirstOutputSave = resolve;
    });
    let resolveLatestOutputSave!: (response: { sheets: Array<{ sheetId: string; revision: number }> }) => void;
    const latestOutputSave = new Promise<{ sheets: Array<{ sheetId: string; revision: number }> }>((resolve) => {
      resolveLatestOutputSave = resolve;
    });
    let resolveDeleteSave!: () => void;
    const deleteSave = new Promise<void>((resolve) => {
      resolveDeleteSave = resolve;
    });
    const apiClient = autosaveClient({
      writeCells: vi.fn().mockReturnValueOnce(firstOutputSave).mockReturnValueOnce(latestOutputSave),
      admitModelLifecycle: vi.fn(async (before, after) => { await deleteSave; return deletionReceipt(before, after); }),
    });
    const { result } = renderHook(() =>
      useWorkbookController({
        apiClient,
        initialWorkbook: workbookWithSheets([inputs, outputs]),
      }),
    );

    act(() => result.current.commands.updateCellContent('sheet-outputs', 'A1', 'first'));
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledOnce());
    act(() => {
      result.current.commands.updateCellContent('sheet-outputs', 'A1', 'latest');
      result.current.commands.deleteSheet('sheet-inputs');
    });

    expect(sheetsInOrder(result.current.workbook).map((sheet) => sheet.id)).toEqual(['sheet-outputs']);
    expect(apiClient.writeCells).toHaveBeenCalledTimes(1);
    expect(apiClient.admitModelLifecycle).not.toHaveBeenCalled();
    await act(async () => {
      resolveFirstOutputSave({ sheets: [{ sheetId: outputs.id, revision: 1 }] });
      await firstOutputSave;
    });
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolveLatestOutputSave({ sheets: [{ sheetId: outputs.id, revision: 2 }] });
      await latestOutputSave;
    });
    await waitFor(() => expect(apiClient.admitModelLifecycle).toHaveBeenCalledOnce());
    await act(async () => { resolveDeleteSave(); await deleteSave; });
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(sheetsInOrder(result.current.workbook)).toEqual([
      sheetDocument({
        id: outputs.id,
        name: outputs.name,
        position: outputs.frame.position,
        revision: 2,
        cells: { A1: 'latest' },
      }),
    ]);
  });

  it('waits for affected atomic z-order persistence before deleting a sheet', async () => {
    const zOrderSave = deferred<{ sheets: Array<{ sheetId: string; revision: number }> }>();
    const deleteSheet = vi.fn(async (before: Workbook, after: Workbook) => deletionReceipt(before, after));
    const apiClient = autosaveClient({
      updateSheetZOrder: vi.fn().mockReturnValue(zOrderSave.promise),
      admitModelLifecycle: deleteSheet,
    });
    const inputs = sheetDocument({ id: 'sheet-inputs', name: 'Inputs', zIndex: 1 });
    const outputs = sheetDocument({ id: 'sheet-outputs', name: 'Outputs', zIndex: 2 });
    const { result } = renderHook(() =>
      useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([inputs, outputs]) }),
    );

    act(() => {
      result.current.commands.changeSheetZOrder(inputs.id, 'up');
      result.current.commands.deleteSheet(inputs.id);
    });

    await waitFor(() => expect(apiClient.updateSheetZOrder).toHaveBeenCalledTimes(1));
    expect(deleteSheet).not.toHaveBeenCalled();

    zOrderSave.resolve({
      sheets: [
        { sheetId: inputs.id, revision: 1 },
        { sheetId: outputs.id, revision: 1 },
      ],
    });
    await waitFor(() => expect(deleteSheet).toHaveBeenCalledWith(expect.objectContaining({ documents: expect.objectContaining({ [inputs.id]: expect.objectContaining({ revision: 1 }) }) }), expect.anything()));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  });

  it('reserves deletion before a later unrelated write while an axis is in flight', async () => {
    const a = positionedSheet('a', 'A', { x: 0, y: 0 });
    const b = positionedSheet('b', 'B', { x: 200, y: 0 });
    const append = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
    const deletion = deferred<void>();
    const api = autosaveClient({
      appendRow: vi.fn().mockReturnValue(append.promise),
      admitModelLifecycle: vi.fn(async (before, after) => { await deletion.promise; return deletionReceipt(before, after); }),
    });
    const { result } = renderHook(() => useWorkbookController({ apiClient: api, initialWorkbook: workbookWithSheets([a, b]) }));
    act(() => result.current.commands.appendRow(a.id));
    await waitFor(() => expect(api.appendRow).toHaveBeenCalledOnce());
    act(() => {
      result.current.commands.deleteSheet(a.id);
      result.current.commands.updateCellContent(b.id, 'A1', 'later');
    });
    await act(async () => { append.resolve({ sheetId: a.id, revision: 1, rowCount: 21, rowId: 'new-row' }); });
    await waitFor(() => expect(api.admitModelLifecycle).toHaveBeenCalledOnce());
    expect(api.writeCells).not.toHaveBeenCalled();
    await act(async () => { deletion.resolve(); });
    await waitFor(() => expect(api.writeCells).toHaveBeenCalledOnce());
  });

  it.each([
    ['row', 'column', 'succeeds'],
    ['column', 'row', 'fails'],
  ] as const)(
    'orders a running %s append and queued %s append when the first %s',
    async (runningAxis, queuedAxis, settlement) => {
      const append = deferred<{ sheetId: string; revision: number; rowCount?: number; rowId?: string; columnCount?: number; columnId?: string }>();
      const deleteSave = deferred<void>();
      const appendRow = vi.fn();
      const appendColumn = vi.fn();
      const runningAppend = runningAxis === 'row' ? appendRow : appendColumn;
      const queuedAppend = queuedAxis === 'row' ? appendRow : appendColumn;
      runningAppend.mockReturnValue(append.promise);
      const apiClient = autosaveClient({
        appendRow,
        appendColumn,
        admitModelLifecycle: vi.fn(async (before, after) => { await deleteSave.promise; return deletionReceipt(before, after); }),
      });
      const sheet = positionedSheet('sheet-inputs', 'Inputs', { x: 0, y: 0 });
      const { result } = renderHook(() => useWorkbookController({
        apiClient,
        initialWorkbook: workbookWithSheets([sheet]),
      }));

      act(() => result.current.commands[runningAxis === 'row' ? 'appendRow' : 'appendColumn'](sheet.id));
      await waitFor(() => expect(runningAppend).toHaveBeenCalledOnce());
      act(() => {
        result.current.commands[queuedAxis === 'row' ? 'appendRow' : 'appendColumn'](sheet.id);
        result.current.commands.deleteSheet(sheet.id);
      });

      expect(result.current.workbook.manifest.sheetIds).toEqual([]);
      expect(runningAppend).toHaveBeenCalledTimes(1);
      expect(queuedAppend).not.toHaveBeenCalled();
      expect(apiClient.admitModelLifecycle).not.toHaveBeenCalled();

      await act(async () => {
        if (settlement === 'succeeds') {
          append.resolve(runningAxis === 'row'
            ? { sheetId: sheet.id, revision: 1, rowCount: 21, rowId: 'server-row' }
            : { sheetId: sheet.id, revision: 1, columnCount: 11, columnId: 'server-column' });
        } else {
          append.reject(new Error('obsolete append failed'));
        }
        await append.promise.catch(() => undefined);
      });

      if (settlement === 'fails') {
        await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
        expect(apiClient.admitModelLifecycle).not.toHaveBeenCalled();
        expect(queuedAppend).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(apiClient.admitModelLifecycle).toHaveBeenCalledTimes(1));
        expect(apiClient.admitModelLifecycle).toHaveBeenCalledWith(expect.objectContaining({ documents: expect.objectContaining({ [sheet.id]: expect.objectContaining({ revision: 1 }) }) }), expect.anything());
        expect(queuedAppend).not.toHaveBeenCalled();
        deleteSave.resolve();
        await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
      }
    },
  );

});
