import { describe, expect, it, vi } from 'vitest';
import type { Workbook } from '@workbook/core/model';
import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { deferred } from '@test-support/apiClients';
import { admitEntryRecord } from './admitEntryRecord';
import type { EntrySubmission } from './modelEntrySession';

function setup() {
  const first = sheetDocument({ id: 'first', name: 'First', rowCount: 1, columnCount: 1 });
  const second = sheetDocument({ id: 'second', name: 'Second', rowCount: 2, columnCount: 1 });
  const unchanged = sheetDocument({ id: 'unchanged', name: 'Unchanged', rowCount: 1, columnCount: 1 });
  const before = workbookWithSheets([first, second, unchanged]);
  const saved = workbookWithSheets([
    { ...first, revision: 1, content: { ...first.content, rows: ['new', ...first.content.rows] } },
    { ...second, revision: 1, content: { ...second.content, rows: [...second.content.rows].reverse() } },
    unchanged,
  ]);
  let current = before;
  const coordinator = new WorkbookPersistenceCoordinator();
  const submission: EntrySubmission = { rowId: 'new', values: {} };
  const reconcile = vi.fn((workbook: Workbook) => { current = workbook; });
  const options = {
    sheetId: 'first', submission, coordinator,
    currentWorkbook: () => current, loadWorkbook: vi.fn(async () => before),
    prepare: vi.fn(() => [saved.documents.first!, saved.documents.second!].map((sheet) => ({ sheetId: sheet.id, order: sheet.content.rows }))),
    admit: vi.fn(async (_sheetId: string, request: { rowOrders: readonly { sheetId: string; order: readonly string[] }[] }) => ({ rowId: 'new', workbook: saved, receipt: { rowId: 'new', cells: [], sheets: [
      { sheetId: 'first', revision: 1 },
      ...(request.rowOrders.some((order) => order.sheetId === 'second') ? [{ sheetId: 'second', revision: 1 }] : []),
    ] } })), reconcile,
  };
  coordinator.setRecovery(options);
  return { before, saved, options, coordinator, submission, reconcile };
}

describe('atomic admission', () => {
  it('captures after all predecessors and adopts complete authoritative state and revisions', async () => {
    const { options, saved, coordinator } = setup();
    const drain = deferred<void>();
    const previous = coordinator.serialize(['first'], () => drain.promise);
    const pending = admitEntryRecord(options);
    expect(options.loadWorkbook).not.toHaveBeenCalled();
    drain.resolve();
    await previous;
    await pending;
    expect(options.admit).toHaveBeenCalledWith('first', expect.objectContaining({ rowOrders: options.prepare.mock.results[0]!.value }));
    expect(options.currentWorkbook()).toEqual(saved);
    expect(coordinator.revision('first')).toBe(1);
    expect(coordinator.revision('second')).toBe(1);
    expect(coordinator.revision('unchanged')).toBeUndefined();
  });

  it('does not capture or dispatch when a predecessor failed', async () => {
    const { options, coordinator } = setup();
    const drain = deferred<void>();
    const previous = coordinator.serialize(['first'], () => drain.promise);
    const pending = admitEntryRecord(options);
    drain.reject(new Error('failed save'));
    await expect(previous).rejects.toThrow('failed save');
    await expect(pending).rejects.toThrow('previous save failed');
    expect(options.admit).not.toHaveBeenCalled();
  });

  it('reloads authority after a malformed acknowledgement without retry', async () => {
    const { options, before } = setup();
    options.admit.mockResolvedValue({ rowId: 'other', workbook: before, receipt: { rowId: 'other', cells: [], sheets: [] } });
    await expect(admitEntryRecord(options)).rejects.toThrow('did not match');
    expect(options.admit).toHaveBeenCalledOnce();
    expect(options.reconcile).toHaveBeenCalledTimes(1);
  });

  it('rejects stale snapshots as a whole instead of mixing old metadata with new sheets', async () => {
    const { options, coordinator, before, saved } = setup();
    options.submission.values = {};
    options.admit.mockImplementation(async () => {
      coordinator.recordRevision('second', 3);
      return { rowId: 'new', workbook: saved, receipt: { rowId: 'new', cells: [], sheets: [{ sheetId: 'first', revision: 1 }, { sheetId: 'second', revision: 1 }] } };
    });
    await expect(admitEntryRecord(options)).rejects.toThrow('Could not save or reload the workbook.');
    expect(options.currentWorkbook()).toEqual(before);
    expect(coordinator.revision('second')).toBe(3);
  });

  it('does not dispatch for a locally removed target and reloads a server conflict', async () => {
    const { options, before } = setup();
    options.reconcile(workbookWithSheets([]));
    await expect(admitEntryRecord(options)).rejects.toThrow('no longer available');
    expect(options.admit).not.toHaveBeenCalled();
    options.reconcile(before);
    options.admit.mockRejectedValueOnce(new Error('conflict'));
    await expect(admitEntryRecord(options)).rejects.toThrow('conflict');
    expect(options.loadWorkbook).toHaveBeenCalledOnce();
  });

  it('uses ordinary tail admission without guessing sorting when prepare is absent', async () => {
    const { options } = setup();
    await admitEntryRecord({ ...options, prepare: undefined });
    expect(options.admit.mock.calls[0]![1].rowOrders).toEqual([]);
  });
});

it('does not fetch the workbook on successful admission', async () => {
  const { options, saved, reconcile } = setup();
  await admitEntryRecord(options);
  expect(options.loadWorkbook).not.toHaveBeenCalled();
  expect(reconcile).toHaveBeenCalledExactlyOnceWith(saved);
});
