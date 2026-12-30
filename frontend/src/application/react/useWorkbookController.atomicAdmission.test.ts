import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Workbook } from '@workbook/core/model';
import { cellRawContent } from '@workbook/read/queries';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { recordGuards } from '@application/core/scopedRecord';
import { workbookApi, WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';

afterEach(() => vi.unstubAllGlobals());

function workbook() {
  const before: Workbook = { ...workbookWithSheets([
    sheetDocument({ id: 'first', name: 'First', rowCount: 1, columnCount: 1, cells: { A1: '3' } }),
    sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 1 }),
  ]), dataModels: { model: { id: 'model', name: 'Model', columns: [{ id: 'input', name: 'Input', kind: 'manual', type: 'float' }] } }, modelRevisions: { model: 0 } };
  const bound = bindSheetToModel(before, 'first', 'model', () => 'unused');
  if (!bound.ok) throw new Error(bound.reason);
  return bound.value;
}

describe('live atomic admission wiring', () => {
  it('sends ordinary admission through the real HTTP adapter and applies its compact receipt', async () => {
    const before = workbook();
    const api = persistedWorkbookClient(before);
    api.admitRecord.mockImplementation(workbookApi.admitRecord);
    const fetch = vi.fn().mockImplementation(async (_url, init) => {
      const { rowId } = JSON.parse(init.body);
      const sheet = before.documents.first!;
      return new Response(JSON.stringify({ rowId, cells: [{ rowId, columnId: sheet.content.columns[0], content: '12' }], sheets: [{ sheetId: 'first', revision: 1 }] }));
    });
    vi.stubGlobal('fetch', fetch);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: before, apiClient: api }));
    act(() => result.current.commands.changeEntryField('first', 'input', '12'));
    await act(async () => { await result.current.commands.submitEntryDraft('first'); });

    const request = JSON.parse(fetch.mock.calls[0]![1].body);
    expect(request).toEqual({ rowId: expect.any(String), values: { input: '12' }, guards: recordGuards(before, 'first', []), rowOrders: [] });
    expect(fetch.mock.calls[0]![1].headers).toEqual({ 'Content-Type': 'application/json' });
    expect(result.current.workbook.documents.first!.content.rows).toEqual([...before.documents.first!.content.rows, request.rowId]);
    expect(result.current.entrySessions.first!.draft.fields.input!.raw).toBe('');
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(api.writeCells).not.toHaveBeenCalled();
    api.writeCells.mockResolvedValueOnce({ sheets: [{ sheetId: 'first', revision: 2 }] });
    act(() => { result.current.commands.updateCellContent('first', 'A1', '8'); });
    await waitFor(() => expect(api.writeCells).toHaveBeenCalledWith([{ sheetId: 'first', revision: 1 }], expect.anything()));
  });

  it('drains an unrelated predecessor before capturing complete committed guards and fences successors', async () => {
    const before = workbook();
    const api = persistedWorkbookClient(before);
    const write = api.writeCells.getMockImplementation()!;
    const held = deferred<void>();
    api.writeCells.mockImplementationOnce(async (...args) => { await held.promise; return write(...args); });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: before, apiClient: api }));
    act(() => { result.current.commands.updateCellContent('other', 'A1', '7'); });
    await waitFor(() => expect(api.writeCells).toHaveBeenCalledOnce());
    act(() => result.current.commands.changeEntryField('first', 'input', '12'));
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.commands.submitEntryDraft('first'); });
    expect(api.loadWorkbook).not.toHaveBeenCalled();
    act(() => { expect(result.current.commands.updateCellContent('other', 'A1', '9')).toMatchObject({ ok: false }); });
    await act(async () => { held.resolve(); await pending; });
    expect(cellRawContent(api.admitRecord.mock.calls[0]![1].before.documents.other!, 'A1')).toBe('7');
    expect(cellRawContent(result.current.workbook.documents.other!, 'A1')).toBe('7');
  });

  it('does not dispatch over a failed unrelated save', async () => {
    const before = workbook();
    const api = persistedWorkbookClient(before);
    api.writeCells.mockRejectedValue(new WorkbookApiError('invalid', 400, 'invalid-cell-patch'));
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: before, apiClient: api }));
    act(() => { result.current.commands.updateCellContent('other', 'A1', '7'); });
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    act(() => result.current.commands.changeEntryField('first', 'input', '12'));
    await act(async () => { await result.current.commands.submitEntryDraft('first'); });
    expect(api.loadWorkbook).toHaveBeenCalledOnce();
    expect(api.admitRecord).not.toHaveBeenCalled();
    expect(result.current.entrySessions.first!.failure).toContain('Resolve failed saves');
    act(() => {
      result.current.commands.changeEntryField('first', 'input', '13');
      expect(result.current.commands.updateCellContent('first', 'A1', '8')).toMatchObject({ ok: true });
    });
    expect(result.current.entrySessions.first!.draft.fields.input!.raw).toBe('13');
  });

  it.each(['sheet', 'axis'])('rejects capture while %s creation is pending', async (kind) => {
    const before = workbook();
    const api = persistedWorkbookClient(before);
    const creation = deferred<never>();
    api.createSheet.mockReturnValue(creation.promise);
    api.appendColumn.mockReturnValue(creation.promise);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: before, apiClient: api }));
    act(() => {
      if (kind === 'sheet') result.current.commands.createSheet('New', { x: 0, y: 0 });
      else result.current.commands.appendColumn('other');
    });
    act(() => result.current.commands.changeEntryField('first', 'input', '12'));
    await act(async () => { await result.current.commands.submitEntryDraft('first'); });
    expect(api.loadWorkbook).not.toHaveBeenCalled();
    expect(api.admitRecord).not.toHaveBeenCalled();
    expect(result.current.entrySessions.first!.failure).toContain('pending sheet and axis creation');
    act(() => {
      result.current.commands.changeEntryField('first', 'input', '13');
      expect(result.current.commands.updateCellContent('first', 'A1', '8')).toMatchObject({ ok: true });
    });
    expect(result.current.entrySessions.first!.draft.fields.input!.raw).toBe('13');
    await act(async () => { creation.reject(new Error('cancelled')); });
  });
});
