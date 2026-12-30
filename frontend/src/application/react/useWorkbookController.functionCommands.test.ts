import type { CustomFunction } from '@workbook/core/model';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { setCustomFunction } from '@calculation/customFunctions';
import { autosaveClient, deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';

const declaration = { name: 'fibonacci', parameters: [{ name: 'a', type: 'int' as const }, { name: 'b', type: 'int' as const }], body: '=SUM(@a,@b)' };
function fixture() { return workbookWithSheets([sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 1 })]); }

it('recalculates previously unknown callers and downstream cells after saved function edits and deletion', async () => {
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: fixture() }));
  act(() => { result.current.commands.updateCellContent('one', 'A1', '=fibonacci(3,5)'); result.current.commands.updateCellContent('one', 'A2', '=@A[1]+1'); });
  expect(result.current.formulaResults.one.A1.display).toBe('#NAME!');
  await act(async () => { const submission = result.current.commands.setFunction(declaration); expect(submission.result.ok).toBe(true); expect((await submission.completion).ok).toBe(true); });
  expect(result.current.formulaResults.one.A1.display).toBe('8');
  expect(result.current.formulaResults.one.A2.display).toBe('9');
  await act(async () => { const submission = result.current.commands.setFunction({ ...declaration, body: '=SUM(@a,@b,1)' }, 'fibonacci'); expect(submission.result.ok).toBe(true); expect((await submission.completion).ok).toBe(true); });
  expect(result.current.formulaResults.one.A2.display).toBe('10');
  await act(async () => { const submission = result.current.commands.deleteFunction('fibonacci'); expect(submission.result.ok).toBe(true); expect((await submission.completion).ok).toBe(true); });
  expect(result.current.formulaResults.one.A1.display).toBe('#NAME!');
});

it('recalculates hidden body references, rename and invalid bodies without changing caller text', async () => {
  const initial = workbookWithSheets([sheetDocument({ id: 'one', name: 'One', cells: { A1: '2', B1: '=value()', C1: '=@B[1]+1' } })]);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial }));
  act(() => { result.current.commands.updateCellContent('one', 'B1', '=value()'); result.current.commands.updateCellContent('one', 'C1', '=@B[1]+1'); });
  await act(async () => { expect((await result.current.commands.setFunction({ name: 'value', parameters: [], body: '=@One!A[1]' }).completion).ok).toBe(true); });
  expect(result.current.formulaResults.one.C1.display).toBe('3');
  act(() => { result.current.commands.updateCellContent('one', 'A1', '5'); });
  expect(result.current.formulaResults.one.C1.display).toBe('6');
  await act(async () => { expect((await result.current.commands.setFunction({ name: 'renamed', parameters: [], body: '=@One!A[1]' }, 'value').completion).ok).toBe(true); });
  expect(result.current.formulaResults.one.B1.display).toBe('#NAME!');
  await act(async () => { expect((await result.current.commands.setFunction({ name: 'value', parameters: [], body: '=SUM(' }).completion).ok).toBe(true); });
  expect(result.current.formulaResults.one.B1.display).toBe('#PARSE!');
  expect(result.current.workbook.functions?.find((fn) => fn.name === 'value')?.body).toBe('=SUM(');
});

it('recalculates callers only when persisted authority is adopted', async () => {
  const initial = workbookWithSheets([sheetDocument({ id: 'one', name: 'One', cells: { A1: '=fibonacci(3,5)', A2: '=@A[1]+1', A3: '42' } })]);
  const bound = commitCellRawContent(commitCellRawContent(initial, 'one', 'A1', '=fibonacci(3,5)'), 'one', 'A2', '=@A[1]+1');
  const defined = setCustomFunction(bound, declaration);
  if (!defined.ok) throw new Error(defined.error);
  const api = autosaveClient({ loadWorkbook: vi.fn().mockResolvedValue(bound), setFunction: vi.fn(async () => defined.workbook) });
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: bound, apiClient: api }));
  expect(result.current.formulaResults.one.A1.display).toBe('#NAME!');
  let submission: ReturnType<typeof result.current.commands.setFunction>;
  act(() => { submission = result.current.commands.setFunction(declaration); });
  await act(async () => { expect(await submission!.completion).toMatchObject({ ok: true }); });
  expect(result.current.formulaResults.one.A1.display).toBe('8');
  expect(result.current.formulaResults.one.A2.display).toBe('9');
});

it('fences structural, model, creation and history commands while function persistence is pending', async () => {
  const initial = fixture();
  const pending = deferred<never>();
  const api = autosaveClient({ loadWorkbook: vi.fn().mockResolvedValue(initial), setFunction: vi.fn(() => pending.promise) });
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  let submission: ReturnType<typeof result.current.commands.setFunction>;
  act(() => { submission = result.current.commands.setFunction(declaration); });
  await waitFor(() => expect(api.setFunction).toHaveBeenCalled());
  act(() => {
    expect(result.current.commands.setFunction({ ...declaration, name: 'newer' }).result).toEqual({ ok: false, reason: 'pending-model-transition' });
    expect(result.current.commands.deleteFunction('fibonacci').result).toEqual({ ok: false, reason: 'pending-model-transition' });
    expect(api.setFunction).toHaveBeenCalledOnce();
    expect(result.current.commands.deleteSheet('one')).toMatchObject({ ok: false });
    expect(result.current.commands.createSheet('New', { x: 0, y: 0 })).toMatchObject({ ok: false });
    expect(result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] }).result).toMatchObject({ ok: false });
    result.current.commands.undo();
    result.current.commands.redo();
    result.current.retryStartupLoad();
  });
  expect(result.current.workbook.manifest.sheetIds).toEqual(['one']);
  await act(async () => { pending.reject(new Error('offline')); await submission!.completion; });
  expect(result.current.saveStatus).toBe('failed');
});

it('drains a queued cell save before a function mutation without replacing sheet revisions', async () => {
  const initial = fixture();
  const base = persistedWorkbookClient(initial);
  const write = base.writeCells.getMockImplementation()!;
  const held = deferred<void>();
  base.writeCells.mockImplementationOnce(async (...args) => { await held.promise; await write(...args); return { sheets: [{ sheetId: 'one', revision: 1 }] }; });
  const persisted = base.loadWorkbook.getMockImplementation()!;
  base.loadWorkbook.mockImplementation(async () => { const workbook = await persisted(); workbook.documents.one.revision = 1; return workbook; });
  const setFunction = vi.fn(async (before: typeof initial) => {
    const defined = setCustomFunction(before, declaration);
    if (!defined.ok) throw new Error(defined.error);
    return defined.workbook;
  });
  const api = { ...base, setFunction };
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  act(() => { result.current.commands.updateCellContent('one', 'A1', '42'); });
  await waitFor(() => expect(base.writeCells).toHaveBeenCalled());
  let submission: ReturnType<typeof result.current.commands.setFunction>;
  act(() => { submission = result.current.commands.setFunction(declaration); });
  expect(setFunction).not.toHaveBeenCalled();
  await act(async () => { held.resolve(); expect(await submission!.completion).toMatchObject({ ok: true }); });
  expect(base.loadWorkbook).not.toHaveBeenCalled();
  act(() => { result.current.commands.updateCellContent('one', 'A2', '9'); });
  await waitFor(() => expect(base.writeCells).toHaveBeenLastCalledWith([{ sheetId: 'one', revision: 1 }], expect.anything()));
});


it('does not send a function mutation when its original definition is already gone', async () => {
  const initial = fixture();
  const api = persistedWorkbookClient(initial);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  const rename = result.current.commands.setFunction(declaration, 'obsolete');
  const remove = result.current.commands.deleteFunction('obsolete');

  expect(rename.result).toEqual({ ok: false, reason: 'unknown-function' });
  expect(remove.result).toEqual({ ok: false, reason: 'unknown-function' });
  await expect(rename.completion).resolves.toEqual(rename.result);
  await expect(remove.completion).resolves.toEqual(remove.result);
  expect(api.setFunction).not.toHaveBeenCalled();
  expect(api.deleteFunction).not.toHaveBeenCalled();
  expect(result.current.workbook).toBe(initial);
});

it('replays the persisted function lifecycle in order', async () => {
  const initial = fixture();
  const api = persistedWorkbookClient(initial);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  const edited = { ...declaration, body: '=SUM(@a,@b,1)' };
  const renamed = { ...edited, name: 'renamed' };
  await act(async () => { expect((await result.current.commands.setFunction(declaration).completion).ok).toBe(true); });
  await act(async () => { expect((await result.current.commands.setFunction(edited, declaration.name).completion).ok).toBe(true); });
  await act(async () => { expect((await result.current.commands.setFunction(renamed, edited.name).completion).ok).toBe(true); });
  await act(async () => { expect((await result.current.commands.deleteFunction(renamed.name).completion).ok).toBe(true); });
  const check = async (expected: typeof declaration[]) => {
    await waitFor(() => {
      expect(result.current.workbook.functions ?? []).toEqual(expected);
      expect(result.current.saveStatus).toBe('saved');
    });
    expect((await api.loadWorkbook()).functions ?? []).toEqual(expected);
  };
  for (const expected of [[renamed], [edited], [declaration], []]) {
    act(() => result.current.commands.undo());
    await check(expected);
  }
  expect(result.current.canUndo).toBe(false);
  for (const expected of [[declaration], [edited], [renamed], []]) {
    act(() => result.current.commands.redo());
    await check(expected);
  }
  expect(result.current.canRedo).toBe(false);
});

it('restores a deleted non-last declaration in canonical order with a fresh identity', async () => {
  const initial = fixture();
  const api = persistedWorkbookClient(initial);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  const z = { name: 'zebra', parameters: [], body: '=1' };
  const a = { name: 'Alpha', parameters: [], body: '=2' };
  const m = { name: 'middle', parameters: [], body: '=3' };
  for (const fn of [z, a, m]) await act(async () => { expect((await result.current.commands.setFunction(fn).completion).ok).toBe(true); });
  const prior = await api.loadWorkbook();
  const oldId = prior.functionRevisions!.Alpha.id;
  const otherVersion = prior.functionRevisions!.zebra;
  await act(async () => { expect((await result.current.commands.deleteFunction('Alpha').completion).ok).toBe(true); });
  const check = async (names: string[]) => {
    await waitFor(() => {
      expect(result.current.workbook.functions?.map((fn) => fn.name)).toEqual(names);
      expect(result.current.saveStatus).toBe('saved');
    });
    const persisted = await api.loadWorkbook();
    expect(persisted.functions?.map((fn: CustomFunction) => fn.name)).toEqual(names);
    expect(persisted.functionRevisions!.zebra).toEqual(otherVersion);
    return persisted;
  };
  act(() => result.current.commands.undo());
  const restored = await check(['Alpha', 'middle', 'zebra']);
  expect(restored.functionRevisions!.Alpha.id).not.toBe(oldId);
  expect(restored.functionRevisions!.Alpha.revision).toBe(0);
  await act(async () => { expect((await result.current.commands.setFunction(z, 'zebra').completion).ok).toBe(true); });
  expect(result.current.canRedo).toBe(true);
  act(() => result.current.commands.redo());
  await check(['middle', 'zebra']);
  act(() => result.current.commands.undo());
  const again = await check(['Alpha', 'middle', 'zebra']);
  expect(again.functionRevisions!.Alpha.id).not.toBe(restored.functionRevisions!.Alpha.id);
});

it('keeps a saved function and its history cursor when undo persistence rejects, then permits retry', async () => {
  const initial = fixture();
  const api = persistedWorkbookClient(initial);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  await act(async () => { expect((await result.current.commands.setFunction(declaration).completion).ok).toBe(true); });
  const saved = await api.loadWorkbook();
  api.deleteFunction.mockRejectedValueOnce('offline');
  act(() => result.current.commands.undo());
  await waitFor(() => expect(result.current.mutationFailure).toBe('history-save-failed'));
  expect(result.current.workbook.functions).toEqual(saved.functions);
  expect((await api.loadWorkbook()).functionRevisions).toEqual(saved.functionRevisions);
  expect(result.current.canUndo).toBe(true);
  expect(result.current.canRedo).toBe(false);
  act(() => result.current.commands.undo());
  await waitFor(() => expect(result.current.canRedo).toBe(true));
  expect(result.current.workbook.functions ?? []).toEqual([]);
});
