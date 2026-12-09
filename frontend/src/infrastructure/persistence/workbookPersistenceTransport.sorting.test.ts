import { expect, it, vi } from 'vitest';
import { WorkbookApiError } from './workbookApi';
import { WorkbookPersistenceTransport } from './workbookPersistenceTransport';
import { sheetDocument } from '@test-support/workbookFactories';

function setup() {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2, revision: 7 });
  const after = { rows: [...sheet.content.rows].reverse(), sorting: [{ columnId: sheet.content.columns[0]!, direction: 'ascending' as const }] };
  const intent = { kind: 'write-sorting' as const, sheetId: sheet.id, before: { rows: sheet.content.rows, sorting: [] }, after };
  const entry = { intent, operationId: 'sort-op', affectedSheetIds: [sheet.id] };
  const writeSorting = vi.fn(), loadSheet = vi.fn().mockResolvedValue(sheet);
  const transport = new WorkbookPersistenceTransport({ writeSorting, loadSheet });
  const applied = { ...sheet, revision: 8, content: { ...sheet.content, rows: after.rows }, sorting: after.sorting };
  return { sheet, entry, loadSheet, writeSorting, transport, applied };
}

it('does not write sorting without a proven revision', async () => {
  const { entry, transport, writeSorting, loadSheet } = setup();
  await expect(transport.execute(entry)).resolves.toMatchObject({ kind: 'blocked', reason: expect.stringContaining('revision') });
  expect(loadSheet).not.toHaveBeenCalled();
  expect(writeSorting).not.toHaveBeenCalled();
});

it('reports a remotely deleted sorted sheet rather than attempting to recreate it', async () => {
  const { sheet, entry, transport, writeSorting, loadSheet } = setup();
  transport.recordRevision(sheet.id, 6);
  loadSheet.mockRejectedValue(new WorkbookApiError('gone', 404, 'sheet-not-found'));
  await expect(transport.execute(entry)).resolves.toEqual({ kind: 'missing-sheet', sheetIds: [sheet.id] });
  expect(writeSorting).not.toHaveBeenCalled();
});

it('acknowledges already-applied sorting without sending another write', async () => {
  const { sheet, entry, transport, writeSorting, loadSheet, applied } = setup();
  transport.recordRevision(sheet.id, 6);
  loadSheet.mockResolvedValue(applied);
  await expect(transport.execute(entry)).resolves.toEqual({ kind: 'saved', revisions: [{ sheetId: sheet.id, revision: 8 }] });
  expect(writeSorting).not.toHaveBeenCalled();
  expect(transport.revision(sheet.id)).toBe(8);
});

it('does not mistake a matching row order with different criteria for an applied sort', async () => {
  const { sheet, entry, transport, writeSorting, loadSheet, applied } = setup();
  transport.recordRevision(sheet.id, 6);
  loadSheet.mockResolvedValue({ ...applied, sorting: [{ columnId: sheet.content.columns[1]!, direction: 'ascending' }] });
  await expect(transport.execute(entry)).rejects.toThrow('Sorting differs from the expected prior state');
  expect(writeSorting).not.toHaveBeenCalled();
});

it.each([
  ['domain refusal', new WorkbookApiError('forbidden', 403, 'forbidden'), 1, 1],
  ['ambiguous disconnect', new TypeError('network disconnected'), 1, 2],
  ['repeated conflict', new WorkbookApiError('conflict', 409, 'sheet-revision-conflict'), 2, 3],
] as const)('does not write sorting again beyond its recovery budget on %s', async (_failure, error, writes, reads) => {
  const { sheet, entry, transport, writeSorting, loadSheet } = setup();
  transport.recordRevision(sheet.id, 6);
  loadSheet.mockImplementation(async () => ({ ...sheet, revision: 6 + loadSheet.mock.calls.length }));
  writeSorting.mockRejectedValue(error);
  await expect(transport.execute(entry)).rejects.toBe(error);
  expect(loadSheet).toHaveBeenCalledTimes(reads);
  expect(writeSorting).toHaveBeenCalledTimes(writes);
  for (let i = 1; i <= writes; i += 1) {
    expect(writeSorting).toHaveBeenNthCalledWith(i, sheet.id, entry.intent.after.sorting, entry.intent.after.rows, 6 + i);
  }
});
