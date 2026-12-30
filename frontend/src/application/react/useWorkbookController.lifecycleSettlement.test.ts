import { scopedTestLifecycle } from '@test-support/apiClients';
import { act, renderHook, waitFor } from '@testing-library/react';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { describe, expect, it, vi } from 'vitest';
import type { Workbook } from '@workbook/core/model';
import { autosaveClient, deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';

const receipt = (before: unknown, workbook: Workbook) => scopedTestLifecycle(before as Workbook, workbook);

describe('lifecycle settlement', () => {
  it('settles a scoped model addition without replacing unrelated sheets', async () => {
    const sheet = sheetDocument({ id: 'one', name: 'One', cells: { A1: '42' } });
    const workbook = workbookWithSheets([sheet]);
    const api = persistedWorkbookClient(workbook);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { submission = result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] }); });
    let completion: Awaited<typeof submission.completion>;
    await act(async () => { completion = await submission!.completion; });
    expect(completion!).toMatchObject({ ok: true, value: { dataModels: { m: { name: 'Model' } }, modelRevisions: { m: 0 } } });
    expect(result.current.workbook.documents.one).toEqual(sheet);
    expect(result.current.workbook.manifest.revision).toBe(workbook.manifest.revision);
  });
  it('rolls back an invalid response and reloads without recording success history', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const api = autosaveClient({ loadWorkbook: vi.fn().mockResolvedValue(workbook), admitModelLifecycle: vi.fn().mockResolvedValue({ workbook: undefined }) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { submission = result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] }); });
    await act(async () => { expect(await submission!.completion).toMatchObject({ ok: false }); });
    expect(result.current.commands.currentWorkbook()).toEqual(workbook);
    expect(result.current.canUndo).toBe(false);
    expect(api.loadWorkbook).toHaveBeenCalledOnce();
    expect(api.admitModelLifecycle).toHaveBeenCalledOnce();
  });
  it('keeps the failure visible when authoritative reload also fails', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const save = vi.fn().mockRejectedValue(new Error('response lost'));
    const loadWorkbook = vi.fn().mockRejectedValue(new Error('offline'));
    const api = autosaveClient({ admitModelLifecycle: save, loadWorkbook });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { submission = result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] }); });
    await act(async () => { expect((await submission!.completion).ok).toBe(false); });
    expect(save).toHaveBeenCalledOnce();
    expect(loadWorkbook).toHaveBeenCalledOnce();
    expect(result.current.saveStatus).toBe('failed');
    expect(result.current.canRetryFailedSaves).toBe(true);
  });
  it('does not publish or save an unchanged unbind', async () => {
    const sheet = sheetDocument({ id: 'one', name: 'One' });
    const workbook = workbookWithSheets([sheet]);
    const api = autosaveClient({ admitModelLifecycle: vi.fn() });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const publication = vi.fn();
    let submission: ReturnType<typeof result.current.commands.unbindSheetFromModel>;
    act(() => { submission = result.current.commands.unbindSheetFromModel('one', publication); });
    expect(await submission!.completion).toEqual({ ok: true, value: workbook });
    expect(result.current.commands.currentWorkbook()).toBe(workbook);
    expect(publication).not.toHaveBeenCalled();
    expect(api.admitModelLifecycle).not.toHaveBeenCalled();
  });
  it.each(['before', 'after'] as const)('keeps the rollback authoritative when settlement occurs %s a rendered publication', async (renderTiming) => {
    const sheet = sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 2 });
    const workbook = workbookWithSheets([sheet]);
    const save = deferred<Workbook>();
    const api = autosaveClient({ loadWorkbook: vi.fn().mockResolvedValue(workbook), admitModelLifecycle: async (id: Workbook) => receipt(id, await save.promise) });
    const { result, rerender } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const phases: string[] = [];
    let rollback: Workbook | undefined;
    let submission: ReturnType<typeof result.current.commands.deleteRow>;
    const submit = () => {
      submission = result.current.commands.deleteRow('one', sheet.content.rows[0]!, (_before, after, phase) => {
        expect(result.current.commands.currentWorkbook()).toBe(after);
        phases.push(phase);
        if (phase === 'rollback') rollback = after;
      });
    };
    if (renderTiming === 'after') {
      act(submit);
      rerender();
    }
    await act(async () => {
      if (renderTiming === 'before') submit();
      save.reject(new Error('offline'));
      await submission!.completion;
    });
    rerender();
    expect(phases).toEqual(['optimistic', 'rollback']);
    expect(result.current.commands.currentWorkbook()).toEqual(rollback);
    expect(result.current.workbook).toEqual(rollback);
    expect(rollback!.documents.one!.content.rows).toEqual(sheet.content.rows);
  });
  it('does not publish a rejected deletion or a deletion blocked by a pending transition', async () => {
    const sheet = sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 2 });
    const workbook = workbookWithSheets([sheet]);
    const save = deferred<Workbook>();
    const api = autosaveClient({ admitModelLifecycle: async (id: Workbook) => receipt(id, await save.promise) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const publication = vi.fn();
    let pending: ReturnType<typeof result.current.commands.deleteRow>;
    act(() => {
      expect(result.current.commands.deleteRow('one', 'missing', publication).result.ok).toBe(false);
      pending = result.current.commands.deleteRow('one', sheet.content.rows[0]!);
      expect(result.current.commands.deleteRow('one', sheet.content.rows[1]!, publication).result.ok).toBe(false);
    });
    expect(publication).not.toHaveBeenCalled();
    await act(async () => { save.resolve(result.current.commands.currentWorkbook()); await pending!.completion; });
    expect(publication).not.toHaveBeenCalled();
  });
  it('publishes exact optimistic and revision-adjusted rollback snapshots before completion', async () => {
    const sheet = sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 2 });
    const workbook = workbookWithSheets([sheet]);
    const write = deferred<{ sheets: { sheetId: string; revision: number }[] }>();
    const save = deferred<Workbook>();
    const persisted = workbookWithSheets([sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 2, revision: 1, cells: { A1: '1' } })]);
    const api = autosaveClient({ loadWorkbook: vi.fn().mockResolvedValue(persisted), writeCells: vi.fn().mockReturnValue(write.promise), admitModelLifecycle: vi.fn().mockImplementation(async (id: Workbook) => receipt(id, await save.promise)) });
    const { result, rerender } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    const publications: { before: Workbook; after: Workbook; phase: string }[] = [];
    let completed = false;
    let submission: ReturnType<typeof result.current.commands.deleteRow>;
    act(() => {
      result.current.commands.updateCellContent('one', 'A1', '1');
      submission = result.current.commands.deleteRow('one', sheet.content.rows[0]!, (before, after, phase) => {
        expect(result.current.commands.currentWorkbook()).toBe(after);
        expect(completed).toBe(false);
        publications.push({ before, after, phase });
      });
      expect(publications.map(({ phase }) => phase)).toEqual(['optimistic']);
      expect(result.current.commands.currentWorkbook()).toBe(publications[0]!.after);
    });
    rerender();
    expect(publications).toHaveLength(1);
    await act(async () => write.resolve({ sheets: [{ sheetId: 'one', revision: 1 }] }));
    await waitFor(() => expect(api.admitModelLifecycle).toHaveBeenCalledOnce());
    await act(async () => {
      save.reject(new Error('offline'));
      await submission!.completion;
      completed = true;
    });
    expect(publications.map(({ phase }) => phase)).toEqual(['optimistic', 'rollback']);
    expect(publications[1]!.before.documents.one!.revision).toBe(1);
    expect(publications[1]!.after.documents.one!.revision).toBe(1);
    expect(publications[1]!.after.documents.one!.content.rows).toEqual(sheet.content.rows);
    expect(result.current.commands.currentWorkbook()).toEqual(publications[1]!.after);
    expect(result.current.workbook).toEqual(publications[1]!.after);
    rerender();
    expect(publications).toHaveLength(2);
  });
  it('rejects reorders while a lifecycle transition is pending and admits them after settlement', async () => {
    const sheet = sheetDocument({ id: 'one', name: 'One', rowCount: 2, columnCount: 2 });
    const workbook = workbookWithSheets([sheet]);
    const save = deferred<Workbook>();
    const api = autosaveClient({ admitModelLifecycle: async (id: Workbook) => receipt(id, await save.promise), loadSheet: vi.fn().mockResolvedValue(sheet) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => { submission = result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] }); });
    const before = result.current.workbook;
    act(() => {
      expect(result.current.commands.shiftAxis('one', 'row', [sheet.content.rows[0]!], 1)).toMatchObject({ status: 'rejected', reason: 'pending-model-transition' });
      expect(result.current.commands.gatherAxis('one', 'column', [sheet.content.columns[0]!], 2)).toMatchObject({ status: 'rejected', reason: 'pending-model-transition' });
    });
    expect(result.current.workbook).toBe(before);
    expect(api.writeAxisOrder).not.toHaveBeenCalled();
    expect(result.current.canUndo).toBe(false);
    await act(async () => { save.resolve(result.current.workbook); await submission!.completion; });
    act(() => expect(result.current.commands.shiftAxis('one', 'row', [sheet.content.rows[0]!], 1).status).toBe('changed'));
    expect(result.current.workbook.documents.one!.content.rows).toEqual([...sheet.content.rows].reverse());
    expect(result.current.canUndo).toBe(true);
  });

  it('keeps history locked until successful settlement and resets it only once across rerenders', async () => {
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    const save = deferred<Workbook>();
    const api = autosaveClient({ admitModelLifecycle: async (id: Workbook) => receipt(id, await save.promise) });
    const { result, rerender } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
    act(() => result.current.commands.updateCellContent('one', 'A1', '1'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    let submission: ReturnType<typeof result.current.commands.addDataModel>;
    act(() => {
      submission = result.current.commands.addDataModel({ id: 'm', name: 'Model', columns: [] });
      expect(result.current.commands.updateCellContent('one', 'A1', '2')).toEqual({ ok: false, reason: 'pending-model-transition' });
      result.current.commands.undo();
    });
    expect(result.current.canUndo).toBe(false);
    await act(async () => { save.resolve(result.current.workbook); await submission!.completion; });
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.commands.updateCellContent('one', 'A1', '3'));
    expect(result.current.canUndo).toBe(true);
    rerender();
    expect(result.current.canUndo).toBe(true);
  });
});

it.each([408, 409])('reports HTTP %i failure and loads current state without reapplying the mutation', async (status) => {
  const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
  const model = { id: 'm', name: 'Model', columns: [] };
  const authoritative = { ...workbook, dataModels: { m: model } };
  const admit = vi.fn().mockRejectedValue(new WorkbookApiError('request did not complete', status, 'model-request-failed'));
  const api = autosaveClient({ admitModelLifecycle: admit, loadWorkbook: async () => authoritative });
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
  let submission!: ReturnType<typeof result.current.commands.addDataModel>;
  act(() => { submission = result.current.commands.addDataModel(model); });
  await act(async () => { expect(await submission.completion).toEqual({ ok: false, reason: 'persistence-failed' }); });
  expect(result.current.workbook).toEqual(authoritative);
  expect(admit).toHaveBeenCalledOnce();
});
