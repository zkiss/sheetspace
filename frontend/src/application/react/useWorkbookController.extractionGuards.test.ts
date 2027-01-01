import { scopedTestLifecycle } from '@test-support/apiClients';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { autosaveClient, deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { seedTestWorkbook } from '@test-support/testWorkbookSeed';
import { creationReceipt, sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellIdentityAt, cellIdentityKey } from '@workbook/core/cellIdentity';
import { cellRawContent } from '@workbook/read/queries';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { calculationProjection } from '@workbook/read/calculationProjection';
import type { ExtractionRequest } from '@application/core/extractionPreparation';
import type { DataModel, SheetDocument, Workbook } from '@workbook/core/model';
import { useWorkbookController } from '@test-support/testWorkbookController';

const receipt = (before: unknown, workbook: Workbook) => scopedTestLifecycle(before as Workbook, workbook);

function fixture() {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 });
  const cell = cellIdentityAt(sheet.content, 'A1')!;
  const request = {
    sourceSheetId: 's', selection: { kind: 'cells' as const, start: cell, end: cell },
    targetSheetId: '00000000-0000-0000-0000-000000000001', targetName: 'Target',
    targetRows: ['00000000-0000-0000-0000-000000000002'], targetColumns: ['00000000-0000-0000-0000-000000000003'],
    frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 },
  };
  return { sheet, request };
}

const model = (formula: string): DataModel => ({ id: 'model', name: 'Model', columns: [
  { id: 'input', name: 'Input', kind: 'manual', type: 'float' },
  { id: 'output', name: 'Output', kind: 'calculated', type: 'float', formula },
] });

/** A workbook whose `bound` sheet is bound through the lifecycle route. */
function boundWorkbook(formula: string, sheets: SheetDocument[]): Workbook {
  const declaration = model(formula);
  const context: Workbook = { ...workbookWithSheets(sheets), dataModels: { model: declaration } };
  const result = bindSheetToModel(context, 'bound', declaration.id, () => 'unused-column');
  if (!result.ok) throw new Error(result.reason);
  return seedTestWorkbook(result.value);
}

const target = {
  targetSheetId: '00000000-0000-0000-0000-000000000001', targetName: 'Target',
  targetRows: ['00000000-0000-0000-0000-000000000002'], targetColumns: ['00000000-0000-0000-0000-000000000003'],
  frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 },
};

function requestFor(workbook: Workbook, sourceSheetId: string, address: string): ExtractionRequest {
  const cell = cellIdentityAt(workbook.documents[sourceSheetId]!.content, address)!;
  return { sourceSheetId, selection: { kind: 'cells', start: cell, end: cell }, ...target };
}

describe('extraction admission', () => {
  it('replays extraction with induced model-bound dependent ordering', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 2, columnCount: 2, cells: { A1: '0', A2: '1' } });
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '0' } });
    let workbook = boundWorkbook('=@A[1]*2', [bound, source]);
    const document = workbook.documents.bound!;
    const key = cellIdentityKey(cellIdentityAt(document.content, 'A1')!);
    workbook = { ...workbook, documents: { ...workbook.documents, bound: { ...document, sorting: [{ columnId: document.content.columns[0]!, direction: 'ascending' }], content: { ...document.content, cells: { ...document.content.cells, [key]: prepareUserFormula('=@Source!A[#1]', workbook, 'bound') } } } } };
    const request = requestFor(workbook, 'source', 'A1');
    const calculate = (value: Workbook) => new FormulaCalculation().updateStored(calculationProjection(value), value, { kind: 'structure' });
    expect(calculate(workbook).bound!.A1).toMatchObject({ kind: 'number', value: 0 });
    const api = persistedWorkbookClient(workbook);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    await act(async () => { await result.current.commands.extractSelection(request).completion; });
    expect(cellRawContent(result.current.workbook.documents.source!, 'A1')).toBeUndefined();
    expect(result.current.workbook.documents.bound!.content.rows).toEqual([...document.content.rows].reverse());
    expect(calculate(result.current.workbook).bound!.A2).toMatchObject({ kind: 'blank' });
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(result.current.workbook.documents.bound!.content.rows).toEqual(document.content.rows);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(cellRawContent(result.current.workbook.documents.source!, 'A1')).toBe('0');
    act(() => result.current.commands.redo());
    await waitFor(() => expect(result.current.canRedo).toBe(false));
    expect(result.current.workbook.documents.bound!.content.rows).toEqual([...document.content.rows].reverse());
  });
  it('settles extraction and active orders together and replays the recorded order', async () => {
    const { sheet, request } = fixture();
    const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 1, cells: { A1: '2', A2: '1' } });
    const sorted = { ...other, sorting: [{ columnId: other.content.columns[0]!, direction: 'ascending' as const }] };
    const initial = workbookWithSheets([sheet, sorted]);
    const api = persistedWorkbookClient(initial);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    expect(submission.result.ok && submission.result.workbook.documents.other!.content.rows).toEqual([...other.content.rows].reverse());
    await act(async () => { await submission.completion; });
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(result.current.workbook.documents.other!.content.rows).toEqual(other.content.rows);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    act(() => result.current.commands.redo());
    await waitFor(() => expect(result.current.canRedo).toBe(false));
    expect(result.current.workbook.documents.other!.content.rows).toEqual([...other.content.rows].reverse());
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
  });

  it('rolls back extraction and sorted orders together on definite failure', async () => {
    const { sheet, request } = fixture();
    const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 1, cells: { A1: '2', A2: '1' } });
    const sorted = { ...other, sorting: [{ columnId: other.content.columns[0]!, direction: 'ascending' as const }] };
    const api = autosaveClient({ admitModelLifecycle: vi.fn().mockRejectedValue(new WorkbookApiError('conflict', 409, 'model-lifecycle-conflict')), loadWorkbook: async () => { throw new Error('reload unavailable'); } });
    const publication = vi.fn();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet, sorted]), apiClient: api }));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request, publication); });
    await act(async () => expect(await submission.completion).toEqual({ ok: false, reason: 'persistence-failed' }));
    expect(result.current.workbook.documents.other!.content.rows).toEqual(other.content.rows);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(publication.mock.calls.map((call) => call[2])).toEqual(['optimistic', 'rollback']);
    expect(result.current.canUndo).toBe(false);
  });

  it('rejects an oversized final sorted extraction without publication or persistence', async () => {
    const { sheet, request } = fixture();
    const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 1, cells: { A1: '2', A2: '1' } });
    const sorted = { ...other, name: 'x'.repeat(9 * 1024 * 1024), sorting: [{ columnId: other.content.columns[0]!, direction: 'ascending' as const }] };
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const publication = vi.fn();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet, sorted]), apiClient: api }));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request, publication); });
    expect(submission.result).toEqual({ ok: false, reason: 'extraction-history-too-large' });
    expect(await submission.completion).toEqual(submission.result);
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(publication).not.toHaveBeenCalled();
    expect(result.current.workbook.documents.other!.content.rows).toEqual(other.content.rows);
  });

  it('replays an ordinary edit adjacent to extraction that removes the last sort criterion', async () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 2, cells: { A1: '2', A2: '1' } });
    const sorted = { ...sheet, sorting: [{ columnId: sheet.content.columns[0]!, direction: 'ascending' as const }] };
    const request: ExtractionRequest = { sourceSheetId: 's', selection: { kind: 'columns', start: sheet.content.columns[0]!, end: sheet.content.columns[0]! }, ...target, targetRows: [target.targetRows[0]!, '00000000-0000-0000-0000-000000000004'] };
    const initial = workbookWithSheets([sorted]);
    const api = persistedWorkbookClient(initial);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    await act(async () => { await result.current.commands.extractSelection(request).completion; });
    expect(result.current.workbook.documents.s!.sorting).toEqual([]);
    act(() => { result.current.commands.updateCellContent('s', 'A1', '7'); });
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(api.writeCells).toHaveBeenCalledTimes(1);
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(cellRawContent(result.current.workbook.documents.s!, 'A1')).toBeUndefined());
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined());
    expect(result.current.workbook.documents.s!.content.rows).toEqual(sheet.content.rows);
    expect(result.current.workbook.documents.s!.sorting).toEqual(sorted.sorting);
    act(() => result.current.commands.redo());
    await waitFor(() => expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined());
    expect(result.current.workbook.documents.s!.content.rows).toEqual(sheet.content.rows);
    expect(cellRawContent(result.current.workbook.documents.s!, 'A1')).toBeUndefined();
    act(() => result.current.commands.redo());
    await waitFor(() => expect(cellRawContent(result.current.workbook.documents.s!, 'A1')).toBe('7'));
    expect(result.current.workbook.documents.s!.content.rows).toEqual(sheet.content.rows);
  });

  it('rejects pending axis and sheet creations without consuming history', async () => {
    const { sheet, request } = fixture();
    const axis = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
    const creation = deferred<ReturnType<typeof creationReceipt>>();
    const api = autosaveClient({ admitModelLifecycle: vi.fn(), appendRow: () => axis.promise, createSheet: () => creation.promise });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: api }));
    act(() => result.current.commands.updateCellContent('s', 'A1', '1'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.appendRow('s'));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    expect(submission.result).toEqual({ ok: false, reason: 'pending-axis-creation' });
    expect(await submission.completion).toEqual(submission.result);
    expect(result.current.canUndo).toBe(false);
    await act(async () => axis.resolve({ sheetId: 's', revision: 1, rowCount: 2, rowId: 'new-row' }));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(result.current.canUndo).toBe(true);
    act(() => {
      result.current.commands.createSheet('New', { x: 0, y: 0 });
      submission = result.current.commands.extractSelection(request);
    });
    expect(submission.result).toEqual({ ok: false, reason: 'pending-sheet-creation' });
    expect(await submission.completion).toEqual(submission.result);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    await act(async () => creation.resolve(creationReceipt(sheetDocument({ id: 'new', name: 'New', zIndex: 2 }), result.current.workbook)));
  });

  it('rejects a second extraction while a lifecycle submission is pending', async () => {
    const { sheet, request } = fixture();
    const save = deferred<Workbook>();
    const api = autosaveClient({ admitModelLifecycle: vi.fn().mockImplementation(async (operationId: Workbook) => receipt(operationId, await save.promise)) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: api }));
    let first!: ReturnType<typeof result.current.commands.extractSelection>;
    let second!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => {
      first = result.current.commands.extractSelection(request);
      second = result.current.commands.extractSelection({ ...request, targetSheetId: '00000000-0000-0000-0000-000000000004', targetName: 'Second', targetRows: ['00000000-0000-0000-0000-000000000005'], targetColumns: ['00000000-0000-0000-0000-000000000006'] });
    });
    expect(second.result).toEqual({ ok: false, reason: 'pending-model-transition' });
    expect(await second.completion).toEqual(second.result);
    expect(result.current.workbook.documents['00000000-0000-0000-0000-000000000004']).toBeUndefined();
    await waitFor(() => expect(api.admitModelLifecycle).toHaveBeenCalledOnce());
    await act(async () => { save.resolve(result.current.workbook); await first.completion; });
    expect(result.current.canUndo).toBe(true);
  });
});

describe('blocked history feedback', () => {
  it('reports a held axis creation for an order replay without sending a replay', async () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 });
    const axis = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
    const api = autosaveClient({ appendRow: vi.fn(() => axis.promise) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: api }));
    act(() => result.current.commands.shiftAxis('s', 'row', [sheet.content.rows[0]!], 1));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    const writes = vi.mocked(api.writeAxisOrder).mock.calls.length;
    act(() => result.current.commands.appendRow('s'));
    expect(result.current.canUndo).toBe(false);
    const before = result.current.workbook;
    act(() => result.current.commands.undo());
    expect(result.current.orderReplayFailure).toBe('pending-axis-creation');
    expect(result.current.workbook).toBe(before);
    expect(api.writeAxisOrder).toHaveBeenCalledTimes(writes);
    await act(async () => axis.resolve({ sheetId: 's', revision: 2, rowCount: 3, rowId: 'new-row' }));
    await waitFor(() => expect(result.current.canUndo).toBe(true));
  });

  it('reports a held transition for extraction replay without another submission', async () => {
    const { sheet, request } = fixture();
    const save = deferred<Workbook>();
    const api = autosaveClient({ admitModelLifecycle: vi.fn().mockImplementationOnce(async (before: Workbook, after: Workbook) => receipt(before, after)).mockImplementationOnce(() => save.promise) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: api }));
    let extraction!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { extraction = result.current.commands.extractSelection(request); });
    await act(async () => { await extraction.completion; });
    let rename!: ReturnType<typeof result.current.commands.renameColumn>;
    act(() => { rename = result.current.commands.renameColumn('s', sheet.content.columns[0]!, 'Renamed'); });
    await waitFor(() => expect(api.admitModelLifecycle).toHaveBeenCalledTimes(2));
    expect(result.current.canUndo).toBe(false);
    const before = result.current.workbook;
    act(() => result.current.commands.undo());
    expect(result.current.extractionReplayFailure).toBe('pending-model-transition');
    expect(result.current.workbook).toBe(before);
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(2);
    await act(async () => { save.resolve(result.current.workbook); await rename.completion; });
  });
});

describe('extraction protected rejection', () => {
  it('releases history after a definite server rejection of extraction', async () => {
    const { sheet, request } = fixture();
    const api = autosaveClient({ admitModelLifecycle: vi.fn().mockRejectedValue(new WorkbookApiError('conflict', 409, 'model-lifecycle-conflict')), loadWorkbook: async () => { throw new Error('reload unavailable'); } });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: api }));
    act(() => result.current.commands.updateCellContent('s', 'A1', '1'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });
    await act(async () => expect(await attempt.completion).toEqual({ ok: false, reason: 'persistence-failed' }));
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRetryFailedSaves).toBe(true);
    expect(result.current.saveStatus).toBe('failed');
  });

  it('rejects extraction that would rewrite a sheet with an unfinished entry draft', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '3' } });
    const workbook = boundWorkbook('=@A[1]*2', [bound, source]);
    const request = requestFor(workbook, 'source', 'A1');
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('bound', 'A1', '=@Source!A[1]'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.changeEntryField('bound', 'input', '5'));
    const before = result.current.workbook;

    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });

    expect(attempt.result).toEqual({ ok: false, reason: 'pending-model-transition' });
    expect(await attempt.completion).toEqual(attempt.result);
    expect(result.current.workbook).toBe(before);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(result.current.entrySessions.bound!.draft.fields.input!.raw).toBe('5');
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.canUndo).toBe(true);
  });

  it('rejects extraction undo that would rewrite a sheet with an unfinished entry draft', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '3' } });
    const workbook = boundWorkbook('=@A[1]*2', [bound, source]);
    const request = requestFor(workbook, 'source', 'A1');
    const api = autosaveClient({ admitModelLifecycle: vi.fn().mockImplementation(async (_before: Workbook, after: Workbook) => receipt(_before, after)) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('bound', 'A1', '=@Source!A[1]'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    let extraction!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { extraction = result.current.commands.extractSelection(request); });
    await act(async () => { await extraction.completion; });
    act(() => result.current.commands.changeEntryField('bound', 'input', '5'));
    const before = result.current.workbook;

    act(() => result.current.commands.undo());

    expect(result.current.extractionReplayFailure).toBe('pending-model-transition');
    expect(result.current.workbook).toBe(before);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
    expect(result.current.entrySessions.bound!.draft.fields.input!.raw).toBe('5');
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    expect(result.current.canUndo).toBe(true);
  });

  it('allows extraction undo when an unfinished entry belongs to an unchanged sheet', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '3' } });
    const workbook = boundWorkbook('=@A[1]*2', [bound, source]);
    const request = requestFor(workbook, 'source', 'A1');
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook }));
    await act(async () => { expect((await result.current.commands.extractSelection(request).completion).ok).toBe(true); });
    act(() => result.current.commands.changeEntryField('bound', 'input', '5'));

    act(() => result.current.commands.undo());

    await waitFor(() => expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined());
    expect(result.current.extractionReplayFailure).toBeUndefined();
    expect(result.current.entrySessions.bound!.draft.fields.input!.raw).toBe('5');
    await waitFor(() => expect(result.current.canRedo).toBe(true));
  });

  it('rejects extraction of a model-bound sheet holding an unfinished entry draft', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '3' } });
    const workbook = boundWorkbook('=SUM(@A[1])', [bound]);
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const request = requestFor(workbook, 'bound', 'A1');
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('bound', 'A1', '8'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    const before = result.current.workbook;

    act(() => result.current.commands.changeEntryField('bound', 'input', '5'));
    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });

    expect(attempt.result).toEqual({ ok: false, reason: 'protected-source' });
    expect(await attempt.completion).toEqual(attempt.result);
    expect(result.current.workbook).toBe(before);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.entrySessions.bound!.draft.fields.input!.raw).toBe('5');
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.commands.undo());
    expect(cellRawContent(result.current.workbook.documents.bound!, 'A1')).toBe('3');
    act(() => result.current.commands.redo());
    expect(cellRawContent(result.current.workbook.documents.bound!, 'A1')).toBe('8');
  });

  it('rejects extraction while an admission is in flight on an affected sheet, until the admission settles', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '3' } });
    const workbook = boundWorkbook('=@A[1]*2', [bound, source]);
    const request = requestFor(workbook, 'source', 'A1');
    const admission = deferred<{ rowId: string; workbook: Workbook; receipt: { rowId: string; cells: { rowId: string; columnId: string; content: string }[]; sheets: { sheetId: string; revision: number }[] } }>();
    let admitRowId = '';
    const api = autosaveClient({
      loadWorkbook: vi.fn().mockImplementation(async () => result.current.workbook),
      admitRecord: vi.fn().mockImplementation((_sheetId: string, request: { rowId: string }) => { admitRowId = request.rowId; return admission.promise; }),
      admitModelLifecycle: vi.fn().mockImplementation(async (_before: Workbook, after: Workbook) => receipt(_before, after)),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('source', 'A1', '8'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.updateCellContent('bound', 'A1', '=@Source!A[1]'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));

    act(() => result.current.commands.changeEntryField('bound', 'input', '5'));
    let submission!: Promise<unknown>;
    act(() => { submission = result.current.commands.submitEntryDraft('bound'); });
    await waitFor(() => expect(api.admitRecord).toHaveBeenCalledTimes(1));

    const before = result.current.workbook;
    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });

    expect(attempt.result).toEqual({ ok: false, reason: 'pending-model-transition' });
    expect(await attempt.completion).toEqual(attempt.result);
    expect(result.current.workbook).toBe(before);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.mutationFailure).toBe('pending-model-transition');
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.commands.undo());
    expect(result.current.mutationFailure).toBe('pending-model-transition');
    expect(result.current.workbook).toBe(before);
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();

    const admitted = result.current.workbook.documents.bound!;
    await act(async () => {
      const inputColumn = admitted.modelColumnBindings!.input;
      const cell = { rowId: admitRowId, columnId: inputColumn, content: '5' };
      const receipt = { rowId: admitRowId, cells: [cell], sheets: [{ sheetId: 'bound', revision: admitted.revision + 1 }] };
      admission.resolve({ rowId: admitRowId, receipt, workbook: { ...result.current.workbook, documents: { ...result.current.workbook.documents, bound: { ...admitted, revision: admitted.revision + 1, content: { ...admitted.content, rows: [...admitted.content.rows, admitRowId], cells: { ...admitted.content.cells, [cellIdentityKey(cell)]: '5' } } } } } });
      await submission;
    });
    expect(result.current.canUndo).toBe(true);
    let retry!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { retry = result.current.commands.extractSelection(request); });
    expect(retry.result.ok).toBe(true);
    await act(async () => { await retry.completion; });
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    expect(cellRawContent(result.current.workbook.documents.bound!, 'A1')).toBeDefined();
    expect(projectStoredFormula(cellRawContent(result.current.workbook.documents.bound!, 'A1')!, result.current.workbook, 'bound').text).toBe('=@Target!A[1]');
  });

  it('fences extraction on unrelated sheets until full-workbook admission settles', async () => {
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '3' } });
    const workbook = boundWorkbook('=@A[1]*2', [bound, source]);
    const request = requestFor(workbook, 'source', 'A1');
    const admission = deferred<{ rowId: string; workbook: Workbook; receipt: { rowId: string; cells: { rowId: string; columnId: string; content: string }[]; sheets: { sheetId: string; revision: number }[] } }>();
    let admitRowId = '';
    const api = autosaveClient({
      loadWorkbook: vi.fn().mockResolvedValue(workbook),
      admitRecord: vi.fn().mockImplementation((_sheetId: string, request: { rowId: string }) => { admitRowId = request.rowId; return admission.promise; }),
      admitModelLifecycle: vi.fn().mockImplementation(async (_before: Workbook, after: Workbook) => receipt(_before, after)),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));

    act(() => result.current.commands.changeEntryField('bound', 'input', '5'));
    let submission!: Promise<unknown>;
    act(() => { submission = result.current.commands.submitEntryDraft('bound'); });
    await waitFor(() => expect(api.admitRecord).toHaveBeenCalledTimes(1));

    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });
    expect(attempt.result).toMatchObject({ ok: false, reason: 'pending-model-transition' });
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();

    const admitted = result.current.workbook.documents.bound!;
    await act(async () => {
      admission.resolve({ rowId: admitRowId, receipt: { rowId: admitRowId, cells: [{ rowId: admitRowId, columnId: admitted.modelColumnBindings!.input!, content: '5' }], sheets: [{ sheetId: 'bound', revision: admitted.revision + 1 }] }, workbook: { ...workbook, documents: { ...workbook.documents, bound: { ...admitted, revision: admitted.revision + 1, content: { ...admitted.content, rows: [...admitted.content.rows, admitRowId] } } } } });
      await submission;
    });
    act(() => { attempt = result.current.commands.extractSelection(request); });
    await act(async () => { await attempt.completion; });
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
  });

  it('rejects extraction that would rewrite a model-owned calculated formula', async () => {
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '3' } });
    const bound = sheetDocument({ id: 'bound', name: 'Bound', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const workbook = boundWorkbook('=@Source!A[1]*2', [bound, source]);
    const request = requestFor(workbook, 'source', 'A1');
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('bound', 'A1', '5'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    const before = result.current.workbook;

    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });

    expect(attempt.result).toEqual({ ok: false, reason: 'protected-model-formula' });
    expect(await attempt.completion).toEqual(attempt.result);
    expect(result.current.workbook).toBe(before);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.canUndo).toBe(true);
  });

  it('rejects extraction that would split a referenced range', async () => {
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 2, cells: { A1: '3', B1: '4' } });
    const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 1, columnCount: 1 });
    const workbook = workbookWithSheets([source, other]);
    const request = requestFor(workbook, 'source', 'A1');
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('other', 'A1', '=SUM(@Source!A[1]:B[1])'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.updateCellContent('source', 'B1', '9'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    const before = result.current.workbook;

    let attempt!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { attempt = result.current.commands.extractSelection(request); });

    expect(attempt.result).toEqual({ ok: false, reason: 'unrepresentable-range' });
    expect(await attempt.completion).toEqual(attempt.result);
    expect(result.current.workbook).toBe(before);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.commands.redo());
    expect(cellRawContent(result.current.workbook.documents.source!, 'B1')).toBe('9');
  });
});
