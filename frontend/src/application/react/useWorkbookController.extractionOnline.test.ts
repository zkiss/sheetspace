import { scopedTestLifecycle } from '@test-support/apiClients';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { autosaveClient, deferred } from '@test-support/apiClients';
import { setup, settle } from '@test-support/extractionOnlineSetup';
import { creationReceipt, sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { tabularCellsByA1 } from '@workbook/read/queries';
import type { Workbook } from '@workbook/core/model';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import type { ExtractionRequest } from '@application/core/extractionPreparation';
import { useWorkbookController } from '@test-support/testWorkbookController';

const receipt = (before: unknown, workbook: Workbook) => scopedTestLifecycle(before as Workbook, workbook);

function sameContent(left: Workbook, right: Workbook): boolean {
  const strip = (w: Workbook) => JSON.stringify({
    ...w,
    modelRevisions: undefined,
    functionRevisions: undefined,
    dataModels: w.dataModels ?? {},
    functions: w.functions ?? [],
    manifest: { ...w.manifest, revision: 0 },
    documents: Object.fromEntries(Object.entries(w.documents).map(([id, sheet]) => [id, { ...sheet, revision: 0 }])),
  });
  return strip(left) === strip(right);
}

/** Stands in for the backend lifecycle compare-and-swap: commits atomically, then drops the response. */
function committingLifecycleBackend(initial: Workbook) {
  let durable = structuredClone(initial);
  const admitModelLifecycle = vi.fn().mockImplementation((before: Workbook, after: Workbook) => {
    if (!sameContent(durable, before)) return Promise.reject(new WorkbookApiError('conflict', 409, 'model-lifecycle-conflict'));
    const result = scopedTestLifecycle(before, after);
    durable = structuredClone(result.workbook);
    return Promise.resolve(result);
  });
  return { admitModelLifecycle, durable: () => durable, setDurable: (value: Workbook) => { durable = value; } };
}

describe('online extraction replay', () => {
  it('undoes and redoes extraction after the server omits empty sheet metadata', async () => {
    const { result, request, saves} = setup();
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    await waitFor(() => expect(saves).toHaveLength(1));
    const authoritative = structuredClone(saves[0]!.after);
    const target = authoritative.documents[request.targetSheetId]!;
    delete target.columnNames;
    delete target.presentation.formatOverrides;
    await act(async () => { saves[0]!.pending.resolve(authoritative); await submission.completion; });
    act(() => result.current.commands.undo());
    await waitFor(() => expect(saves).toHaveLength(2));
    await waitFor(() => expect(saves).toHaveLength(2));
    await act(async () => saves[1]!.pending.resolve(saves[1]!.after));
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    act(() => result.current.commands.redo());
    await waitFor(() => expect(saves).toHaveLength(3));
    await act(async () => saves[2]!.pending.resolve(saves[2]!.after));
    await waitFor(() => expect(result.current.canUndo).toBe(true));
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
  });

  it('reloads atomic stacking and data after extraction, undo and redo', async () => {
    const source = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '42' }, zIndex: 1 });
    const neighbor = sheetDocument({ id: 'neighbor', name: 'Neighbor', rowCount: 1, columnCount: 1, zIndex: 1 });
    const initial = workbookWithSheets([source, neighbor]);
    const cell = cellIdentityAt(source.content, 'A1')!;
    const request: ExtractionRequest = {
      sourceSheetId: 's', selection: { kind: 'cells', start: cell, end: cell },
      targetSheetId: '00000000-0000-0000-0000-000000000001', targetName: 'Target',
      targetRows: ['00000000-0000-0000-0000-000000000002'], targetColumns: ['00000000-0000-0000-0000-000000000003'],
      frame: { position: { x: 30, y: 40 }, size: { width: 300, height: 200 }, zIndex: 2 },
    };
    const server = committingLifecycleBackend(initial);
    const api = autosaveClient({ admitModelLifecycle: server.admitModelLifecycle, loadWorkbook: async () => server.durable() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    const reload = () => {
      const reloaded = renderHook(() => useWorkbookController({ initialWorkbook: structuredClone(server.durable()), apiClient: api }));
      const workbook = reloaded.result.current.workbook;
      reloaded.unmount();
      return workbook;
    };
    const expectExtracted = (workbook: Workbook) => {
      expect(workbook.documents.s!.frame).toEqual(source.frame);
      expect(workbook.documents.neighbor!.frame).toEqual({ ...neighbor.frame, zIndex: 2 });
      expect(workbook.documents[request.targetSheetId]!.frame.zIndex).toBe(1);
      expect(tabularCellsByA1(workbook.documents.s!.content)).toEqual({});
      expect(tabularCellsByA1(workbook.documents[request.targetSheetId]!.content)).toEqual({ A1: '42' });
    };

    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    await act(async () => { expect((await submission.completion).ok).toBe(true); });
    expect(server.admitModelLifecycle).toHaveBeenCalledTimes(1);
    const [before, after] = server.admitModelLifecycle.mock.calls[0]!;
    expect(before.documents.neighbor.frame).toEqual(neighbor.frame);
    expectExtracted(after);
    expectExtracted(reload());

    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(server.admitModelLifecycle).toHaveBeenCalledTimes(2);
    const undone = reload();
    expect(undone.documents[request.targetSheetId]).toBeUndefined();
    expect(undone.documents.neighbor!.frame).toEqual(neighbor.frame);
    expect(undone.documents.s!.frame).toEqual(source.frame);
    expect(tabularCellsByA1(undone.documents.s!.content)).toEqual({ A1: '42' });

    act(() => result.current.commands.redo());
    await waitFor(() => expect(result.current.canUndo).toBe(true));
    expect(server.admitModelLifecycle).toHaveBeenCalledTimes(3);
    expectExtracted(reload());
    expect(api.updateSheetZOrder).not.toHaveBeenCalled();
  });
  it('rolls back frame insertion and data together when settlement fails', async () => {
    const { result, request, saves, save } = setup(true);
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]!.before.documents.neighbor!.frame.zIndex).toBe(1);
    expect(saves[0]!.after.documents.neighbor!.frame.zIndex).toBe(2);
    expect(saves[0]!.after.documents[request.targetSheetId]!.frame.zIndex).toBe(1);
    await settle(saves, 0, true);
    expect((await submission.completion).ok).toBe(false);
    expect(result.current.workbook.documents.neighbor!.frame.zIndex).toBe(1);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(result.current.workbook.documents.s!.content).toEqual(saves[0]!.before.documents.s!.content);
    expect(result.current.canUndo).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('persists forward, inverse and redo atomically with stable identity and frame', async () => {
    const { result, request, saves, save} = setup();
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    expect(submission.result).toMatchObject({ ok: true, targetSheetId: request.targetSheetId, origin: { row: 0, column: 0 }, extents: { rowCount: 1, columnCount: 1 } });
    expect(result.current.canUndo).toBe(false);
    await settle(saves, 0);
    expect(await submission.completion).toMatchObject({ ok: true, targetSheetId: request.targetSheetId, origin: { row: 0, column: 0 }, extents: { rowCount: 1, columnCount: 1 } });
    expect(result.current.canUndo).toBe(true);
    expect(saves[0]!.after.documents['00000000-0000-0000-0000-000000000001']!.frame).toMatchObject({ ...request.frame, zIndex: 1 });
    act(() => result.current.commands.undo());
    expect(result.current.canRedo).toBe(false);
    await settle(saves, 1);
    expect(result.current.canRedo).toBe(true);
    expect(saves[1]!.before.documents['00000000-0000-0000-0000-000000000001']).toBeDefined();
    expect(saves[1]!.after.documents['00000000-0000-0000-0000-000000000001']).toBeUndefined();
    act(() => result.current.commands.redo());
    await settle(saves, 2);
    expect(result.current.canUndo).toBe(true);
    expect(saves[2]!.after.documents['00000000-0000-0000-0000-000000000001']!.frame).toMatchObject({ ...request.frame, zIndex: 1 });
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('holds sheet and axis creation behind extraction settlement', async () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '42' } });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const request: ExtractionRequest = {
      sourceSheetId: 's', selection: { kind: 'cells', start: cell, end: cell },
      targetSheetId: '00000000-0000-0000-0000-000000000001', targetName: 'Target', targetRows: ['00000000-0000-0000-0000-000000000002'], targetColumns: ['00000000-0000-0000-0000-000000000003'],
      frame: { position: { x: 30, y: 40 }, size: { width: 300, height: 200 }, zIndex: 2 },
    };
    const save = deferred<Workbook>();
    const api = autosaveClient({
      admitModelLifecycle: async (operationId: Workbook) => receipt(operationId, await save.promise),
      createSheet: vi.fn().mockImplementation(async () => creationReceipt(sheetDocument({ id: 'new', name: 'New', zIndex: 2 }), result.current.commands.currentWorkbook())),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: api }));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => {
      submission = result.current.commands.extractSelection(request);
      result.current.commands.appendRow('s');
      result.current.commands.createSheet('New', { x: 0, y: 0 });
    });
    expect(api.appendRow).not.toHaveBeenCalled();
    expect(api.createSheet).not.toHaveBeenCalled();
    await act(async () => { save.resolve(result.current.workbook); await submission.completion; });
    await waitFor(() => expect(api.appendRow).toHaveBeenCalledOnce());
    await waitFor(() => expect(api.createSheet).toHaveBeenCalledOnce());
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
  });

  it('undoes frame changes before extraction of the sheet', async () => {
    const { result, request, saves} = setup();
    act(() => { result.current.commands.extractSelection(request); });
    await settle(saves, 0);
    act(() => {
      result.current.commands.moveSheetFrame(request.targetSheetId, { x: 99, y: 99 });
      result.current.commands.resizeSheetFrame(request.targetSheetId, { x: 99, y: 99 }, { width: 500, height: 400 });
    });
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => { result.current.commands.undo(); result.current.commands.undo(); });
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
    act(() => result.current.commands.undo());
    await waitFor(() => expect(saves).toHaveLength(2));
    await settle(saves, 1);
    expect(result.current.extractionReplayFailure).toBeUndefined();
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(result.current.canRedo).toBe(true);
  });

  it.each(['missing', 'malformed'])('does not record extraction for a %s admission receipt', async (kind) => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '42' } });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const admit = vi.fn().mockImplementation(async (_before: Workbook, after: Workbook) =>
      kind === 'missing' ? undefined : { workbook: { ...after, documents: null } });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: autosaveClient({ admitModelLifecycle: admit }) }));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection({
      sourceSheetId: 's', selection: { kind: 'cells', start: cell, end: cell },
      targetSheetId: '00000000-0000-0000-0000-000000000001', targetName: 'Target',
      targetRows: ['00000000-0000-0000-0000-000000000002'], targetColumns: ['00000000-0000-0000-0000-000000000003'],
      frame: { position: { x: 30, y: 40 }, size: { width: 300, height: 200 }, zIndex: 2 },
    }); });
    await act(async () => { expect((await submission.completion).ok).toBe(false); });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
    expect(result.current.workbook.documents['00000000-0000-0000-0000-000000000001']).toBeUndefined();
  });
});
