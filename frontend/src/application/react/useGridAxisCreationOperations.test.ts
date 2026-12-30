import { act, renderHook, waitFor } from '@testing-library/react';
import { useCallback, useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useGridAxisCreationOperations } from './useGridAxisCreationOperations';
import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import { workbookApi, type WorkbookApi } from '@infrastructure/persistence/workbookApi';
import type { SetWorkbook } from '@calculation/workbookCalculation';
import { positionedSheet, workbookWithSheets } from '@test-support/workbookFactories';
import { deferred } from '@test-support/apiClients';

function renderAxisOperations({
  apiClient = {},
  useDefaultApi = false,
  bound = false,
}: {
  apiClient?: Partial<WorkbookApi>;
  useDefaultApi?: boolean;
  bound?: boolean;
} = {}) {
  const sheet = { ...positionedSheet('sheet-inputs', 'Inputs', { x: 10, y: 20 }), revision: 3, ...(bound ? { modelId: 'model' } : {}) };
  const coordinator = new WorkbookPersistenceCoordinator();
  const appendRow = apiClient.appendRow ?? vi.fn().mockResolvedValue({ sheetId: sheet.id, revision: 4, rowCount: 21, rowId: 'server-row' });
  const reconcile = vi.fn();
  const hook = renderHook(() => {
    const [workbook, setWorkbookState] = useState(() => workbookWithSheets([sheet]));
    const workbookRef = useRef(workbook);
    workbookRef.current = workbook;
    const setWorkbook = useCallback<SetWorkbook>((update) => {
      setWorkbookState((current) => typeof update === 'function' ? update(current) : update);
    }, []);
    return useGridAxisCreationOperations({
      currentWorkbook: () => workbookRef.current,
      persistenceCoordinator: coordinator,
      reconcile,
      resolvedApiClient: useDefaultApi ? apiClient : { ...apiClient, appendRow },
      setWorkbook,
    });
  });
  return { appendRow, coordinator, hook, reconcile, sheet };
}

describe('useGridAxisCreationOperations', () => {
  it('does not create rows or columns on a bound sheet', () => {
    const appendColumn = vi.fn();
    const { appendRow, hook, sheet } = renderAxisOperations({ bound: true, apiClient: { appendColumn } });

    act(() => {
      hook.result.current.appendRow(sheet.id);
      hook.result.current.appendColumn(sheet.id);
    });

    expect(appendRow).not.toHaveBeenCalled();
    expect(appendColumn).not.toHaveBeenCalled();
    expect(hook.result.current.creatingAxes).toEqual({});
  });
  it('uses the default row and column APIs when callers do not override them', async () => {
    const appendRow = vi.spyOn(workbookApi, 'appendRow')
      .mockResolvedValue({ sheetId: 'sheet-inputs', revision: 4, rowCount: 21, rowId: 'default-row' });
    const appendColumn = vi.spyOn(workbookApi, 'appendColumn')
      .mockResolvedValue({ sheetId: 'sheet-inputs', revision: 5, columnCount: 11, columnId: 'default-column' });
    const { hook, reconcile, sheet } = renderAxisOperations({ useDefaultApi: true });

    act(() => hook.result.current.appendRow(sheet.id));
    await waitFor(() => expect(appendRow).toHaveBeenCalledWith(sheet.id, { revision: 3 }));
    act(() => hook.result.current.appendColumn(sheet.id));
    await waitFor(() => expect(appendColumn).toHaveBeenCalledWith(sheet.id, { revision: 4 }));

    expect(reconcile).toHaveBeenCalledWith({ kind: 'append-row', sheetId: sheet.id, rowId: 'default-row' }, undefined);
    expect(reconcile).toHaveBeenCalledWith({ kind: 'append-column', sheetId: sheet.id, columnId: 'default-column' }, undefined);
    appendRow.mockRestore();
    appendColumn.mockRestore();
  });

  it('does not create an axis for an unknown sheet', () => {
    const online = renderAxisOperations();

    act(() => {
      online.hook.result.current.appendRow('missing-sheet');
    });

    expect(online.hook.result.current.creatingAxes).toEqual({});
    expect(online.appendRow).not.toHaveBeenCalled();
  });

  it('reconciles a successful append and removes its creating slot', async () => {
    const { appendRow, hook, reconcile, sheet } = renderAxisOperations();

    act(() => hook.result.current.appendRow(sheet.id));

    await waitFor(() => expect(appendRow).toHaveBeenCalledWith(sheet.id, { revision: 3 }));
    await waitFor(() => expect(hook.result.current.creatingAxes[sheet.id]).toBeUndefined());
    expect(reconcile).toHaveBeenCalledWith({ kind: 'append-row', sheetId: sheet.id, rowId: 'server-row' }, undefined);
    expect(hook.result.current.saveStatus).toBe('saved');
  });

  it('uses the column operation and reconciles its server axis id', async () => {
    const appendColumn = vi.fn().mockResolvedValue({ sheetId: 'sheet-inputs', revision: 4, columnCount: 11, columnId: 'server-column' });
    const { hook, reconcile, sheet } = renderAxisOperations({ apiClient: { appendColumn } });

    act(() => hook.result.current.appendColumn(sheet.id));

    await waitFor(() => expect(appendColumn).toHaveBeenCalledWith(sheet.id, { revision: 3 }));
    await waitFor(() => expect(hook.result.current.saveStatus).toBe('saved'));
    expect(reconcile).toHaveBeenCalledWith({ kind: 'append-column', sheetId: sheet.id, columnId: 'server-column' }, undefined);
  });

  it('suppresses queued and future appends while a sheet deletion is prepared', async () => {
    let resolveAppend!: (value: { sheetId: string; revision: number; rowCount: number; rowId: string }) => void;
    const appendRow = vi.fn(() => new Promise<typeof resolveAppend extends (value: infer T) => void ? T : never>((resolve) => { resolveAppend = resolve; }));
    const { hook, sheet } = renderAxisOperations({ apiClient: { appendRow } });

    act(() => hook.result.current.appendRow(sheet.id));
    await waitFor(() => expect(appendRow).toHaveBeenCalledOnce());
    act(() => { hook.result.current.prepareSheetDeletion(sheet.id); });
    act(() => resolveAppend({ sheetId: sheet.id, revision: 4, rowCount: 21, rowId: 'server-row' }));
    act(() => hook.result.current.appendRow(sheet.id));

    expect(appendRow).toHaveBeenCalledOnce();
    await waitFor(() => expect(hook.result.current.saveStatus).toBe('saved'));
  });

  it('blocks a queued column after a failed row and discards both on reload', async () => {
    const row = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
    const appendRow = vi.fn(() => row.promise);
    const appendColumn = vi.fn(async () => ({ sheetId: 'sheet-inputs', revision: 4, columnCount: 11, columnId: 'new-column' }));
    const { coordinator, hook, sheet, reconcile } = renderAxisOperations({ apiClient: { appendRow, appendColumn } });
    act(() => { hook.result.current.appendRow(sheet.id); hook.result.current.appendColumn(sheet.id); });
    await waitFor(() => expect(appendRow).toHaveBeenCalledOnce());
    expect(appendColumn).not.toHaveBeenCalled();
    await act(async () => row.reject(new Error('first failed')));
    await waitFor(() => expect(hook.result.current.saveStatus).toBe('failed'));
    expect(hook.result.current.hasUnsettledSheet(sheet.id)).toBe(true);
    expect(appendColumn).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    const workbook = workbookWithSheets([sheet]);
    coordinator.adoptWorkbookSnapshot(workbook, { currentWorkbook: () => workbook, loadWorkbook: async () => workbook, reconcile: () => {} });
    act(() => hook.result.current.discardUnsettled());
    await waitFor(() => expect(hook.result.current.saveStatus).toBe('saved'));
    expect(hook.result.current.hasUnsettled()).toBe(false);
    expect(appendColumn).not.toHaveBeenCalled();
    act(() => hook.result.current.appendColumn(sheet.id));
    await waitFor(() => expect(appendColumn).toHaveBeenCalledOnce());
    await waitFor(() => expect(hook.result.current.saveStatus).toBe('saved'));
    expect(reconcile).toHaveBeenCalledWith({ kind: 'append-column', sheetId: sheet.id, columnId: 'new-column' }, undefined);
  });

  it('does not issue a queued request after its sheet becomes missing', async () => {
    const wait = deferred<void>();
    const appendRow = vi.fn();
    const { coordinator, hook, sheet } = renderAxisOperations({ apiClient: { appendRow } });
    const predecessor = coordinator.serialize([sheet.id], () => wait.promise);

    act(() => hook.result.current.appendRow(sheet.id));
    act(() => coordinator.confirmSheetMissing(sheet.id));
    wait.resolve();
    await predecessor;
    await waitFor(() => expect(hook.result.current.saveStatus).toBe('saved'));

    expect(appendRow).not.toHaveBeenCalled();
  });
});

it('holds workbook-wide ownership until the earlier backend append reconciles', async () => {
  const a = positionedSheet('a', 'A', { x: 0, y: 0 });
  const b = positionedSheet('b', 'B', { x: 0, y: 0 });
  const workbook = workbookWithSheets([a, b]);
  const first = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
  const appendRow = vi.fn().mockReturnValue(first.promise);
  const createSorted = vi.fn(({ sheetId }: { sheetId: string }) => sheetId === 'b');
  const reconcile = vi.fn();
  const coordinator = new WorkbookPersistenceCoordinator();
  const { result } = renderHook(() => useGridAxisCreationOperations({ currentWorkbook: () => workbook, persistenceCoordinator: coordinator, reconcile, createSorted, resolvedApiClient: { appendRow }, setWorkbook: () => {} }));
  act(() => { result.current.appendRow('a'); result.current.appendRow('b'); });
  await waitFor(() => expect(appendRow).toHaveBeenCalledTimes(1));
  expect(createSorted).toHaveBeenCalledTimes(1);
  expect(result.current.creatingAxes.b?.rows).toHaveLength(1);
  await act(async () => { first.resolve({ sheetId: 'a', revision: 1, rowCount: 21, rowId: 'first' }); });
  await waitFor(() => expect(createSorted).toHaveBeenCalledTimes(2));
  expect(reconcile).toHaveBeenCalledWith({ kind: 'append-row', sheetId: 'a', rowId: 'first' }, undefined);
  expect(appendRow).toHaveBeenCalledTimes(1);
});

it('retains physical ownership after missing confirmation and rejects stale owner tokens', async () => {
  const a = positionedSheet('a', 'A', { x: 0, y: 0 });
  const b = positionedSheet('b', 'B', { x: 0, y: 0 });
  const workbook = workbookWithSheets([a, b]);
  const first = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
  const appendRow = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ sheetId: 'b', revision: 1, rowCount: 21, rowId: 'b-row' });
  const coordinator = new WorkbookPersistenceCoordinator();
  const { result } = renderHook(() => useGridAxisCreationOperations({ currentWorkbook: () => workbook, persistenceCoordinator: coordinator, reconcile: vi.fn(), resolvedApiClient: { appendRow }, setWorkbook: () => {} }));
  act(() => result.current.appendRow('a'));
  const owner = result.current.creatingAxes.a!.rows[0]!.operationId;
  await waitFor(() => expect(appendRow).toHaveBeenCalledTimes(1));
  expect(result.current.admitsOwner(owner)).toBe(true);
  expect(result.current.admitsOwner('unknown')).toBe(false);
  act(() => { coordinator.confirmSheetMissing('a'); result.current.appendRow('b'); });
  expect(result.current.admitsOwner(owner)).toBe(false);
  expect(appendRow).toHaveBeenCalledTimes(1);
  expect(result.current.creatingAxes.b?.rows).toHaveLength(1);
  await act(async () => first.resolve({ sheetId: 'a', revision: 1, rowCount: 21, rowId: 'a-row' }));
  await waitFor(() => expect(appendRow).toHaveBeenCalledTimes(2));
  expect(result.current.admitsOwner(owner)).toBe(false);
});

it.each(['deletion', 'missing'] as const)('does not dispatch an owner waiting when its sheet has %s', async (reason) => {
  const wait = deferred<void>();
  const sheet = positionedSheet('a', 'A', { x: 0, y: 0 });
  const workbook = workbookWithSheets([sheet]);
  const coordinator = new WorkbookPersistenceCoordinator();
  const appendRow = vi.fn();
  const createSorted = vi.fn();
  const prior = coordinator.serializeWorkbook(() => wait.promise);
  const { result } = renderHook(() => useGridAxisCreationOperations({ currentWorkbook: () => workbook, persistenceCoordinator: coordinator, reconcile: vi.fn(), createSorted, resolvedApiClient: { appendRow }, setWorkbook: () => {} }));
  act(() => result.current.appendRow('a'));
  act(() => { if (reason === 'deletion') result.current.prepareSheetDeletion('a'); else coordinator.confirmSheetMissing('a'); });
  await act(async () => { wait.resolve(); await prior; });
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  expect(createSorted).not.toHaveBeenCalled();
  expect(appendRow).not.toHaveBeenCalled();
});

it('rejects queued aggregate owners while a foreign failure remains unresolved', async () => {
  const a = positionedSheet('a', 'A', { x: 0, y: 0 });
  const b = positionedSheet('b', 'B', { x: 0, y: 0 });
  const workbook = workbookWithSheets([a, b]);
  const first = deferred<boolean>();
  const admissions: Array<[string, boolean]> = [];
  const coordinator = new WorkbookPersistenceCoordinator();
  let admitsOwner: (id: string) => boolean = () => false;
  const createSorted = vi.fn(({ operationId, sheetId }: { operationId: string; sheetId: string }) => {
    const admitted = admitsOwner(operationId);
    admissions.push([sheetId, admitted]);
    if (admissions.length === 1) return first.promise;
    if (!admitted) throw new Error('pending-axis-creation');
    return true;
  });
  const { result } = renderHook(() => useGridAxisCreationOperations({ currentWorkbook: () => workbook, persistenceCoordinator: coordinator, reconcile: vi.fn(), createSorted, resolvedApiClient: {}, setWorkbook: () => {} }));
  admitsOwner = (id) => result.current.admitsOwner(id);
  act(() => { result.current.appendRow('a'); result.current.appendRow('b'); result.current.appendColumn('b'); });
  await act(async () => first.reject(new Error('definite failure')));
  await waitFor(() => expect(result.current.saveStatus).toBe('failed'));
  expect(createSorted).toHaveBeenCalledTimes(1);
  expect(admissions).toEqual([['a', true]]);
  expect(result.current.hasUnsettledSheet('a')).toBe(true);
  expect(result.current.hasUnsettledSheet('b')).toBe(true);
  act(() => result.current.discardUnsettled());
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  expect(createSorted).toHaveBeenCalledTimes(1);
});

it('discards obsolete failed creation and its queued successor when deleting the sheet', async () => {
  const row = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
  const appendRow = vi.fn(() => row.promise);
  const appendColumn = vi.fn();
  const { hook, sheet, reconcile } = renderAxisOperations({ apiClient: { appendRow, appendColumn } });
  act(() => { hook.result.current.appendRow(sheet.id); hook.result.current.appendColumn(sheet.id); });
  await waitFor(() => expect(appendRow).toHaveBeenCalledOnce());
  await act(async () => row.reject(new Error('offline')));
  await waitFor(() => expect(hook.result.current.saveStatus).toBe('failed'));
  act(() => hook.result.current.prepareSheetDeletion(sheet.id));
  await waitFor(() => expect(hook.result.current.hasUnsettledSheet(sheet.id)).toBe(false));
  expect(appendColumn).not.toHaveBeenCalled();
  expect(reconcile).not.toHaveBeenCalled();
});

it('ignores a rejected in-flight creation after sheet deletion is prepared', async () => {
  const row = deferred<{ sheetId: string; revision: number; rowCount: number; rowId: string }>();
  const appendRow = vi.fn(() => row.promise);
  const { hook, sheet, reconcile } = renderAxisOperations({ apiClient: { appendRow } });
  act(() => hook.result.current.appendRow(sheet.id));
  await waitFor(() => expect(appendRow).toHaveBeenCalledOnce());
  act(() => hook.result.current.prepareSheetDeletion(sheet.id));
  await act(async () => row.reject(new Error('obsolete')));
  await waitFor(() => expect(hook.result.current.saveStatus).toBe('saved'));
  expect(hook.result.current.hasUnsettledSheet(sheet.id)).toBe(false);
  expect(reconcile).not.toHaveBeenCalled();
});
