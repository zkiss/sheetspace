import { describe, expect, it, vi } from 'vitest';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import type { DataModel, Workbook } from '@workbook/core/model';
import { cellRawContent } from '@workbook/read/queries';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { appendRow } from '@workbook/mutations/operations';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { bindSheetToModel } from './modelLifecycle';
import { appendAndSortModelEntry, appendModelEntry, materializeAppendedModelRow } from './modelRowAppend';

const model: DataModel = { id: 'model', name: 'Model', columns: [
  { id: 'input', name: 'Input', kind: 'manual', type: 'float' },
  { id: 'output', name: 'Output', kind: 'calculated', type: 'float', formula: '=SUM(@Input[1])' },
] };

function boundWorkbook(): Workbook {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 2, cells: { A1: '3' } });
  const workbook: Workbook = { ...workbookWithSheets([sheet]), dataModels: { model } };
  const bound = bindSheetToModel(workbook, sheet.id, model.id, () => 'new');
  if (!bound.ok) throw new Error(bound.reason);
  return bound.value;
}

describe('appended model row materialization', () => {
  it('mirrors the derived contents of an appended row and keeps manual values', () => {
    const bound = boundWorkbook();
    const appended = { ...bound, documents: { sheet: appendRow(bound.documents.sheet!, 'server-row') } };

    const materialized = materializeAppendedModelRow(appended, 'sheet', 'server-row');

    const instance = cellRawContent(materialized.documents.sheet!, 'B2')!;
    expect(projectStoredFormula(instance, materialized, 'sheet').text).toBe('=SUM(@Input[2])');
    expect(projectStoredFormula(instance, materialized, 'sheet').analysis.references[0].reference?.coordinate).toEqual({ rowId: 'server-row', columnId: 'sheet:column:1' });
    expect(cellRawContent(materialized.documents.sheet!, 'A1')).toBe('3');
    expect(cellRawContent(materialized.documents.sheet!, 'A2')).toBeUndefined();
  });

  it('leaves an unbound sheet and a row without persisted templates untouched', () => {
    const unbound = workbookWithSheets([sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 2 })]);
    const appended = { ...unbound, documents: { sheet: appendRow(unbound.documents.sheet!, 'server-row') } };
    const metadataOnly = { ...appended, documents: { sheet: { ...appended.documents.sheet!, modelId: 'model', modelColumnBindings: { input: 'sheet:column:1', output: 'sheet:column:2' } } } };

    expect(materializeAppendedModelRow(appended, 'sheet', 'server-row')).toBe(appended);
    expect(materializeAppendedModelRow(metadataOnly, 'sheet', 'server-row')).toBe(metadataOnly);
  });

  it('reports no change when the appended row already holds the derived contents', () => {
    const bound = boundWorkbook();
    const appended = { ...bound, documents: { sheet: appendRow(bound.documents.sheet!, 'server-row') } };
    const materialized = materializeAppendedModelRow(appended, 'sheet', 'server-row');

    expect(materializeAppendedModelRow(materialized, 'sheet', 'server-row')).toBe(materialized);
  });
});

it('does not materialize a formula for a row removed before the append receipt arrives', () => {
  const workbook = boundWorkbook();
  expect(materializeAppendedModelRow(workbook, 'sheet', 'gone')).toBe(workbook);
});

it('does not restore calculated content into a column removed during the append', () => {
  const bound = boundWorkbook();
  const sheet = appendRow(bound.documents.sheet!, 'server-row');
  const changed = { ...bound, documents: { sheet: { ...sheet, content: { ...sheet.content, columns: sheet.content.columns.slice(0, 1) } } } };
  expect(materializeAppendedModelRow(changed, 'sheet', 'server-row')).toBe(changed);
});

it('rejects a stale record if the sheet or its property binding changed, before creating a row', () => {
  const workbook = boundWorkbook();
  const original = structuredClone(workbook);
  expect(() => appendModelEntry(workbook, 'deleted', 'model', 'server-row', { input: '9' })).toThrow('The sheet is no longer available.');
  expect(() => appendModelEntry(workbook, 'sheet', 'model', 'server-row', { removed: '9' })).toThrow('The model bindings changed.');
  expect(workbook).toEqual(original);
});

it('appends and materializes an unsorted record without a speculative calculation', () => {
  const workbook = boundWorkbook();
  const calculator = new FormulaCalculation();
  const fork = vi.spyOn(calculator, 'fork');
  const result = appendAndSortModelEntry(workbook, 'sheet', 'model', 'server-row', { input: '9' }, calculator);
  expect(result.orders).toEqual([]);
  expect(result.workbook).toEqual(appendModelEntry(workbook, 'sheet', 'model', 'server-row', { input: '9' }));
  expect(fork).not.toHaveBeenCalled();
});
