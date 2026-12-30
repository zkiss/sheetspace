import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkbookCommands } from './workbookControllerTypes';
import { useWorkbookController } from '@test-support/testWorkbookController';
import { deletionFixture, endpointContents } from '@test-support/recordDeletionFixture';
import { deferred } from '@test-support/apiClients';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';

describe('persisted model record deletion', () => {
  it.each([false, true])('captures and replays authoritative endpoints with sorting %s', async (sorting) => {
    const { api, initial, rowId } = deletionFixture(sorting);
    const publication = vi.fn();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    await act(async () => {
      const submission = result.current.commands.deleteRow('sheet', rowId, publication);
      expect(submission.result.ok).toBe(true);
      expect(result.current.commands.currentWorkbook()).toEqual(initial);
      expect(publication).not.toHaveBeenCalled();
      expect((await submission.completion).ok).toBe(true);
    });
    const deleted = result.current.workbook;
    expect(deleted.documents.sheet!.content.rows).toEqual(sorting
      ? [...initial.documents.sheet!.content.rows.slice(1)].reverse() : initial.documents.sheet!.content.rows.slice(1));
    expect(publication).toHaveBeenCalledOnce();
    expect(publication).toHaveBeenCalledWith(initial, deleted, 'optimistic');
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(false);
    expect(await api.loadWorkbook()).toEqual(deleted);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(endpointContents(result.current.workbook)).toEqual(endpointContents(initial));
    expect(result.current.canUndo).toBe(false);
    expect(endpointContents(await api.loadWorkbook())).toEqual(endpointContents(result.current.workbook));
    act(() => result.current.commands.redo());
    await waitFor(() => expect(endpointContents(result.current.workbook)).toEqual(endpointContents(deleted)));
    expect(result.current.canRedo).toBe(false);
    expect(endpointContents(await api.loadWorkbook())).toEqual(endpointContents(result.current.workbook));
    expect(api.admitModelLifecycle.mock.calls.map((call) => call[1].documents.sheet!.content.rows)).toEqual([initial.documents.sheet!.content.rows, deleted.documents.sheet!.content.rows]);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    await act(async () => { await result.current.commands.deleteRow('sheet', rowId).completion; });
    expect(api.deleteRecord).toHaveBeenCalledTimes(2);
    expect(result.current.canRedo).toBe(false);
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(3);
    expect(api.admitRecord).not.toHaveBeenCalled();
    expect(api.writeCells).not.toHaveBeenCalled();
    expect(api.writeAxisOrder).not.toHaveBeenCalled();
  });

  it('reloads a deletion that committed before its response failed without repeating the mutation', async () => {
    const { api, initial, rowId, loseNextResponse } = deletionFixture();
    loseNextResponse();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    await act(async () => { expect((await result.current.commands.deleteRow('sheet', rowId).completion).ok).toBe(false); });
    expect(api.deleteRecord).toHaveBeenCalledOnce();
    expect(result.current.recordDeletion.error).toMatch(/response lost/);
    expect(result.current.workbook.documents.sheet!.content.rows).not.toContain(rowId);
    expect(result.current.canUndo).toBe(false);
  });

  it('does not capture when a queued predecessor fails during the checked drain', async () => {
    const { api, initial, rowId } = deletionFixture();
    const predecessor = deferred<{ sheets: { sheetId: string; revision: number }[] }>();
    api.writeCells.mockReturnValue(predecessor.promise);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    act(() => { result.current.commands.updateCellContent('other', 'A1', '5'); });
    await waitFor(() => expect(api.writeCells).toHaveBeenCalledOnce());
    let completion!: ReturnType<WorkbookCommands['deleteRow']>['completion'];
    act(() => { completion = result.current.commands.deleteRow('sheet', rowId).completion; });
    await act(async () => { predecessor.reject(new Error('save failed')); expect((await completion).ok).toBe(false); });
    expect(api.deleteRecord).not.toHaveBeenCalled();
    expect(result.current.workbook.documents.sheet).toEqual(initial.documents.sheet);
    act(() => expect(result.current.commands.deleteRow('sheet', rowId).result).toEqual({ ok: false, reason: 'blocked-persistence-prerequisite' }));
  });

  it('does not publish a deletion or create history when capture conflicts', async () => {
    const { api, initial, rowId } = deletionFixture();
    api.deleteRecord.mockRejectedValueOnce(new WorkbookApiError('conflict', 409, 'sheet-revision-conflict'));
    const publication = vi.fn();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    await act(async () => {
      expect((await result.current.commands.deleteRow('sheet', rowId, publication).completion).ok).toBe(false);
    });
    expect(publication).not.toHaveBeenCalled();
    expect(result.current.workbook).toEqual(initial);
    expect(await api.loadWorkbook()).toEqual(initial);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });

  it('holds the admission fence through the deletion and releases after failure', async () => {
    const { api, initial, rowId } = deletionFixture();
    const save = deferred<never>();
    api.deleteRecord.mockReturnValueOnce(save.promise);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    let completion!: ReturnType<WorkbookCommands['deleteRow']>['completion'];
    act(() => { completion = result.current.commands.deleteRow('sheet', rowId).completion; });
    expect(result.current.recordDeletion.pending).toBe(true);
    act(() => expect(result.current.commands.updateCellContent('other', 'A1', '5').ok).toBe(false));
    await waitFor(() => expect(api.deleteRecord).toHaveBeenCalledOnce());
    await act(async () => { save.reject(new Error('offline')); expect((await completion).ok).toBe(false); });
    expect(api.loadWorkbook).toHaveBeenCalledOnce();
    expect(api.deleteRecord).toHaveBeenCalledOnce();
    act(() => expect(result.current.commands.updateCellContent('other', 'A1', '5').ok).toBe(true));
  });
});
