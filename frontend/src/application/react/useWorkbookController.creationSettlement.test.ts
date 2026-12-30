import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { cellRawContent } from '@workbook/read/queries';
import { useWorkbookController } from '@test-support/testWorkbookController';
import { autosaveClient, deferred } from '@test-support/apiClients';
import { creationReceipt, positionedSheet, sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { encodeWorkbookBundle, workbookApi } from '@infrastructure/persistence/workbookApi';

afterEach(() => vi.unstubAllGlobals());

it('does not overwrite a saved edit or revision when a creation receipt arrives', async () => {
  const old = positionedSheet('old', 'Old', { x: 0, y: 0 });
  const created = sheetDocument({ id: 'new', name: 'New', position: { x: 1, y: 1 }, zIndex: 2 });
  const response = deferred<ReturnType<typeof creationReceipt>>();
  const callback = vi.fn();
  const writeCells = vi.fn().mockResolvedValue({ sheets: [{ sheetId: 'old', revision: 1 }] });
  const api = autosaveClient({ createSheet: vi.fn().mockReturnValue(response.promise), writeCells });
  const { result } = renderHook(() => useWorkbookController({ apiClient: api, initialWorkbook: workbookWithSheets([old]) }));
  act(() => {
    result.current.commands.createSheet('New', { x: 1, y: 1 }, 1, callback);
    result.current.commands.updateCellContent('old', 'A1', 'local');
  });
  expect(cellRawContent(result.current.workbook.documents.old, 'A1')).toBe('local');
  expect(writeCells).not.toHaveBeenCalled();
  const remote = { ...old, frame: { ...old.frame, position: { x: 42, y: 42 } }, revision: 1 };
  await act(async () => { response.resolve(creationReceipt(created, workbookWithSheets([remote]))); await response.promise; });
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  expect(cellRawContent(result.current.workbook.documents.old, 'A1')).toBe('local');
  expect(result.current.workbook.documents.old.revision).toBe(1);
  expect(result.current.workbook.documents.old.frame.position).toEqual({ x: 0, y: 0 });
  expect(result.current.workbook.documents.new).toEqual(created);
  expect(result.current.creatingFrames).toEqual([]);
  expect(api.writeCells).toHaveBeenCalledOnce();
  expect(callback).toHaveBeenCalledOnce();
  act(() => { result.current.commands.updateCellContent('old', 'B1', 'after conflict'); });
  await waitFor(() => expect(api.writeCells).toHaveBeenCalledTimes(2));
  expect(writeCells.mock.calls[1][0]).toEqual([{ sheetId: 'old', revision: 1 }]);
  expect(cellRawContent(result.current.workbook.documents.old, 'A1')).toBe('local');
  expect(cellRawContent(result.current.workbook.documents.old, 'B1')).toBe('after conflict');
});

it.each(['name', 'position', 'size', 'visualScale', 'zIndex'] as const)('rejects a valid HTTP receipt with a mismatched %s without retaining a placeholder', async (field) => {
  const original = positionedSheet('wrong', 'Requested', { x: 4, y: 5 });
  const wrong = field === 'name' ? { ...original, name: 'Other' } : {
    ...original,
    frame: { ...original.frame, ...(field === 'position' ? { position: { x: 9, y: 5 } }
      : field === 'size' ? { size: { width: 241, height: 160 } }
        : field === 'visualScale' ? { visualScale: 2 } : { zIndex: 2 }) },
  };
  const receipt = creationReceipt(wrong);
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ membershipRevision: 1, sheet: encodeWorkbookBundle(workbookWithSheets([receipt.sheet])).documents[0] }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  const callback = vi.fn();
  const { result } = renderHook(() => useWorkbookController({ apiClient: autosaveClient({ createSheet: workbookApi.createSheet }), initialWorkbook: workbookWithSheets([]) }));
  act(() => { result.current.commands.createSheet('Requested', { x: 4, y: 5 }, 1, callback); });
  await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
  expect(result.current.workbook.documents).toEqual({});
  expect(result.current.creatingFrames).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(callback).not.toHaveBeenCalled();
});
