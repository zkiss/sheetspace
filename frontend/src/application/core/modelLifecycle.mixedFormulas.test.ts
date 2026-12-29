import { describe, expect, it } from 'vitest';
import { sheetDocument } from '@test-support/workbookFactories';
import { calculatedProperty, declaration, freshColumns, manualProperty, modelWorkbook } from '@test-support/modelLifecycleFixtures';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { bindSheetToModel, replaceModelDeclaration } from './modelLifecycle';
import { refreshDerivedInstances } from '@workbook/formula/modelTemplate';
import type { Workbook } from '@workbook/core/model';

function success(result: ReturnType<typeof bindSheetToModel>): Workbook {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

describe('stored model lifecycle mixed formulas', () => {
  it('binds mixed declarations, preserves instances across insertion and renames, and re-prepares changed text', () => {
    const model = declaration([manualProperty('input', 'Input'), calculatedProperty('result', '=@Input[$1]+@Missing!A[1]+@bad[', 'Result')]);
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2, cells: { A1: '3', A2: '7' } });
    const bound = success(bindSheetToModel(modelWorkbook(model, [sheet]), 'sheet', model.id, freshColumns()));
    const template = bound.documents.sheet.modelFormulaBindings!.result;
    const current = bound.documents.sheet;
    expect(projectStoredFormula(template.content, bound, sheet.id).text).toBe('=@Input[$1]+@Missing!A[1]+@bad[');
    expect(projectStoredFormula(template.content, bound, sheet.id).analysis.references[0].lexeme.endpoints[0].value).toMatchObject({ columnId: current.content.columns[0], propertyId: 'input' });
    const instance = current.content.cells[cellIdentityKey({ rowId: current.content.rows[0], columnId: current.content.columns[1] })];
    expect(projectStoredFormula(instance, bound, sheet.id).text).toBe('=@Input[$1]+@Missing!A[1]+@bad[');
    expect(projectStoredFormula(instance, bound, sheet.id).analysis.references[0].lexeme.endpoints[0].value).toMatchObject({ columnId: current.content.columns[0], propertyId: 'input' });
    const reordered = { ...current, content: { ...current.content, rows: ['new', ...current.content.rows.slice().reverse()] } };
    const refreshed = refreshDerivedInstances({ ...bound, documents: { sheet: reordered } });
    for (const [key, value] of Object.entries(current.content.cells)) expect(refreshed.documents.sheet.content.cells[key]).toBe(value);
    expect(refreshed.documents.sheet.content.cells[cellIdentityKey({ rowId: 'new', columnId: current.content.columns[1] })]).toBeDefined();
    const renamed = success(replaceModelDeclaration(refreshed, { ...model, name: 'Renamed' }, freshColumns()));
    expect(renamed.documents.sheet.modelFormulaBindings!.result).toEqual(template);
    const changed = success(replaceModelDeclaration(renamed, { ...model, columns: [model.columns[0], calculatedProperty('result', '=@Input[1]*3', 'Result')] }, freshColumns()));
    expect(projectStoredFormula(changed.documents.sheet.modelFormulaBindings!.result.content, changed, sheet.id).text).toBe('=@Input[1]*3');
  });

  it('retains deleted target identity through replacement and declaration rename', () => {
    const model = declaration([calculatedProperty('result', '=@Source!A[1]', 'Result')]);
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '4' } });
    const output = sheetDocument({ id: 'sheet', name: 'Output', rowCount: 1, columnCount: 1, cells: { A1: 'existing' } });
    const bound = success(bindSheetToModel(modelWorkbook(model, [source, output]), 'sheet', model.id, freshColumns()));
    const replacement = sheetDocument({ id: 'replacement', name: 'Source', rowCount: 1, columnCount: 1, cells: { A1: '9' } });
    const changed = { ...bound, manifest: { ...bound.manifest, sheetIds: ['sheet', replacement.id] }, documents: { sheet: bound.documents.sheet, replacement } };
    const renamed = success(replaceModelDeclaration(changed, { ...model, columns: [calculatedProperty('result', '=@Source!A[1]', 'Renamed')] }, freshColumns()));
    expect(renamed.documents.sheet.modelFormulaBindings!.result).toEqual(bound.documents.sheet.modelFormulaBindings!.result);
    expect(new FormulaCalculation().updateStored(calculationProjection(renamed), renamed, { kind: 'structure' }).sheet.A1).toMatchObject({ display: '#REF!' });
    const current = renamed.documents.sheet;
    const appended = { ...current, content: { ...current.content, rows: [...current.content.rows, 'new'] } };
    const refreshed = refreshDerivedInstances({ ...renamed, documents: { ...renamed.documents, sheet: appended } });
    const derived = refreshed.documents.sheet.content.cells[cellIdentityKey({ rowId: 'new', columnId: current.content.columns[0] })];
    expect(derived).toContain('source');
    expect(new FormulaCalculation().updateStored(calculationProjection(refreshed), refreshed, { kind: 'structure' }).sheet.A2).toMatchObject({ display: '#REF!' });
  });

  it('materializes relative and anchored range recipes for each output row', () => {
    const model = declaration([manualProperty('input', 'Input'), calculatedProperty('result', '=SUM(@Input[$1]:Input[1])', 'Result')]);
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2, cells: { A1: '3', A2: '7' } });
    const bound = success(bindSheetToModel(modelWorkbook(model, [sheet]), 'sheet', model.id, freshColumns()));
    const result = new FormulaCalculation().updateStored(calculationProjection(bound), bound, { kind: 'structure' });
    expect(result.sheet.B1).toMatchObject({ value: 3 });
    expect(result.sheet.B2).toMatchObject({ value: 10 });
  });

});
