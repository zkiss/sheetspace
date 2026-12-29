import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { setCustomFunction } from '@calculation/customFunctions';
import { autosaveClient, deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from './useWorkbookController';

const declaration = { name: 'fibonacci', parameters: [{ name: 'a', type: 'int' as const }, { name: 'b', type: 'int' as const }], body: '=SUM(@a,@b)' };
function fixture() { return workbookWithSheets([sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 1 })]); }

it('recalculates previously unknown callers and downstream cells after local function edits and deletion', () => {
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: fixture() }));
  act(() => { result.current.commands.updateCellContent('one', 'A1', '=fibonacci(3,5)'); result.current.commands.updateCellContent('one', 'A2', '=@A[1]+1'); });
  expect(result.current.formulaResults.one.A1.display).toBe('#NAME!');
  act(() => { expect(result.current.commands.setFunction(declaration).result.ok).toBe(true); });
  expect(result.current.formulaResults.one.A1.display).toBe('8');
  expect(result.current.formulaResults.one.A2.display).toBe('9');
  act(() => { expect(result.current.commands.setFunction({ ...declaration, body: '=SUM(@a,@b,1)' }, 'fibonacci').result.ok).toBe(true); });
  expect(result.current.formulaResults.one.A2.display).toBe('10');
  act(() => { expect(result.current.commands.deleteFunction('fibonacci').result.ok).toBe(true); });
  expect(result.current.formulaResults.one.A1.display).toBe('#NAME!');
});

it('recalculates hidden body references, rename and invalid bodies without changing caller text', () => {
  const initial = workbookWithSheets([sheetDocument({ id: 'one', name: 'One', cells: { A1: '2', B1: '=value()', C1: '=@B[1]+1' } })]);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial }));
  act(() => { result.current.commands.updateCellContent('one', 'B1', '=value()'); result.current.commands.updateCellContent('one', 'C1', '=@B[1]+1'); result.current.commands.setFunction({ name: 'value', parameters: [], body: '=@One!A[1]' }); });
  expect(result.current.formulaResults.one.C1.display).toBe('3');
  act(() => { result.current.commands.updateCellContent('one', 'A1', '5'); });
  expect(result.current.formulaResults.one.C1.display).toBe('6');
  act(() => { result.current.commands.setFunction({ name: 'renamed', parameters: [], body: '=@One!A[1]' }, 'value'); });
  expect(result.current.formulaResults.one.B1.display).toBe('#NAME!');
  act(() => { result.current.commands.setFunction({ name: 'value', parameters: [], body: '=SUM(' }); });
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

it('drains a queued cell save before capturing authority and uses receipt revisions for later writes', async () => {
  const initial = fixture();
  const base = persistedWorkbookClient(initial);
  const write = base.writeCells.getMockImplementation()!;
  const held = deferred<void>();
  base.writeCells.mockImplementationOnce(async (...args) => { await held.promise; return write(...args); });
  const persisted = base.loadWorkbook.getMockImplementation()!;
  base.loadWorkbook.mockImplementation(async () => { const workbook = await persisted(); workbook.documents.one.revision = 1; return workbook; });
  const setFunction = vi.fn(async (before: typeof initial) => {
    const defined = setCustomFunction(before, declaration);
    if (!defined.ok) throw new Error(defined.error);
    const workbook = structuredClone(defined.workbook);
    workbook.documents.one.revision = 7;
    return workbook;
  });
  const api = { ...base, setFunction };
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
  act(() => { result.current.commands.updateCellContent('one', 'A1', '42'); });
  await waitFor(() => expect(base.writeCells).toHaveBeenCalled());
  let submission: ReturnType<typeof result.current.commands.setFunction>;
  act(() => { submission = result.current.commands.setFunction(declaration); });
  expect(setFunction).not.toHaveBeenCalled();
  await act(async () => { held.resolve(); expect(await submission!.completion).toMatchObject({ ok: true }); });
  expect(setFunction.mock.calls[0][0].documents.one.revision).toBeGreaterThan(initial.documents.one.revision);
  act(() => { result.current.commands.updateCellContent('one', 'A2', '9'); });
  await waitFor(() => expect(base.writeCells).toHaveBeenLastCalledWith([{ sheetId: 'one', revision: 7 }], expect.anything()));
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
