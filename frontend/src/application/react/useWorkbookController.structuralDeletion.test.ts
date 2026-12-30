import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { autosaveClient, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, smallSheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';

describe('structural deletion controller', () => {
  it.each(['row', 'column'] as const)('replays %s deletion before the preceding cell edit', async (axis) => {
    const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 2 });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]) }));
    act(() => { result.current.commands.updateCellContent('s', 'A1', '42'); });
    expect(result.current.canUndo).toBe(true);
    let submission!: { completion: Promise<{ ok: boolean }> };
    act(() => {
      submission = axis === 'row'
        ? result.current.commands.deleteRow('s', sheet.content.rows[0]!)
        : result.current.commands.deleteColumn('s', sheet.content.columns[0]!);
    });
    await act(async () => { expect((await submission.completion).ok).toBe(true); });
    expect(result.current.workbook.documents.s.content[axis === 'row' ? 'rows' : 'columns']).toHaveLength(1);
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.workbook.documents.s.content[axis === 'row' ? 'rows' : 'columns'])
      .toEqual(sheet.content[axis === 'row' ? 'rows' : 'columns']));
    expect(Object.values(result.current.workbook.documents.s.content.cells)).toContain('42');
    act(() => result.current.commands.undo());
    expect(Object.values(result.current.workbook.documents.s.content.cells)).not.toContain('42');
  });
  it.each(['row', 'column'] as const)('rolls back a failed persisted %s deletion', async (axis) => {
    const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 2 });
    const save = vi.fn().mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: autosaveClient({ loadWorkbook: vi.fn().mockResolvedValue(workbookWithSheets([sheet])), admitModelLifecycle: save }) }));
    let completion!: Promise<{ ok: boolean; reason?: string }>;
    await act(async () => {
      const submission = axis === 'row'
        ? result.current.commands.deleteRow('s', sheet.content.rows[0]!)
        : result.current.commands.deleteColumn('s', sheet.content.columns[0]!);
      completion = submission.completion;
      expect(submission.result.ok).toBe(true);
      expect(await completion).toEqual({ ok: false, reason: 'persistence-failed' });
    });
    expect(save).toHaveBeenCalledOnce();
    expect(result.current.workbook.documents.s.content).toEqual(sheet.content);
  });
});

it('saves one unsorted batch and replays all removed identities as one undo and redo', async () => {
  const sheet = smallSheetDocument({ id: 's', name: 'Inputs', cells: { A1: 'first', A2: 'spared', A3: 'last' } });
  const [first, spared, last] = sheet.content.rows;
  const workbook = workbookWithSheets([sheet]);
  const api = persistedWorkbookClient(workbook);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
  const publication = vi.fn();

  await act(async () => {
    expect((await result.current.commands.deleteAxes(sheet.id, 'row', [last!, first!], publication).completion).ok).toBe(true);
  });
  const deleted = result.current.workbook.documents.s!;
  expect(deleted.content.rows).toEqual([spared]);
  expect(Object.values(deleted.content.cells)).toEqual(['spared']);
  expect((await api.loadWorkbook()).documents.s!.content).toEqual(deleted.content);
  expect(api.admitModelLifecycle).toHaveBeenCalledOnce();
  expect(publication).toHaveBeenCalledOnce();
  expect(result.current.canUndo).toBe(true);

  act(() => result.current.commands.undo());
  await waitFor(() => expect(result.current.workbook.documents.s!.content).toEqual(sheet.content));
  expect(result.current.canUndo).toBe(false);
  act(() => result.current.commands.redo());
  await waitFor(() => expect(result.current.workbook.documents.s!.content).toEqual(deleted.content));
  await waitFor(async () => expect((await api.loadWorkbook()).documents.s!.content).toEqual(deleted.content));
  expect(api.admitModelLifecycle).toHaveBeenCalledTimes(3);
});

it('rejects a stale identity before mutation and rolls back the entire sorted column batch on save failure', async () => {
  const base = smallSheetDocument({ id: 's', name: 'Inputs', cells: { A1: '1', B1: '2', C1: '3' } });
  const [first, spared, last] = base.content.columns;
  const sparedCriterion = { columnId: spared!, direction: 'descending' as const };
  const sheet = { ...base, sorting: [{ columnId: last!, direction: 'ascending' as const }, sparedCriterion] };
  const workbook = workbookWithSheets([sheet]);
  const api = persistedWorkbookClient(workbook);
  api.admitModelLifecycle.mockRejectedValueOnce(new Error('offline'));
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
  const publication = vi.fn();

  await act(async () => {
    const rejected = await result.current.commands.deleteAxes(sheet.id, 'column', [first!, 'stale'], publication).completion;
    expect(rejected).toEqual({ ok: false, reason: 'unknown-column' });
  });
  expect(api.admitModelLifecycle).not.toHaveBeenCalled();
  expect(publication).not.toHaveBeenCalled();

  await act(async () => {
    const rejected = await result.current.commands.deleteAxes(sheet.id, 'column', [first!, last!], publication).completion;
    expect(rejected).toEqual({ ok: false, reason: 'persistence-failed' });
  });
  expect(api.admitModelLifecycle).toHaveBeenCalledOnce();
  const candidate = api.admitModelLifecycle.mock.calls[0]![1].documents.s!;
  expect(candidate.content.columns).toEqual([spared]);
  expect(candidate.sorting).toEqual([sparedCriterion]);
  expect(publication.mock.calls.map(([, , phase]) => phase)).toEqual(['optimistic', 'rollback']);
  expect(result.current.workbook.documents.s).toEqual(sheet);
  expect((await api.loadWorkbook()).documents.s).toEqual(sheet);
  expect(result.current.canUndo).toBe(false);
});

it('allows axis creation after undo successfully restores a deleted sheet', async () => {
  const sheet = smallSheetDocument({ id: 's', name: 'Sheet' });
  const workbook = workbookWithSheets([sheet]);
  const api = persistedWorkbookClient(workbook);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
  act(() => result.current.commands.deleteSheet(sheet.id));
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  act(() => result.current.commands.undo());
  await waitFor(() => expect(result.current.workbook.documents.s).toBeDefined());
  await waitFor(() => expect(result.current.canRedo).toBe(true));
  act(() => result.current.commands.appendRow(sheet.id));
  await waitFor(() => expect(result.current.workbook.documents.s!.content.rows).toHaveLength(sheet.content.rows.length + 1));
  await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
  expect((await api.loadWorkbook()).documents.s!.content.rows).toEqual(result.current.workbook.documents.s!.content.rows);
});

it('allows axis creation after failed sheet deletion reloads the surviving sheet', async () => {
  const sheet = smallSheetDocument({ id: 's', name: 'Sheet' });
  const workbook = workbookWithSheets([sheet]);
  const api = persistedWorkbookClient(workbook);
  api.admitModelLifecycle.mockRejectedValueOnce(new Error('offline'));
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
  act(() => result.current.commands.deleteSheet(sheet.id));
  await waitFor(() => expect(result.current.workbook.documents.s).toBeDefined());
  await waitFor(() => expect(api.loadWorkbook).toHaveBeenCalled());
  act(() => result.current.commands.appendRow(sheet.id));
  await waitFor(() => expect(result.current.workbook.documents.s!.content.rows).toHaveLength(sheet.content.rows.length + 1));
});

it('rejects deletion of an absent sheet without persistence or history', () => {
  const sheet = smallSheetDocument({ id: 's', name: 'Sheet' });
  const workbook = workbookWithSheets([sheet]);
  const api = persistedWorkbookClient(workbook);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: api }));
  act(() => expect(result.current.commands.deleteSheet('missing')).toEqual({ ok: false, reason: 'unknown-sheet' }));
  expect(result.current.workbook).toEqual(workbook);
  expect(result.current.canUndo).toBe(false);
  expect(result.current.canRedo).toBe(false);
  expect(api.admitModelLifecycle).not.toHaveBeenCalled();
});
