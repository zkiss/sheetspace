import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cellRawContent, findSheetById, sheetsInOrder } from '@workbook/read/queries';
import { type SheetDocument } from '@workbook/core/model';
import { useWorkbookController } from '@test-support/testWorkbookController';
import { autosaveClient, deferred } from '@test-support/apiClients';
import { creationReceipt, positionedSheet, sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { workbookApi, WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { encodeWorkbookBundle } from '@infrastructure/persistence/workbookApi';
import { setCustomFunction } from '@calculation/customFunctions';

afterEach(() => vi.unstubAllGlobals());

describe('useWorkbookController sheet creation', () => {
  it.each(['sheet', 'membership revision'])('keeps existing state when creation response omits %s', async (missing) => {
    const old = sheetDocument({ id: 'old', name: 'Old' });
    const created = sheetDocument({ id: 'new', name: 'New' });
    const fn = { name: 'F', parameters: [], body: '=1' };
    const initial = { ...workbookWithSheets([old]), functions: [fn], functionRevisions: { F: { id: 'f-id', revision: 0 } } };
    const sheet = encodeWorkbookBundle(workbookWithSheets([created])).documents[0];
    const malformed = missing === 'sheet' ? { membershipRevision: 1 } : { sheet };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(malformed))));
    const callback = vi.fn();
    const apiClient = autosaveClient({ createSheet: workbookApi.createSheet });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient }));
    act(() => { result.current.commands.createSheet('New', { x: 0, y: 0 }, 1, callback); });
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    expect(result.current.workbook).toEqual(initial);
    expect(result.current.creatingFrames).toEqual([]);
    expect(callback).not.toHaveBeenCalled();
  });
  it('rejects invalid and reserved names before issuing another create request', async () => {
    const apiClient = autosaveClient({ createSheet: vi.fn().mockReturnValue(new Promise<SheetDocument>(() => undefined)) });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([]) }));

    act(() => {
      expect(result.current.commands.createSheet('   ', { x: 0, y: 0 })).toMatchObject({ ok: false });
      expect(result.current.commands.createSheet('Inputs', { x: 0, y: 0 })).toEqual({ ok: true, name: 'Inputs' });
      expect(result.current.commands.createSheet('Inputs', { x: 10, y: 10 })).toEqual({ ok: false, reason: 'duplicate' });
    });

    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledTimes(1));
  });

  it('keeps an in-flight create out of the canonical workbook', async () => {
    const apiClient = autosaveClient({ createSheet: vi.fn().mockReturnValue(new Promise<SheetDocument>(() => undefined)) });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([]) }));
    act(() => expect(result.current.commands.createSheet('Inputs', { x: 24, y: 48 }, 2)).toEqual({ ok: true, name: 'Inputs' }));
    expect(sheetsInOrder(result.current.workbook)).toEqual([]);
    expect(result.current.creatingFrames).toMatchObject([{ kind: 'creating', name: 'Inputs', position: { x: 24, y: 48 }, visualScale: 0.5 }]);
    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledWith({ expectedMembershipRevision: 0, name: 'Inputs', position: { x: 24, y: 48 }, visualScale: 0.5, zIndex: 1 }));
  });

  it.each([
    [0.1, 8],
    [8, 0.125],
  ])('clamps the inverse viewport scale for creation at zoom %s', async (viewportScale, visualScale) => {
    const apiClient = autosaveClient({ createSheet: vi.fn().mockReturnValue(new Promise<SheetDocument>(() => undefined)) });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([]) }));

    act(() => { result.current.commands.createSheet('Inputs', { x: 24, y: 48 }, viewportScale); });

    expect(result.current.creatingFrames[0]).toMatchObject({ visualScale, zIndex: 1 });
    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledWith(expect.objectContaining({ visualScale, zIndex: 1 })));
  });

  it('keeps an edit optimistic and queues its save behind an unresolved creation', async () => {
    const existing = positionedSheet('sheet-saved', 'Saved', { x: 0, y: 0 });
    const createSave = deferred<ReturnType<typeof creationReceipt>>();
    const cellSave = deferred<{ sheets: Array<{ sheetId: string; revision: number }> }>();
    const apiClient = autosaveClient({
      createSheet: vi.fn().mockReturnValue(createSave.promise),
      writeCells: vi.fn().mockReturnValue(cellSave.promise),
    });
    const { result } = renderHook(() => useWorkbookController({
      apiClient,
      initialWorkbook: workbookWithSheets([existing]),
    }));

    act(() => {
      result.current.commands.createSheet('Creating', { x: 24, y: 48 });
      result.current.commands.updateCellContent(existing.id, 'A1', 'Saved independently');
    });

    expect(apiClient.writeCells).not.toHaveBeenCalled();
    expect(result.current.creatingFrames).toMatchObject([{ kind: 'creating', name: 'Creating' }]);
    expect(cellRawContent(findSheetById(result.current.workbook, existing.id)!, 'A1')).toBe('Saved independently');
    await act(async () => {
      createSave.resolve(creationReceipt(sheetDocument({ id: 'sheet-created', name: 'Creating', position: { x: 24, y: 48 }, zIndex: 2 }), workbookWithSheets([existing])));
      await createSave.promise;
    });
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledOnce());
    await act(async () => { cellSave.resolve({ sheets: [{ sheetId: existing.id, revision: 1 }] }); await cellSave.promise; });
    await waitFor(() => expect(findSheetById(result.current.workbook, existing.id)?.revision).toBe(1));
    await waitFor(() => expect(result.current.creatingFrames).toEqual([]));
    expect(sheetsInOrder(result.current.workbook).map((sheet) => sheet.id)).toEqual([
      existing.id,
      'sheet-created',
    ]);
    expect(cellRawContent(findSheetById(result.current.workbook, existing.id)!, 'A1')).toBe(
      'Saved independently',
    );
  });

  it('inserts the returned document only after success', async () => {
    const returned = positionedSheet('sheet-inputs', 'Inputs', { x: 24, y: 48 });
    let resolve!: (sheet: ReturnType<typeof creationReceipt>) => void;
    const pending = new Promise<ReturnType<typeof creationReceipt>>((done) => { resolve = done; });
    const apiClient = autosaveClient({ createSheet: vi.fn().mockReturnValue(pending) });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([]) }));
    act(() => { result.current.commands.createSheet('Inputs', { x: 24, y: 48 }); });
    await act(async () => { resolve(creationReceipt(returned)); await pending; });
    await waitFor(() => expect(result.current.creatingFrames).toEqual([]));
    expect(sheetsInOrder(result.current.workbook)).toEqual([returned]);
  });

  it('discards a successful duplicate document returned by the server', async () => {
    const existing = positionedSheet('sheet-existing', 'Existing', { x: 0, y: 0 });
    const pending = deferred<ReturnType<typeof creationReceipt>>();
    const apiClient = autosaveClient({ createSheet: vi.fn().mockReturnValue(pending.promise) });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([existing]) }));

    act(() => { result.current.commands.createSheet('New', { x: 24, y: 48 }); });
    await act(async () => {
      pending.resolve(creationReceipt({ ...existing, name: 'Unexpected duplicate' }));
      await pending.promise;
    });

    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    expect(result.current.creatingFrames).toEqual([]);
    expect(sheetsInOrder(result.current.workbook)).toEqual([existing]);
  });

  it('admits a local caller with stable function bindings and preserves them through reorder and reload', async () => {
    const first = sheetDocument({ id: 'first', name: 'First' });
    const defined = setCustomFunction(workbookWithSheets([first]), { name: 'F', parameters: [], body: '=@First!A[1]' });
    if (!defined.ok) throw new Error(defined.error);
    const oldBinding = defined.workbook.functions![0]!.body;
    const callback = vi.fn();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: defined.workbook }));

    act(() => { result.current.commands.createSheet('Local', { x: 1, y: 2 }, 1, callback); });

    await waitFor(() => expect(callback).toHaveBeenCalledOnce());
    const sheet = callback.mock.calls[0]![0] as SheetDocument;
    expect(result.current.creatingFrames).toEqual([]);
    expect(result.current.saveStatus).toBe('saved');
    expect(result.current.workbook.documents[sheet.id]).toEqual(sheet);
    const body = result.current.workbook.functions![0]!.body;
    expect(body).toBe(oldBinding);
    expect(body).not.toContain(sheet.content.rows[0]);
    act(() => { result.current.commands.shiftAxis(sheet.id, 'row', [sheet.content.rows[0]!], 1); });
    await waitFor(() => expect(result.current.workbook.documents[sheet.id]!.content.rows[1]).toBe(sheet.content.rows[0]));
    const reloaded = JSON.parse(JSON.stringify(result.current.workbook));
    expect(reloaded.functions![0]!.body).toBe(body);
  });

  it('uses the default create API when the partial client omits it', async () => {
    const returned = positionedSheet('default-created', 'Default', { x: 1, y: 2 });
    const request = vi.spyOn(workbookApi, 'createSheet').mockResolvedValue(creationReceipt(returned));
    const { result } = renderHook(() => useWorkbookController({ apiClient: {}, initialWorkbook: workbookWithSheets([]) }));

    act(() => { result.current.commands.createSheet('Default', { x: 1, y: 2 }); });
    await waitFor(() => expect(result.current.creatingFrames).toEqual([]));

    expect(request).toHaveBeenCalledOnce();
    request.mockRestore();
  });

  it('removes a failed placeholder without changing saved sheets', async () => {
    const existing = positionedSheet('saved', 'Saved', { x: 0, y: 0 });
    const updateSheetVisualScale = vi.fn();
    const apiClient = autosaveClient({ createSheet: vi.fn().mockRejectedValue(new WorkbookApiError('failed', 400, 'sheet-name-duplicate')), updateSheetVisualScale });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([existing]) }));
    act(() => { result.current.commands.createSheet('Inputs', { x: 24, y: 48 }, 1 / 1.2); });
    expect(result.current.creatingFrames).toMatchObject([{ name: 'Inputs', visualScale: 1.2 }]);
    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledWith(expect.objectContaining({ name: 'Inputs', position: { x: 24, y: 48 }, visualScale: 1.2 })));
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    expect(result.current.creatingFrames).toEqual([]);
    expect(sheetsInOrder(result.current.workbook)).toEqual([existing]);
    expect(updateSheetVisualScale).not.toHaveBeenCalled();
  });

  it('serializes concurrent creates against the latest membership revision', async () => {
    const first = deferred<ReturnType<typeof creationReceipt>>();
    const apiClient = autosaveClient({ createSheet: vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(async () => ({ sheet: sheetDocument({ id: 'outputs', name: 'Outputs', position: { x: 96, y: 144 }, zIndex: 2 }), membershipRevision: 2 })) });
    const { result } = renderHook(() => useWorkbookController({ apiClient, initialWorkbook: workbookWithSheets([]) }));
    act(() => {
      result.current.commands.createSheet('Inputs', { x: 24, y: 48 });
      result.current.commands.createSheet('Outputs', { x: 96, y: 144 });
    });
    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledTimes(1));
    await act(async () => { first.resolve(creationReceipt(positionedSheet('inputs', 'Inputs', { x: 24, y: 48 }))); await first.promise; });
    await waitFor(() => expect(sheetsInOrder(result.current.workbook).map((sheet) => sheet.id)).toEqual(['inputs', 'outputs']));
    expect(apiClient.createSheet).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedMembershipRevision: 1 }));
  });
  it('preserves existing state when a compact creation receipt arrives', async () => {
    const old = positionedSheet('old', 'Old', { x: 0, y: 0 });
    const created = sheetDocument({ id: 'new', name: 'New', position: { x: 1, y: 1 }, zIndex: 2 });
    const api = autosaveClient({ createSheet: vi.fn().mockResolvedValue(creationReceipt(created, workbookWithSheets([old]))) });
    const { result } = renderHook(() => useWorkbookController({ apiClient: api, initialWorkbook: workbookWithSheets([old]) }));
    act(() => { result.current.commands.createSheet('New', { x: 1, y: 1 }); });
    await waitFor(() => expect(result.current.workbook.documents.new).toEqual(created));
    expect(result.current.workbook.documents.old).toEqual(old);
  });

  it('permits a fresh attempt after a definite rejection', async () => {
    const created = positionedSheet('new', 'New', { x: 0, y: 0 });
    const api = autosaveClient({ createSheet: vi.fn().mockRejectedValueOnce(new WorkbookApiError('rejected', 400, 'sheet-name-duplicate')).mockResolvedValueOnce(creationReceipt(created)) });
    const { result } = renderHook(() => useWorkbookController({ apiClient: api, initialWorkbook: workbookWithSheets([]) }));
    act(() => { result.current.commands.createSheet('New', { x: 0, y: 0 }); });
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    act(() => { expect(result.current.commands.createSheet('New', { x: 0, y: 0 })).toMatchObject({ ok: true }); });
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(result.current.workbook.documents.new).toEqual(created);
    expect(api.createSheet).toHaveBeenCalledTimes(2);
  });

});
