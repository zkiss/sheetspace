import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import type { AppearanceWrite } from '@workbook/core/model';
import { cellRawContent } from '@workbook/read/queries';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from '@test-support/testWorkbookController';

it('replays sparse formatting batches in order with content and persists each change', async () => {
  const base = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 2 });
  const [row, row2] = base.content.rows;
  const [column, column2] = base.content.columns;
  const first = cellIdentityKey({ rowId: row, columnId: column });
  const second = cellIdentityKey({ rowId: row, columnId: column2 });
  const sheet = { ...base, presentation: { ...base.presentation, formatOverrides: {
    rows: { [row]: { textColor: '#123456' as const } }, columns: {}, cells: { [second]: { fontWeight: 'normal' as const, fillColor: '#abcdef' as const } },
  } } };
  const saves: string[] = [];
  let revision = 0;
  const apiClient = {
    writeNumberFormats: vi.fn().mockImplementation(async (_id, writes) => { saves.push(JSON.stringify(writes)); return { sheetId: 's', revision: ++revision }; }),
    writeCells: vi.fn().mockImplementation(async () => { saves.push('content'); return { sheets: [{ sheetId: 's', revision: ++revision }] }; }),
  };
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]), apiClient }));
  const format = (weight: 'bold' | 'normal') => [first, second].map((targetId): AppearanceWrite => ({ scope: 'cell', targetId, properties: { fontWeight: weight } }));
  const write = (writes: AppearanceWrite[]) => act(() => { result.current.commands.writeNumberFormats('s', writes); });
  const undo = () => act(() => result.current.commands.undo());
  const redo = () => act(() => result.current.commands.redo());
  const overrides = () => result.current.workbook.documents.s!.presentation.formatOverrides!;

  write(format('bold'));
  act(() => { result.current.commands.updateCellContent('s', 'A2', '42'); });
  write(format('normal'));
  undo();
  expect(overrides().cells[first]).toEqual({ fontWeight: 'bold' });
  expect(overrides().cells[second]).toEqual({ fontWeight: 'bold', fillColor: '#abcdef' });
  const firstUndo = result.current.contentHistoryFeedback!;
  expect(firstUndo.scope?.cells).toEqual(new Set([first, second]));
  expect(firstUndo.reveal).toHaveLength(1);
  undo();
  expect(cellRawContent(result.current.workbook.documents.s!, 'A2')).toBeUndefined();
  expect(result.current.contentHistoryFeedback?.scope).toBeUndefined();
  undo();
  expect(overrides().cells[first]).toBeUndefined();
  expect(overrides().cells[second]).toEqual({ fontWeight: 'normal', fillColor: '#abcdef' });
  expect(overrides().rows[row]).toEqual({ textColor: '#123456' });
  redo();
  expect(result.current.contentHistoryFeedback?.identity).not.toBe(firstUndo.identity);
  expect(result.current.contentHistoryFeedback?.scope?.cells).toEqual(new Set([first, second]));
  redo(); redo();
  expect(cellRawContent(result.current.workbook.documents.s!, 'A2')).toBe('42');
  expect(overrides().cells[first]).toEqual({ fontWeight: 'normal' });
  await waitFor(() => expect(saves).toHaveLength(9));
  expect(saves).toEqual([
    JSON.stringify(format('bold')), 'content', JSON.stringify(format('normal')),
    JSON.stringify(format('bold')), 'content', JSON.stringify([
      { scope: 'cell', targetId: first, properties: { fontWeight: null } },
      { scope: 'cell', targetId: second, properties: { fontWeight: 'normal' } },
    ]), JSON.stringify(format('bold')), 'content', JSON.stringify(format('normal')),
  ]);

  undo();
  await waitFor(() => expect(saves).toHaveLength(10));
  const count = saves.length;
  write(format('bold'));
  expect(result.current.canRedo).toBe(true);
  expect(saves).toHaveLength(count);
  write([
    { scope: 'row', targetId: row2, properties: { fontWeight: 'bold' } },
    { scope: 'column', targetId: column, properties: { fontWeight: 'normal' } },
  ]);
  expect(result.current.canRedo).toBe(false);
  undo();
  expect(overrides().rows[row2]).toBeUndefined();
  expect(overrides().columns[column]).toBeUndefined();
  expect(result.current.contentHistoryFeedback?.scope).toMatchObject({ rows: new Set([row2]), columns: new Set([column]), cells: new Set() });
  expect(result.current.contentHistoryFeedback?.reveal).toHaveLength(1);
  redo();
  expect(overrides().rows[row2]).toEqual({ fontWeight: 'bold' });
  expect(overrides().columns[column]).toEqual({ fontWeight: 'normal' });
  await waitFor(() => expect(saves).toHaveLength(13));
});


it('replays every appearance property through the same affected-cell feedback', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 2 });
  const targets = sheet.content.columns.map(columnId => cellIdentityKey({ rowId: sheet.content.rows[0]!, columnId }));
  const properties = { fontWeight: 'bold', horizontalAlignment: 'right', numberFormat: { kind: 'percent', precision: 1 }, textColor: '#112233', fillColor: '#445566' } as const;
  const writes = targets.map((targetId): AppearanceWrite => ({ scope: 'cell', targetId, properties }));
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]) }));
  act(() => { result.current.commands.writeNumberFormats('s', writes); });
  act(() => result.current.commands.undo());
  expect(result.current.workbook.documents.s!.presentation.formatOverrides?.cells).toEqual({});
  const undo = result.current.contentHistoryFeedback!;
  expect(undo.scope?.cells).toEqual(new Set(targets));
  expect(undo.before).toEqual([]);
  act(() => result.current.commands.redo());
  expect(result.current.workbook.documents.s!.presentation.formatOverrides?.cells).toEqual(Object.fromEntries(targets.map(id => [id, properties])));
  expect(result.current.contentHistoryFeedback?.scope?.cells).toEqual(new Set(targets));
  expect(result.current.contentHistoryFeedback?.identity).not.toBe(undo.identity);
});
