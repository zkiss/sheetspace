import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DataModel, Workbook } from '@workbook/core/model';
import { cellRawContent } from '@workbook/read/queries';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { decodeCellTextLiteral, encodeCellTextLiteral } from '@workbook/core/cellLiteral';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { decodeWorkbookBundle, encodeWorkbookBundle, WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { autosaveClient, deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { creationReceipt, sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from './useWorkbookController';

const receipt = (operationId: string, workbook: Workbook) => ({ operationId, transitionId: 'dd36b1da-89af-4d7d-b81e-17a9c426f6e4', alreadyCommitted: false, workbook });

const model: DataModel = { id: 'model', name: 'Invoice', columns: [
  { id: 'input', name: 'Input', kind: 'manual', type: 'float' },
  { id: 'output', name: 'Output', kind: 'calculated', type: 'float', formula: '=@Input[1]*2' },
] };

function initialWorkbook(): Workbook {
  const first = sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 3, cells: { A1: '3', A2: '5' } });
  const second = sheetDocument({ id: 'two', name: 'Two', rowCount: 1, columnCount: 1, cells: { A1: '7' } });
  const context = workbookWithSheets([first, second]);
  const dependent = sheetDocument({ id: 'dependent', name: 'Dependent', rowCount: 1, columnCount: 1, cells: { A1: prepareUserFormula("=@'One'!A[1]+@'Two'!A[1]", context, 'dependent') } });
  return { ...workbookWithSheets([first, second, dependent]), dataModels: { model } };
}

function bind(workbook: Workbook, sheetId: string): Workbook {
  const result = bindSheetToModel(workbook, sheetId, model.id, () => `${sheetId}-new-column`);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

describe('model lifecycle controller wiring', () => {
  it('rejects a new property conflicting with an ordinary extra before persistence', () => {
    const bound = bind(bind(initialWorkbook(), 'one'), 'two');
    const second = bound.documents.two!;
    const workbook = { ...bound, documents: { ...bound.documents, two: { ...second, content: { ...second.content, columns: [...second.content.columns, 'extra'] }, columnNames: { extra: 'Conflict' } } } };
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const changed: DataModel = { ...model, columns: [...model.columns, { id: 'new', name: 'Conflict', kind: 'manual', type: 'float' }] };

    act(() => expect(result.current.commands.replaceModelDeclaration(changed).result).toEqual({ ok: false, reason: 'invalid-model' }));
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.workbook.dataModels?.model).toEqual(model);
  });

  it('persists column renames and recovers on an exact retry of an ambiguous failure', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const column = workbook.documents.one!.content.columns[0]!;
    const api = autosaveClient({ admitModelLifecycle: vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async (id, _before, after) => receipt(id, after)) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    let first: ReturnType<typeof result.current.commands.renameColumn>;
    act(() => { first = result.current.commands.renameColumn('one', column, ' Revenue '); });
    await expect(first!.completion).resolves.toEqual({ ok: false, reason: 'persistence-failed' });
    await waitFor(() => expect(result.current.workbook.documents.one!.columnNames).toBeUndefined());
    act(() => result.current.commands.retryFailedSaves());
    await waitFor(() => expect(result.current.workbook.documents.one!.columnNames).toEqual({ [column]: 'Revenue' }));
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.admitModelLifecycle!).mock.calls[1]![0]).toEqual(vi.mocked(api.admitModelLifecycle!).mock.calls[0]![0]);
    expect(vi.mocked(api.admitModelLifecycle!).mock.calls[1]![1]).toEqual(vi.mocked(api.admitModelLifecycle!).mock.calls[0]![1]);
  });

  it('creates and persists an unbound model through the lifecycle boundary', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const api = persistedWorkbookClient(workbook);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const declaration: DataModel = { id: 'new-model', name: 'New model', columns: [
      { id: 'manual', name: 'Manual', kind: 'manual', type: 'string' },
      { id: 'calculated', name: 'Calculated', kind: 'calculated', type: 'float', formula: '=1' },
    ] };

    act(() => expect(result.current.commands.addDataModel(declaration).result).toEqual({
      ok: true, value: expect.objectContaining({ dataModels: { 'new-model': declaration } }),
    }));

    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    expect((await api.loadWorkbook()).dataModels).toEqual({ 'new-model': declaration });
  });

  it('rolls back rejected model declarations so retries and later declarations use the prior workbook', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const api = autosaveClient({
      admitModelLifecycle: vi.fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementation(async (id, _before, after) => receipt(id, after)),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const declaration: DataModel = { id: 'new-model', name: 'New model', columns: [
      { id: 'manual', name: 'Manual', kind: 'manual', type: 'string' },
    ] };
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { submission = result.current.commands.addDataModel(declaration); });
    expect(submission!.result.ok).toBe(true);
    await expect(submission!.completion).resolves.toEqual({ ok: false, reason: 'persistence-failed' });
    await waitFor(() => expect(result.current.canRetryFailedSaves).toBe(true));
    expect(result.current.workbook.dataModels).toBeUndefined();
    // Admission is held while the ambiguous operation is unresolved.
    expect(result.current.commands.addDataModel(declaration).result).toEqual({ ok: false, reason: 'pending-model-transition' });
    act(() => result.current.commands.retryFailedSaves());
    await waitFor(() => expect(result.current.workbook.dataModels).toEqual({ 'new-model': declaration }));
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.admitModelLifecycle!).mock.calls[1]![0]).toEqual(vi.mocked(api.admitModelLifecycle!).mock.calls[0]![0]);
  });

  it('keeps a failed ordinary save intact and lets a model draft retry after its prerequisite is repaired', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const api = autosaveClient({
      writeCells: vi.fn().mockRejectedValueOnce(new WorkbookApiError('offline', 500, 'offline')).mockResolvedValue({ sheets: [{ sheetId: 'one', revision: 1 }] }),
      admitModelLifecycle: vi.fn().mockImplementation(async (id, _before, after) => receipt(id, after)),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const declaration: DataModel = { id: 'new-model', name: 'New model', columns: [] };

    act(() => { result.current.commands.updateCellContent('one', 'A1', '9'); });
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    let blocked: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { blocked = result.current.commands.addDataModel(declaration); });
    expect(blocked!.result).toEqual({ ok: false, reason: 'blocked-persistence-prerequisite' });
    await expect(blocked!.completion).resolves.toEqual({ ok: false, reason: 'blocked-persistence-prerequisite' });
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(cellRawContent(result.current.workbook.documents.one!, 'A1')).toBe('9');

    act(() => { result.current.commands.retryFailedSaves(); });
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    let retry: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { retry = result.current.commands.addDataModel(declaration); });
    await expect(retry!.completion).resolves.toMatchObject({ ok: true });
    expect(api.admitModelLifecycle).toHaveBeenCalledOnce();
  });

  it('settles a queued model submission when its running ordinary predecessor fails', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const ordinarySave = deferred<{ sheets: { sheetId: string; revision: number }[] }>();
    const api = autosaveClient({
      writeCells: vi.fn().mockReturnValue(ordinarySave.promise),
      admitModelLifecycle: vi.fn(),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const declaration: DataModel = { id: 'new-model', name: 'New model', columns: [] };

    act(() => { result.current.commands.updateCellContent('one', 'A1', '9'); });
    await waitFor(() => expect(api.writeCells).toHaveBeenCalledOnce());
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { submission = result.current.commands.addDataModel(declaration); });
    expect(submission!.result.ok).toBe(true);
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();

    await act(async () => ordinarySave.reject(new Error('offline')));
    await expect(submission!.completion).resolves.toEqual({ ok: false, reason: 'blocked-persistence-prerequisite' });
    await waitFor(() => expect(result.current.workbook.dataModels).toBeUndefined());
    expect(cellRawContent(result.current.workbook.documents.one!, 'A1')).toBe('9');
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.canRetryFailedSaves).toBe(true);
  });

  it('restores a rejected edit before a subsequent model operation', async () => {
    const workbook = { ...workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]), dataModels: { model } };
    const api = autosaveClient({
      admitModelLifecycle: vi.fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementation(async (id, _before, after) => receipt(id, after)),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const rejected = { ...model, name: 'Rejected name' };
    let failed: ReturnType<typeof result.current.commands.replaceModelDeclaration>;
    act(() => { failed = result.current.commands.replaceModelDeclaration(rejected); });
    await expect(failed!.completion).resolves.toEqual({ ok: false, reason: 'persistence-failed' });
    await waitFor(() => expect(result.current.workbook.dataModels).toEqual({ model }));
    // Admission is held while the ambiguous operation is unresolved.
    expect(result.current.commands.replaceModelDeclaration({ ...model, name: 'Blocked name' }).result).toEqual({ ok: false, reason: 'pending-model-transition' });
    act(() => result.current.commands.retryFailedSaves());
    await waitFor(() => expect(result.current.workbook.dataModels).toEqual({ model: rejected }));

    const later = { ...model, name: 'Saved name' };
    let replacement: ReturnType<typeof result.current.commands.replaceModelDeclaration>;
    act(() => { replacement = result.current.commands.replaceModelDeclaration(later); });
    await expect(replacement!.completion).resolves.toMatchObject({ ok: true });
    expect(vi.mocked(api.admitModelLifecycle!).mock.calls[2]![1].dataModels).toEqual({ model: rejected });
    expect(result.current.workbook.dataModels).toEqual({ model: later });
  });

  it('updates differently sized instances, external dependencies and history through one declaration boundary', async () => {
    const workbook = bind(bind(initialWorkbook(), 'one'), 'two');
    const api = persistedWorkbookClient(workbook);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('one', 'A1', '4'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(result.current.canRedo).toBe(true);
    expect(result.current.contentHistoryFeedback).toBeDefined();

    act(() => result.current.commands.replaceModelDeclaration({ ...model, columns: [
      { ...model.columns[1]!, name: 'Renamed output' }, { ...model.columns[0]!, name: 'Renamed input' },
    ] }));

    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(api.admitModelLifecycle).toHaveBeenCalledTimes(1);
    expect(result.current.formulaResults.one.A1?.display).toBe('6');
    expect(result.current.formulaResults.two.A1?.display).toBe('14');
    expect(result.current.formulaResults.dependent.A1?.display).toBe('10');
    expect(cellRawContent(result.current.workbook.documents.one!, 'B1')).toBe('3');
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
    expect(result.current.contentHistoryFeedback).toBeUndefined();
    const reloaded = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(await api.loadWorkbook()))));
    expect(reloaded.documents.one!.modelFormulaBindings).toEqual(result.current.workbook.documents.one!.modelFormulaBindings);
    expect(reloaded.documents.two!.content.columns).toEqual(result.current.workbook.documents.two!.content.columns);
  });

  it('rejects ordinary writes while a lifecycle transition is pending so a rollback cannot lose them', async () => {
    const workbook = bind(initialWorkbook(), 'one');
    const oldSave = deferred<{ sheets: { sheetId: string; revision: number }[] }>();
    const atomicSave = deferred<Workbook>();
    const calls: string[] = [];
    const api = autosaveClient({
      writeCells: vi.fn().mockImplementationOnce(() => { calls.push('old'); return oldSave.promise; }).mockImplementation(async () => { calls.push('new'); return { sheets: [{ sheetId: 'one', revision: 4 }] }; }),
      updateSheetPosition: vi.fn().mockImplementation(async () => { calls.push('frame'); return { sheetId: 'one', revision: 2 }; }),
      admitModelLifecycle: vi.fn()
        .mockImplementationOnce(async (id: string) => { calls.push('atomic'); return receipt(id, await atomicSave.promise); })
        .mockImplementation(async (id: string, _before: Workbook, after: Workbook) => { calls.push('atomic'); return receipt(id, after); }),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => {
      result.current.commands.updateCellContent('one', 'A1', '9');
      result.current.commands.moveSheetFrame('one', { x: 1, y: 2 });
      result.current.commands.unbindSheetFromModel('one');
      expect(result.current.commands.updateCellContent('one', 'A1', '10')).toEqual({ ok: false, reason: 'pending-model-transition' });
      expect(result.current.commands.moveSheetFrame('one', { x: 3, y: 4 })).toEqual({ ok: false, reason: 'pending-model-transition' });
      result.current.commands.undo();
    });
    expect(calls).toEqual(['old']);
    expect(cellRawContent(result.current.workbook.documents.one!, 'B1')).toBe('18');
    await act(async () => oldSave.resolve({ sheets: [{ sheetId: 'one', revision: 1 }] }));
    await waitFor(() => expect(calls).toEqual(['old', 'frame', 'atomic']));
    const snapshot = vi.mocked(api.admitModelLifecycle!).mock.calls[0][2];
    expect(snapshot.documents.one!.frame.position).toEqual({ x: 1, y: 2 });
    expect(cellRawContent(snapshot.documents.one!, 'A1')).toBe('9');
    await act(async () => atomicSave.reject(new Error('offline')));
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
    expect(calls).toEqual(['old', 'frame', 'atomic']);
    expect(cellRawContent(result.current.workbook.documents.one!, 'A1')).toBe('9');
    // Admission holds the rolled-back binding until the exact operation settles.
    expect(result.current.workbook.documents.one!.modelId).toBe('model');
    act(() => result.current.commands.retryFailedSaves());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(calls).toEqual(['old', 'frame', 'atomic', 'atomic']);
    expect(cellRawContent(result.current.workbook.documents.one!, 'A1')).toBe('9');
    expect(result.current.workbook.documents.one!.modelId).toBeUndefined();
    // The committed unbind materializes the calculated value as a stored literal.
    expect(result.current.formulaResults.one.B1).toBeUndefined();
    expect(cellRawContent(result.current.workbook.documents.one!, 'B1')).toBe('18');
    expect(result.current.workbook.documents.one!.frame.position).toEqual({ x: 1, y: 2 });
  });

  it.each([
    ['delete a sheet', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.deleteSheet('one')],
    ['rename a sheet', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.renameSheet('one', 'Renamed')],
    ['write a cell', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.updateCellContent('one', 'A1', '9')],
    ['write cells', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.writeCells([{ sheetId: 'one', rowId: 'one:row:1', columnId: 'one:column:1', raw: '9' }])],
    ['paste cells', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.pasteCells('one', 'A1', { ok: true, value: { kind: 'external', grid: { rowCount: 1, columnCount: 1, rows: [['9']] } } })],
    ['move cells', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.moveCells('one', 'A1', { sheetId: 'one', dimensions: { rowCount: 1, columnCount: 1 }, cells: [[{ identity: { rowId: 'one:row:1', columnId: 'one:column:1' }, raw: '9' }]] })],
    ['move a frame', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.moveSheetFrame('one', { x: 3, y: 4 })],
    ['resize a frame', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.resizeSheetFrame('one', { x: 3, y: 4 }, { width: 200, height: 100 })],
    ['change visual scale', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.setSheetVisualScale('one', 1.2)],
    ['change z order', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.changeSheetZOrder('one', 'up')],
    ['write number formats', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.writeNumberFormats('one', [{ scope: 'row', targetId: 'one:row:1', properties: { numberFormat: { kind: 'number', precision: 2 } } }])],
    ['write axis sizes', (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.writeAxisSizes('one', [{ axis: 'row', axisId: 'one:row:1', size: 44 }])],
  ])('returns and surfaces the pending rejection for every ordinary mutation command: %s', async (_name, submit) => {
    const save = deferred<Workbook>();
    const workbook = bind(initialWorkbook(), 'one');
    const api = autosaveClient({ admitModelLifecycle: async (id) => receipt(id, await save.promise) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));

    act(() => {
      result.current.commands.unbindSheetFromModel('one');
      expect(submit(result.current.commands)).toEqual({ ok: false, reason: 'pending-model-transition' });
    });
    expect(result.current.mutationFailure).toBe('pending-model-transition');
    expect(result.current.workbook.documents.one).toBeDefined();
    expect(result.current.workbook.documents.one!.modelId).toBeUndefined();
    expect(api.deleteSheet).not.toHaveBeenCalled();

    await act(async () => save.reject(new Error('offline')));
    await waitFor(() => expect(result.current.workbook).toEqual(workbook));
  });

  it.each([
    {
      name: 'bind',
      before: () => initialWorkbook(),
      submit: (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.bindSheetToModel('one', 'model'),
    },
    {
      name: 'unbind',
      before: () => bind(initialWorkbook(), 'one'),
      submit: (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.unbindSheetFromModel('one'),
    },
    {
      name: 'create declaration',
      before: () => workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]),
      submit: (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.addDataModel(model),
    },
    {
      name: 'replace declaration',
      before: () => ({ ...workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]), dataModels: { model } }),
      submit: (commands: ReturnType<typeof useWorkbookController>['commands']) => commands.replaceModelDeclaration({ ...model, name: 'Rejected' }),
    },
  ])('restores the pre-transition workbook after a definite rejection of $name before later lifecycle work', async ({ before: createBefore, submit }) => {
    const save = vi.fn()
      .mockRejectedValueOnce(new WorkbookApiError('conflict', 409, 'model-lifecycle-conflict'))
      .mockImplementation(async (id: string, _before: Workbook, after: Workbook) => receipt(id, after));
    const api = autosaveClient({ admitModelLifecycle: save });
    const workbook = createBefore();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));

    act(() => { submit(result.current.commands); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.workbook).toEqual(workbook));
    expect(result.current.canRetryFailedSaves).toBe(false);

    let later: ReturnType<typeof result.current.commands.addDataModel>;
    const laterModel: DataModel = { id: 'later', name: 'Later', columns: [] };
    act(() => { later = result.current.commands.addDataModel(laterModel); });
    await expect(later!.completion).resolves.toMatchObject({ ok: true });
    expect(save.mock.calls[1]?.[1]).toEqual(workbook);
  });

  it('rejects generic row appends to empty bound sheets across reload and model changes', async () => {
    const empty = sheetDocument({ id: 'empty', name: 'Empty', rowCount: 0, columnCount: 1 });
    const workbook = bind({ ...workbookWithSheets([empty]), dataModels: { model: { ...model, columns: [model.columns[0]!, { ...model.columns[1]!, kind: 'calculated', formula: '=SUM(@A[1])' }] } } }, 'empty');
    const api = persistedWorkbookClient(workbook);
    const first = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => { first.result.current.commands.appendRow('empty'); });
    await waitFor(() => expect(first.result.current.saveStatus).toBe('saved'));
    expect(first.result.current.workbook.documents.empty!.content.rows).toEqual([]);
    const reloaded = await api.loadWorkbook();
    first.unmount();
    const second = renderHook(() => useWorkbookController({ initialWorkbook: reloaded, apiClient: api }));
    act(() => { second.result.current.commands.appendRow('empty'); });
    await waitFor(() => expect(second.result.current.saveStatus).toBe('saved'));
    expect(second.result.current.workbook.documents.empty!.content.rows).toEqual([]);
    act(() => second.result.current.commands.replaceModelDeclaration({ ...model, columns: [model.columns[0]!, { id: 'output', name: 'Output', kind: 'manual', type: 'float' }] }));
    await waitFor(() => expect(second.result.current.saveStatus).toBe('saved'));
    act(() => { second.result.current.commands.appendRow('empty'); });
    await waitFor(() => expect(second.result.current.saveStatus).toBe('saved'));
    expect(second.result.current.workbook.documents.empty!.content.rows).toEqual([]);
  });

  it('preserves history for no-ops and rejected commands and freezes literal text and errors on unbind', () => {
    const workbook = initialWorkbook();
    workbook.dataModels = { model: { ...model, columns: [model.columns[0]!, { ...model.columns[1]!, kind: 'calculated', type: 'string', formula: '="=literal"' }] } };
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook }));
    act(() => result.current.commands.updateCellContent('one', 'A1', '8'));
    expect(result.current.canUndo).toBe(true);
    act(() => {
      expect(result.current.commands.bindSheetToModel('missing', 'model').result).toEqual({ ok: false, reason: 'unknown-sheet' });
      result.current.commands.unbindSheetFromModel('one');
    });
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.commands.bindSheetToModel('one', 'model'));
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.commands.updateCellContent('one', 'A1', '9'));
    act(() => result.current.commands.bindSheetToModel('one', 'model'));
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.commands.unbindSheetFromModel('one'));
    expect(decodeCellTextLiteral(cellRawContent(result.current.workbook.documents.one!, 'B1')!)).toBe('=literal');
    expect(result.current.formulaResults.one.B1).toBeUndefined();
    const envelope = encodeCellTextLiteral('user envelope');
    act(() => result.current.commands.updateCellContent('one', 'A1', encodeCellTextLiteral(envelope)));
    expect(decodeCellTextLiteral(cellRawContent(result.current.workbook.documents.one!, 'A1')!)).toBe(envelope);
  });

  it('rejects lifecycle changes while an axis request is unsettled without invalidating history', async () => {
    const append = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
    const api = autosaveClient({ appendRow: () => append.promise });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initialWorkbook(), apiClient: api }));
    act(() => result.current.commands.updateCellContent('one', 'A1', '8'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => { result.current.commands.appendRow('one'); });
    act(() => expect(result.current.commands.bindSheetToModel('one', 'model').result).toEqual({ ok: false, reason: 'pending-axis-creation' }));
    expect(result.current.canUndo).toBe(true);
    await act(async () => append.resolve({ sheetId: 'one', revision: 1, rowCount: 3, rowId: 'server-row' }));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(result.current.workbook.documents.one!.modelId).toBeUndefined();
  });

  it('rejects lifecycle changes while an axis failure remains unresolved', async () => {
    const appendRow = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ sheetId: 'one', revision: 2, rowCount: 3, rowId: 'server-row' });
    const api = autosaveClient({ appendRow, admitModelLifecycle: vi.fn() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initialWorkbook(), apiClient: api }));
    act(() => result.current.commands.updateCellContent('one', 'A1', '8'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.appendRow('one'));
    await waitFor(() => expect(result.current.saveStatus).toBe('failed'));

    act(() => expect(result.current.commands.bindSheetToModel('one', 'model').result).toEqual({ ok: false, reason: 'pending-axis-creation' }));
    expect(result.current.canUndo).toBe(true);
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
    expect(result.current.workbook.documents.one!.modelId).toBeUndefined();

    act(() => result.current.commands.appendRow('one'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(appendRow).toHaveBeenCalledTimes(2);
  });

  it('holds new sheet and axis requests behind a pending structural save without dropping them', async () => {
    const save = deferred<Workbook>();
    const workbook = bind(initialWorkbook(), 'one');
    const api = autosaveClient({
      admitModelLifecycle: async (id) => receipt(id, await save.promise),
      createSheet: vi.fn().mockImplementation(async () => creationReceipt(sheetDocument({ id: 'new', name: 'New', zIndex: 2 }), result.current.commands.currentWorkbook())),
    });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => {
      result.current.commands.unbindSheetFromModel('one');
      expect(result.current.commands.bindSheetToModel('two', 'model').result).toEqual({ ok: false, reason: 'pending-model-transition' });
      result.current.commands.appendRow('one');
      result.current.commands.createSheet('New', { x: 0, y: 0 });
    });
    expect(api.appendRow).not.toHaveBeenCalled();
    expect(api.createSheet).not.toHaveBeenCalled();
    await act(async () => save.resolve(result.current.workbook));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(api.appendRow).toHaveBeenCalledTimes(1);
    expect(api.createSheet).toHaveBeenCalledTimes(1);
    expect(result.current.workbook.documents.one!.content.rows.slice(-1)[0]).toBe('row-appended');
    expect(result.current.workbook.documents.new).toBeDefined();
    expect(cellRawContent(result.current.workbook.documents.one!, 'B1')).toBe('6');
  });

  it('rejects structural changes after a same-turn sheet creation and preserves the pending sheet', async () => {
    const creation = deferred<ReturnType<typeof creationReceipt>>();
    const api = autosaveClient({ createSheet: () => creation.promise });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initialWorkbook(), apiClient: api }));
    act(() => {
      result.current.commands.createSheet('New', { x: 0, y: 0 });
      expect(result.current.commands.bindSheetToModel('one', 'model').result).toEqual({ ok: false, reason: 'pending-sheet-creation' });
    });
    await act(async () => creation.resolve(creationReceipt(sheetDocument({ id: 'new', name: 'New', zIndex: 2 }), result.current.workbook)));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(result.current.workbook.documents.new).toBeDefined();
  });
});
