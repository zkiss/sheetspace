import { describe, expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { columnRenameTarget, renameColumn } from './renameColumn';

describe('column rename command', () => {
  it('uses actual property bindings and preserves every sheet when renaming', () => {
    const first = sheetDocument({ id: 'a', name: 'First', rowCount: 1, columnCount: 2 });
    const second = sheetDocument({ id: 'b', name: 'Second', rowCount: 1, columnCount: 2 });
    const book = { ...workbookWithSheets([first, second]), dataModels: { m: { id: 'm', name: 'Model', columns: [{ id: 'p', name: 'Cost', kind: 'manual' as const, type: 'float' as const }] } }, documents: {
      a: { ...first, modelId: 'm', modelColumnBindings: { p: first.content.columns[1] } },
      b: { ...second, modelId: 'm', modelColumnBindings: { p: second.content.columns[0] }, columnNames: { [second.content.columns[1]]: 'Other' } },
    } };
    expect(columnRenameTarget(book, 'a', first.content.columns[0])?.kind).toBe('ordinary');
    expect(columnRenameTarget(book, 'a', first.content.columns[1])?.kind).toBe('property');
    expect(renameColumn(book, 'a', first.content.columns[1], 'Other')).toEqual({ ok: false, reason: 'duplicate', sheetId: 'b' });
    expect(renameColumn(book, 'a', first.content.columns[1], ' ')).toEqual({ ok: false, reason: 'empty' });
    const renamed = renameColumn(book, 'a', first.content.columns[1], ' Price ');
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.value.dataModels?.m.columns[0].name).toBe('Price');
    expect(renamed.value.documents).toBe(book.documents);
    expect(renameColumn(renamed.value, 'a', first.content.columns[1], 'Price')).toEqual({ ok: true, value: renamed.value });
  });
});

it('rejects empty, duplicate, and deleted ordinary columns without changing existing names', () => {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', columnCount: 2 });
  const [first, second] = sheet.content.columns;
  const workbook = workbookWithSheets([{ ...sheet, columnNames: { [first!]: 'First', [second!]: 'Second' } }]);
  const before = structuredClone(workbook);
  expect(renameColumn(workbook, 'sheet', 'deleted', 'New')).toEqual({ ok: false, reason: 'unknown-column' });
  expect(renameColumn(workbook, 'sheet', first!, '    ')).toEqual({ ok: false, reason: 'empty' });
  expect(renameColumn(workbook, 'sheet', first!, '  Second ')).toEqual({ ok: false, reason: 'duplicate' });
  expect(workbook).toEqual(before);
});

it('rejects an existing model property name and changes only the requested property on retry', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', columnCount: 2, rowCount: 1 });
  const model = { id: 'm', name: 'Budget', columns: [
    { id: 'sales', name: 'Sales', kind: 'manual' as const, type: 'float' as const },
    { id: 'cost', name: 'Cost', kind: 'manual' as const, type: 'float' as const },
  ] };
  const [sales, cost] = sheet.content.columns;
  const workbook = { ...workbookWithSheets([{ ...sheet, modelId: model.id, modelColumnBindings: { sales, cost } }]), dataModels: { m: model } };

  expect(renameColumn(workbook, sheet.id, sales, ' Cost ')).toEqual({ ok: false, reason: 'duplicate' });
  const result = renameColumn(workbook, sheet.id, sales, 'Revenue');
  expect(result).toMatchObject({ ok: true, value: { dataModels: { m: { columns: [{ id: 'sales', name: 'Revenue' }, model.columns[1]] } } } });
  expect(workbook.dataModels.m.columns.map(({ name }) => name)).toEqual(['Sales', 'Cost']);
});

it('projects a previously bound cross-sheet reference under the new sole active name', async () => {
  const { formulaRawToCanonical, formulaRawToDisplay, workbookFormulaReferenceResolver } = await import('@workbook/formula/reference');
  const source = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 2 });
  const consumer = sheetDocument({ id: 'c', name: 'Consumer', rowCount: 1, columnCount: 1 });
  const before = workbookWithSheets([source, consumer]);
  const oldResolver = workbookFormulaReferenceResolver(before, consumer.id);
  const stored = formulaRawToCanonical('=@Source!A[1]:B[1]', oldResolver);
  const renamed = renameColumn(before, source.id, source.content.columns[0], 'Sales');
  expect(renamed.ok).toBe(true);
  if (!renamed.ok) return;
  const resolver = workbookFormulaReferenceResolver(renamed.value, consumer.id);
  expect(formulaRawToDisplay(stored, resolver)).toBe('=@Source!Sales[1]:B[1]');
  expect(formulaRawToCanonical('=@Source!A[1]', resolver)).toBe('=#REF!');
  expect(formulaRawToCanonical('=@Source!Sales[1]', resolver)).not.toBe('=@Source!Sales[1]');
});

it('round-trips both stable targets as a custom name shadows and then releases a default label', async () => {
  const { formulaRawToCanonical, formulaRawToDisplay, workbookFormulaReferenceResolver } = await import('@workbook/formula/reference');
  const source = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 2 });
  const consumer = sheetDocument({ id: 'c', name: 'Consumer', rowCount: 1, columnCount: 1 });
  const before = workbookWithSheets([source, consumer]);
  const old = formulaRawToCanonical('=@Source!A[1]+@Source!B[1]', workbookFormulaReferenceResolver(before, consumer.id));
  const shadow = renameColumn(before, source.id, source.content.columns[0], 'B');
  if (!shadow.ok) throw new Error(shadow.reason);
  const shadowResolver = workbookFormulaReferenceResolver(shadow.value, consumer.id);
  const display = formulaRawToDisplay(old, shadowResolver);
  expect(display).toBe('=@Source!B[1]+@Source!%B[1]');
  const rebound = formulaRawToCanonical(display, shadowResolver);
  expect(formulaRawToCanonical('=@Source!B[1]', shadowResolver)).not.toBe(formulaRawToCanonical('=@Source!%B[1]', shadowResolver));
  const released = renameColumn(shadow.value, source.id, source.content.columns[0], 'Sales');
  if (!released.ok) throw new Error(released.reason);
  const resolver = workbookFormulaReferenceResolver(released.value, consumer.id);
  expect(formulaRawToDisplay(old, resolver)).toBe('=@Source!Sales[1]+@Source!B[1]');
  expect(formulaRawToDisplay(rebound, resolver)).toBe('=@Source!Sales[1]+@Source!B[1]');
  expect(formulaRawToCanonical('=@Source!A[1]', resolver)).toBe('=#REF!');
  expect(formulaRawToCanonical('=@Source!%A[1]', resolver)).toBe('=#REF!');
});
