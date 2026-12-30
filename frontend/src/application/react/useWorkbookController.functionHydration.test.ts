import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { setCustomFunction } from '@calculation/customFunctions';
import { persistedWorkbookClient, autosaveClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { deletionFixture } from '@test-support/recordDeletionFixture';
import { useWorkbookController } from '@test-support/testWorkbookController';

function definedWorkbook() {
  const first = sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 1, cells: { A1: '2' } });
  const second = sheetDocument({ id: 'two', name: 'Two', rowCount: 1, columnCount: 1, cells: { A1: '=F()' } });
  const defined = setCustomFunction(workbookWithSheets([first, second]), { name: 'F', parameters: [], body: '=@One!A[1]' });
  if (!defined.ok) throw new Error(defined.error);
  return defined.workbook;
}

it('preserves canonical global bodies through saved edits and a failed structural operation', async () => {
  const initial = definedWorkbook();
  const api = persistedWorkbookClient(initial);
  api.admitModelLifecycle.mockRejectedValueOnce(new Error('failed'));
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  act(() => result.current.commands.updateCellContent('one', 'A1', '3'));
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  await act(async () => { expect((await result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] }).completion).ok).toBe(false); });
  expect(result.current.workbook.functions).toEqual(initial.functions);
});

it('hydrates global functions after a failed startup load is retried', async () => {
  const initial = definedWorkbook();
  const api = autosaveClient({ loadWorkbook: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(initial) });
  const { result } = renderHook(() => useWorkbookController({ apiClient: api }));
  await waitFor(() => expect(result.current.startupLoad.status).toBe('error'));
  act(() => result.current.retryStartupLoad());
  await waitFor(() => expect(result.current.startupLoad.status).toBe('loaded'));
  expect(result.current.workbook.functions).toEqual(initial.functions);
});

it('preserves global function declarations through record deletion and its inverse mutation', async () => {
  const fixture = deletionFixture();
  const defined = setCustomFunction(fixture.initial, { name: 'F', parameters: [], body: '=@Sheet!Input[1]' });
  if (!defined.ok) throw new Error(defined.error);
  const { api, initial, rowId } = deletionFixture(false, defined.workbook);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  await act(async () => { expect((await result.current.commands.deleteRow('sheet', rowId).completion).ok).toBe(true); });
  expect(result.current.workbook.functions).toEqual(initial.functions);
  act(() => result.current.commands.undo());
  await waitFor(() => expect(result.current.canRedo).toBe(true));
  expect(result.current.workbook.functions).toEqual(initial.functions);
});
