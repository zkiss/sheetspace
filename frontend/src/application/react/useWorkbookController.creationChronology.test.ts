import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { cellRawContent } from '@workbook/read/queries';
import { deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';

it.each([
  ['row', 'a'], ['row', 'b'], ['column', 'a'], ['column', 'b'], ['sheet', 'a'],
] as const)('orders delayed %s creation before a later edit on %s', async (kind, editSheet) => {
  const a = sheetDocument({ id: 'a', name: 'A', rowCount: 1, columnCount: 1 });
  const b = sheetDocument({ id: 'b', name: 'B', rowCount: 1, columnCount: 1 });
  const initial = workbookWithSheets([a, b]);
  const api = persistedWorkbookClient(initial);
  const gate = deferred<void>();
  const row = api.appendRow.getMockImplementation()!;
  const column = api.appendColumn.getMockImplementation()!;
  const sheet = api.createSheet.getMockImplementation()!;
  api.appendRow.mockImplementation(async (...args) => { await gate.promise; return row(...args); });
  api.appendColumn.mockImplementation(async (...args) => { await gate.promise; return column(...args); });
  api.createSheet.mockImplementation(async (...args) => { await gate.promise; return sheet(...args); });
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  act(() => {
    if (kind === 'row') result.current.commands.appendRow('a');
    else if (kind === 'column') result.current.commands.appendColumn('a');
    else result.current.commands.createSheet('New', { x: 0, y: 0 });
    result.current.commands.updateCellContent(editSheet, 'A1', 'later');
  });
  expect(result.current.canUndo).toBe(false);
  await act(async () => { gate.resolve(); await gate.promise; });
  await waitFor(() => expect(result.current.canUndo).toBe(true));
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  const created = structuredClone(result.current.workbook);
  act(() => result.current.commands.undo());
  await waitFor(() => expect(cellRawContent(result.current.workbook.documents[editSheet]!, 'A1')).toBeUndefined());
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  expect(result.current.workbook.manifest.sheetIds).toEqual(created.manifest.sheetIds);
  expect(result.current.workbook.documents.a!.content.rows).toEqual(created.documents.a!.content.rows);
  expect(result.current.workbook.documents.a!.content.columns).toEqual(created.documents.a!.content.columns);
  act(() => result.current.commands.undo());
  await waitFor(() => expect(result.current.canUndo).toBe(false));
  expect(result.current.workbook.manifest.sheetIds).toEqual(initial.manifest.sheetIds);
  expect(result.current.workbook.documents.a!.content.rows).toEqual(a.content.rows);
  expect(result.current.workbook.documents.a!.content.columns).toEqual(a.content.columns);
  act(() => result.current.commands.redo());
  await waitFor(() => expect(result.current.workbook.manifest.sheetIds).toEqual(created.manifest.sheetIds));
  await waitFor(() => expect(result.current.workbook.documents.a!.content.rows).toEqual(created.documents.a!.content.rows));
  await waitFor(() => expect(result.current.workbook.documents.a!.content.columns).toEqual(created.documents.a!.content.columns));
  await waitFor(() => expect(result.current.canRedo).toBe(true));
  act(() => result.current.commands.redo());
  await waitFor(() => expect(cellRawContent(result.current.workbook.documents[editSheet]!, 'A1')).toBe('later'));
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  const persisted = await api.loadWorkbook();
  expect(cellRawContent(persisted.documents[editSheet]!, 'A1')).toBe('later');
  expect(persisted.manifest.sheetIds).toEqual(created.manifest.sheetIds);
  expect(persisted.documents.a!.content.rows).toEqual(created.documents.a!.content.rows);
  expect(persisted.documents.a!.content.columns).toEqual(created.documents.a!.content.columns);
});

it('discards the pending creation and later edit on failed save and authoritative reload', async () => {
  const a = sheetDocument({ id: 'a', name: 'A', rowCount: 1, columnCount: 1 });
  const initial = workbookWithSheets([a]);
  const api = persistedWorkbookClient(initial);
  const gate = deferred<never>();
  api.appendRow.mockImplementation(() => gate.promise);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  act(() => {
    result.current.commands.appendRow('a');
    result.current.commands.updateCellContent('a', 'A1', 'later');
  });
  await act(async () => { gate.reject(new Error('failed')); });
  await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
  act(() => result.current.commands.retryFailedSaves());
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  expect(cellRawContent(result.current.workbook.documents.a!, 'A1')).toBeUndefined();
  expect(result.current.canUndo).toBe(false);
  expect(result.current.canRedo).toBe(false);
  expect(api.appendRow).toHaveBeenCalledTimes(1);
  expect(api.writeCells).not.toHaveBeenCalled();
});
