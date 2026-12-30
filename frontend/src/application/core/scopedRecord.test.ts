import { expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { applyRecordReceipt, recordGuards } from './scopedRecord';

function fixture() {
  const sheet = { ...sheetDocument({ id: 's', name: 'Sheet', rowCount: 1, columnCount: 1 }), modelId: 'm', modelColumnBindings: { p: 's-col-1' } };
  const column = sheet.content.columns[0];
  sheet.modelColumnBindings = { p: column };
  return { ...workbookWithSheets([sheet, sheetDocument({ id: 'other', name: 'Other' })]),
    dataModels: { m: { id: 'm', name: 'Model', columns: [{ id: 'p', name: 'Value', kind: 'manual' as const, type: 'string' as const }] } }, modelRevisions: { m: 3 }, functions: [] };
}

it('uses only target sheet and model revisions for a simple record', () => {
  const before = fixture();
  expect(recordGuards(before, 's', [])).toEqual({ sheets: [{ id: 's', revision: 0 }], models: [{ id: 'm', revision: 3 }], functions: [] });
  const column = before.documents.s.content.columns[0];
  const receipt = { rowId: 'row-new', cells: [{ rowId: 'row-new', columnId: column, content: 'value' }], sheets: [{ sheetId: 's', revision: 1 }] };
  const saved = applyRecordReceipt(before, 's', 'row-new', [], receipt, true, { p: 'value' });
  expect(saved.documents.s.content.cells[cellIdentityKey({ rowId: 'row-new', columnId: column })]).toBe('value');
  expect(saved.documents.other).toEqual(before.documents.other);
  expect(() => applyRecordReceipt(before, 's', 'row-new', [], receipt, true, { p: 'different' })).toThrow();
});

it('uses a conservative vector when sorting may depend on the record', () => {
  const before = fixture();
  before.documents.other.sorting = [{ columnId: before.documents.other.content.columns[0], direction: 'ascending' }];
  const guards = recordGuards(before, 's', []);
  expect(guards.sheets.map(({ id }) => id)).toEqual(['s', 'other']);
  expect(guards.membership).toBe(before.manifest.revision);
});

it('applies record deletion and only increments sheets whose order changed', () => {
  const before = fixture();
  const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 1 });
  before.documents.other = other;
  const row = before.documents.s.content.rows[0];
  const order = [...other.content.rows].reverse();
  const orders = [{ sheetId: 'other', order }];
  const receipt = { rowId: row, cells: [], sheets: [{ sheetId: 's', revision: 1 }, { sheetId: 'other', revision: 1 }] };
  const saved = applyRecordReceipt(before, 's', row, orders, receipt, false);
  expect(saved.documents.s.content.rows).toEqual([]);
  expect(saved.documents.other.content.rows).toEqual(order);
  expect(saved.documents.other.revision).toBe(1);
  const unchanged = [{ sheetId: 'other', order: other.content.rows }];
  expect(applyRecordReceipt(before, 's', row, unchanged, { ...receipt, sheets: [receipt.sheets[0]] }, false).documents.other.revision).toBe(0);
  expect(() => applyRecordReceipt(before, 's', row, orders, { ...receipt, sheets: [receipt.sheets[0]] }, false)).toThrow();
  expect(() => applyRecordReceipt(before, 's', row, [{ sheetId: 'other', order: [order[0], order[0]] }], receipt, false)).toThrow();
  expect(() => applyRecordReceipt(before, 's', row, orders, { ...receipt, cells: [{ rowId: row, columnId: 'bad', content: 'x' }] }, false)).toThrow();
});

it('rejects malformed or duplicated admitted cells and revision receipts', () => {
  const before = fixture();
  const column = before.documents.s.content.columns[0];
  const cell = { rowId: 'new', columnId: column, content: 'x' };
  const receipt = { rowId: 'new', cells: [cell], sheets: [{ sheetId: 's', revision: 1 }] };
  for (const invalid of [
    { ...receipt, cells: [cell, cell] },
    { ...receipt, cells: [{ ...cell, columnId: 'missing' }] },
    { ...receipt, cells: [{ ...cell, content: '' }] },
    { ...receipt, sheets: [{ sheetId: 's', revision: 2 }] },
    { ...receipt, sheets: [receipt.sheets[0], receipt.sheets[0]] },
  ]) expect(() => applyRecordReceipt(before, 's', 'new', [], invalid, true)).toThrow();
});

it('requires complete dependencies for a broad record operation', () => {
  const before = fixture();
  const fn = { name: 'F', parameters: [], body: '=1' };
  const sorted = { ...before, functions: [fn], functionRevisions: { F: { id: 'f-id', revision: 2 } } };
  const orders = [{ sheetId: 'other', order: sorted.documents.other.content.rows }];
  expect(recordGuards(sorted, 's', orders)).toMatchObject({ functions: [{ name: 'F', version: { id: 'f-id', revision: 2 } }], membership: sorted.manifest.revision });
  expect(() => recordGuards(sorted, 'missing', [])).toThrow('no longer available');
  expect(() => recordGuards({ ...sorted, dataModels: {} }, 's', [])).toThrow('no longer available');
  expect(() => recordGuards({ ...sorted, modelRevisions: {} }, 's', orders)).toThrow('Missing model revision');
  expect(() => recordGuards({ ...sorted, functionRevisions: {} }, 's', orders)).toThrow('Missing function revision');
});

it('rejects receipts for the wrong record or impossible row lifecycle', () => {
  const before = fixture();
  const row = before.documents.s.content.rows[0];
  const receipt = { rowId: 'new', cells: [], sheets: [{ sheetId: 's', revision: 1 }] };
  expect(() => applyRecordReceipt(before, 's', 'new', [], { ...receipt, rowId: 'foreign' }, true)).toThrow();
  expect(() => applyRecordReceipt(before, 'missing', 'new', [], receipt, true)).toThrow();
  expect(() => applyRecordReceipt(before, 's', row, [], { ...receipt, rowId: row }, true)).toThrow();
  expect(() => applyRecordReceipt(before, 's', 'new', [], receipt, false)).toThrow();
  expect(() => applyRecordReceipt(before, 's', 'new', [], { ...receipt, cells: [{ rowId: 'foreign', columnId: before.documents.s.content.columns[0], content: 'x' }] }, true)).toThrow();
  expect(() => applyRecordReceipt(before, 's', 'new', [], { ...receipt, sheets: [{ sheetId: 'other', revision: 1 }] }, true)).toThrow();
  expect(() => applyRecordReceipt(before, 's', 'new', [], receipt, true, { unknown: 'x' })).toThrow();
});
