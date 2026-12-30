import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { autosaveClient, scopedTestLifecycle } from '@test-support/apiClients';
import { encodeWorkbookBundle } from '@infrastructure/persistence/workbookApi';
import { scopedLifecycleRequest } from '@infrastructure/persistence/scopedLifecycle';
import type { Workbook } from '@workbook/core/model';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { extractSelection } from '@application/core/extractSelection';
import { ContentHistory } from '@application/core/contentHistory';
import { useWorkbookController } from '@test-support/testWorkbookController';

function fixture(size: number) {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 2, cells: { A1: 'x'.repeat(size) } });
  const cell = cellIdentityAt(sheet.content, 'A1')!;
  const workbook = workbookWithSheets([sheet]);
  const request = {
    sourceSheetId: 's', selection: { kind: 'cells' as const, start: cell, end: cell },
    targetSheetId: '00000000-0000-0000-0000-000000000001', targetName: 'Target',
    targetRows: ['00000000-0000-0000-0000-000000000002'], targetColumns: ['00000000-0000-0000-0000-000000000003'],
    frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 },
  };
  const extracted = extractSelection(workbook, request);
  if (!extracted.ok) throw new Error(extracted.reason);
  const bytes = new TextEncoder().encode(JSON.stringify({ before: workbook, after: extracted.workbook })).length;
  return { workbook, request, bytes };
}

describe('extraction history capacity', () => {
  it('records and replays snapshots larger than the cell history limit', async () => {
    const { workbook, request, bytes } = fixture(70000);
    expect(bytes).toBeGreaterThan(64 * 1024);
    expect(bytes).toBeLessThan(16 * 1024 * 1024);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook }));
    await act(async () => { expect((await result.current.commands.extractSelection(request).completion).ok).toBe(true); });
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    act(() => result.current.commands.redo());
    await waitFor(() => expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined());
  });

  it('accepts a small extraction despite a large unrelated sheet', async () => {
    const { workbook, request } = fixture(1);
    const unrelated = sheetDocument({ id: 'other', name: 'Other', rowCount: 1, columnCount: 1, cells: { A1: 'x'.repeat(17 * 1024 * 1024) } });
    unrelated.frame.zIndex = 10;
    workbook.documents.other = unrelated;
    workbook.manifest.sheetIds.push('other');
    const payloads: string[] = [];
    const apiClient = autosaveClient({ admitModelLifecycle: vi.fn(async (before: Workbook, after: Workbook) => {
      payloads.push(JSON.stringify(scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after))));
      return scopedTestLifecycle(before, after);
    }) });
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient }));
    await act(async () => { const outcome = await result.current.commands.extractSelection(request).completion; expect(outcome.ok).toBe(true); });
    expect(result.current.workbook.documents[request.targetSheetId]).toBeDefined();
    expect(result.current.workbook.documents.other?.content.cells).toEqual(unrelated.content.cells);
    act(() => result.current.commands.undo());
    await waitFor(() => expect({ canRedo: result.current.canRedo, failure: result.current.extractionReplayFailure }).toEqual({ canRedo: true, failure: undefined }), { timeout: 10000 });
    expect(payloads).toHaveLength(2);
    expect(payloads.every((payload) => !payload.includes('x'.repeat(1000)))).toBe(true);
  });

  it('rejects oversized snapshots before persistence without consuming redo', async () => {
    const { workbook, request, bytes } = fixture(9 * 1024 * 1024);
    expect(bytes).toBeGreaterThan(16 * 1024 * 1024);
    const save = vi.fn();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, apiClient: autosaveClient({ admitModelLifecycle: save }) }));
    act(() => result.current.commands.updateCellContent('s', 'B1', 'small'));
    await act(async () => {});
    act(() => result.current.commands.undo());
    await act(async () => {});
    expect(result.current.canRedo).toBe(true);
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    expect(submission.result).toEqual({ ok: false, reason: 'extraction-history-too-large' });
    expect(await submission.completion).toEqual(submission.result);
    expect(result.current.workbook.documents[request.targetSheetId]).toBeUndefined();
    expect(result.current.canRedo).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['offline', 'sorted online'] as const)('rejects oversized candidates without publication or consuming redo: %s', async (mode) => {
    const { workbook, request } = fixture(9 * 1024 * 1024);
    if (mode === 'sorted online') {
      const neighbor = sheetDocument({ id: 'neighbor', name: 'Neighbor', rowCount: 1, columnCount: 1 });
      neighbor.sorting = [{ columnId: neighbor.content.columns[0]!, direction: 'ascending' }];
      workbook.documents.neighbor = neighbor;
      workbook.manifest.sheetIds.push('neighbor');
    }
    const save = vi.fn();
    const historyAccess = vi.spyOn(ContentHistory.prototype, 'canUndo', 'get');
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook, ...(mode === 'sorted online' && { apiClient: autosaveClient({ admitModelLifecycle: save }) }) }));
    const history = historyAccess.mock.contexts[0] as ContentHistory;
    historyAccess.mockRestore();
    history.record([], { sheetIds: [], cells: [] });
    history.commitUndo();
    expect(history.canRedo).toBe(true);
    const before = result.current.workbook;
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => { submission = result.current.commands.extractSelection(request); });
    expect(submission.result).toEqual({ ok: false, reason: 'extraction-history-too-large' });
    expect(await submission.completion).toEqual(submission.result);
    expect(result.current.workbook).toBe(before);
    expect(history.canRedo).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
});
