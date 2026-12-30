import { scopedTestLifecycle } from '@test-support/apiClients';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { autosaveClient } from '@test-support/apiClients';
import { cellIdentityAt, cellIdentityKey } from '@workbook/core/cellIdentity';
import { cellRawContent } from '@workbook/read/queries';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';
import type { ExtractionRequest } from '@application/core/extractionPreparation';
import type { Workbook } from '@workbook/core/model';

const ids = Array.from({ length: 5 }, (_, i) => `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);

const receipt = (before: unknown, workbook: Workbook) => scopedTestLifecycle(before as Workbook, workbook);

describe('extraction controller history', () => {
  it('orders extraction and later edits with undo and redo', async () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const request: ExtractionRequest = { sourceSheetId: 's', selection: { kind: 'cells', start: cell, end: cell }, targetSheetId: ids[0]!, targetName: 'Target', targetRows: [ids[1]!], targetColumns: [ids[2]!], frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 } };
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]) }));
    const content = (id: string) => {
      const document = result.current.workbook.documents[id];
      return document && cellRawContent(document, 'A1');
    };
    let extraction!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => {
      result.current.commands.updateCellContent('s', 'A1', '1');
      extraction = result.current.commands.extractSelection(request);
      expect(extraction.result.ok).toBe(true);
    });
    await act(async () => { expect((await extraction.completion).ok).toBe(true); });
    act(() => result.current.commands.updateCellContent(ids[0]!, 'A1', '2'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(content(ids[0]!)).toBe('2');
    act(() => result.current.commands.undo());
    await waitFor(() => expect(content(ids[0]!)).toBe('1'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.undo());
    await waitFor(() => expect(content(ids[0]!)).toBeUndefined());
    expect(content('s')).toBe('1');
    expect(result.current.extractionReplayFailure).toBeUndefined();
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.undo());
    await waitFor(() => expect(content('s')).toBeUndefined());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.redo());
    await waitFor(() => expect(content('s')).toBe('1'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.redo());
    await waitFor(() => expect(content(ids[0]!)).toBe('1'));
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.redo());
    await waitFor(() => expect(content(ids[0]!)).toBe('2'));
  });

  it('waits for extraction settlement before undo', async () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '42' } });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const request: ExtractionRequest = { sourceSheetId: 's', selection: { kind: 'cells', start: cell, end: cell }, targetSheetId: ids[0]!, targetName: 'Target', targetRows: [ids[1]!], targetColumns: [ids[2]!], frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 } };
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]) }));
    let submission!: ReturnType<typeof result.current.commands.extractSelection>;
    act(() => {
      submission = result.current.commands.extractSelection(request);
      expect(submission.result.ok).toBe(true);
      result.current.commands.undo();
    });
    expect(result.current.workbook.documents[ids[0]!]).toBeDefined();
    await act(async () => { expect((await submission.completion).ok).toBe(true); });
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.workbook.documents[ids[0]!]).toBeUndefined());
    expect(cellRawContent(result.current.workbook.documents.s!, 'A1')).toBe('42');
    await waitFor(() => expect(result.current.canRedo).toBe(true));
  });
  it.each(['cells', 'rows', 'columns'] as const)('extracts and replays %s through persistence', async (kind) => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 2 });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const selection: ExtractionRequest['selection'] = kind === 'cells' ? { kind, start: cell, end: cell } : kind === 'rows' ? { kind, start: cell.rowId, end: cell.rowId } : { kind, start: cell.columnId, end: cell.columnId };
    const request: ExtractionRequest = { sourceSheetId: 's', selection, targetSheetId: ids[0]!, targetName: 'Target', targetRows: kind === 'columns' ? [ids[1]!, ids[2]!] : [ids[1]!], targetColumns: kind === 'rows' ? [ids[3]!, ids[4]!] : [ids[3]!], frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 } };
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]) }));
    act(() => { result.current.commands.updateCellContent('s', 'A1', '42'); });
    await act(async () => { expect((await result.current.commands.extractSelection(request).completion).ok).toBe(true); });
    expect(result.current.workbook.documents[ids[0]!]).toBeDefined();
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(result.current.workbook.documents[ids[0]!]).toBeUndefined();
    act(() => result.current.commands.redo());
    await waitFor(() => expect(result.current.workbook.documents[ids[0]!]).toBeDefined());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.workbook.documents[ids[0]!]).toBeUndefined());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
  });
  it('rolls back a failed persisted extraction without consuming earlier history', async () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const request: ExtractionRequest = { sourceSheetId: 's', selection: { kind: 'cells', start: cell, end: cell }, targetSheetId: ids[0]!, targetName: 'Target', targetRows: [ids[1]!], targetColumns: [ids[2]!], frame: { position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zIndex: 2 } };
    const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async (_before: Workbook, after: Workbook) => receipt(_before, after));
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient: autosaveClient({ admitModelLifecycle: save, loadWorkbook: async () => ({ ...workbookWithSheets([sheet]), documents: { s: { ...sheet, revision: 1, content: { ...sheet.content, cells: { [cellIdentityKey(cell)]: '42' } } } } }) }) }));
    act(() => { result.current.commands.updateCellContent('s', 'A1', '42'); });
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    await act(async () => {
      const submission = result.current.commands.extractSelection(request);
      expect(submission.result.ok).toBe(true);
      expect(await submission.completion).toEqual({ ok: false, reason: 'persistence-failed' });
    });
    expect(result.current.workbook.documents[ids[0]!]).toBeUndefined();
    expect(result.current.canUndo).toBe(true);
    expect(save).toHaveBeenCalledOnce();
  });

});
