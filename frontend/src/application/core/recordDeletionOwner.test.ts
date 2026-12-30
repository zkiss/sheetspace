import { expect, it, vi } from 'vitest';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { deferred } from '@test-support/apiClients';
import type { Workbook } from '@workbook/core/model';
import { deleteEntryRecord } from './recordDeletionOwner';
import type { RecordDeletionRequest } from './recordReplay';
import { deleteRow } from './deleteRow';

function setup() {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 3, columnCount: 1, cells: { A1: '3', A2: '2', A3: '1' } });
  const before: Workbook = { ...workbookWithSheets([{ ...sheet, modelId: 'model', sorting: [{ columnId: 's:column:1', direction: 'ascending' }] }]),
    dataModels: { model: { id: 'model', name: 'Model', columns: [] } } };
  let current = before;
  const coordinator = new WorkbookPersistenceCoordinator();
  const options = { coordinator, calculator: new FormulaCalculation(),
    currentWorkbook: () => current, loadWorkbook: vi.fn(async () => before), reconcile: vi.fn((value: Workbook) => { current = value; }),
    deleteRecord: vi.fn(async (_sheet: string, row: string, request: RecordDeletionRequest) => {
      const result = deleteRow(request.before, 's', row);
      if (!result.ok) throw new Error('Missing test row');
      return { rowId: row, workbook: result.value, receipt: { rowId: row, cells: [], sheets: [{ sheetId: 's', revision: request.before.documents.s!.revision + 1 }] } };
    }) };
  coordinator.setRecovery(options);
  return { options, before, sheet, coordinator };
}

it('drains and serializes before capturing induced sorting orders', async () => {
  const { options, sheet, coordinator, before } = setup();
  const hold = deferred<void>();
  const prior = coordinator.serialize(['s'], async () => hold.promise);
  const pending = deleteEntryRecord('s', sheet.content.rows[0]!, options);
  await Promise.resolve();
  expect(options.loadWorkbook).not.toHaveBeenCalled();
  hold.resolve(); await prior; await pending;
  expect(options.deleteRecord.mock.calls[0]![2]).toMatchObject({ before, rowOrders: [{ sheetId: 's', order: [sheet.content.rows[2], sheet.content.rows[1]] }] });
});

it('deletes an unsorted persisted row without calculating hypothetical sorting orders', async () => {
  const { options, sheet, before } = setup();
  delete before.documents.s!.sorting;
  const fork = vi.spyOn(options.calculator, 'fork');
  const row = sheet.content.rows[0]!;
  const result = await deleteEntryRecord('s', row, options);
  expect(fork).not.toHaveBeenCalled();
  expect(options.deleteRecord.mock.calls[0]![2].rowOrders).toEqual([]);
  expect(options.currentWorkbook().documents.s!.content.rows).not.toContain(row);
  expect(result.delta).toMatchObject({ sheetId: 's', rowId: row, deleted: true });
});

it('reloads the authoritative workbook after a failure and does not retry the deletion', async () => {
  const { options, sheet, before } = setup();
  options.deleteRecord.mockRejectedValueOnce(new Error('failed'));
  await expect(deleteEntryRecord('s', sheet.content.rows[0]!, options)).rejects.toThrow('failed');
  expect(options.loadWorkbook).toHaveBeenCalledOnce();
  expect(options.deleteRecord).toHaveBeenCalledOnce();
  expect(options.currentWorkbook()).toBe(before);
});

it.each(['unbound', 'missing model', 'missing row'])('rejects %s targets before dispatch', async (target) => {
  const { options, sheet, before } = setup();
  if (target === 'unbound') delete before.documents.s!.modelId;
  if (target === 'missing model') before.documents.s!.modelId = 'missing';
  const row = target === 'missing row' ? 'missing' : sheet.content.rows[0]!;
  await expect(deleteEntryRecord('s', row, options)).rejects.toThrow('no longer available');
  expect(options.deleteRecord).not.toHaveBeenCalled();
});
