import { expect, it } from 'vitest';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { decodeWorkbookBundle, encodeWorkbookBundle } from '@infrastructure/persistence/workbookApi';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { cellRawContent } from '@workbook/read/queries';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { FormulaCalculation } from './formulaCalculation';
import { formulaDiagnostic } from './formulaValue';
import { setCustomFunction } from './customFunctions';

it('reloads bound everyday formulas and recalculates a model property and its callers', () => {
  const input = sheetDocument({ id: 'inputs', name: 'Inputs', rowCount: 1, columnCount: 2, cells: { A1: '2' } });
  const output = sheetDocument({ id: 'summary', name: 'Summary', rowCount: 1, columnCount: 1 });
  const model = { id: 'model', name: 'Model', columns: [
    { id: 'input', name: 'Input', kind: 'manual' as const, type: 'int' as const },
    { id: 'total', name: 'Total', kind: 'calculated' as const, type: 'int' as const, formula: '=ROUND(@Input*2,0)' },
  ] };
  const binding = bindSheetToModel({ ...workbookWithSheets([input, output]), dataModels: { model } }, input.id, model.id, () => 'new-column');
  if (!binding.ok) throw new Error(binding.reason);
  const admitted = setCustomFunction(binding.value, { name: 'label', parameters: [], body: '=CONCAT("Total: ",@Inputs!Total[1])', identity: 'label-lineage' });
  if (!admitted.ok) throw new Error(admitted.error);
  let workbook = commitCellRawContent(admitted.workbook, 'summary', 'A1', '=label()');
  const propertyRaw = cellRawContent(workbook.documents.inputs, 'B1')!;
  const functionBinding = workbook.functions![0].bodyBindings!.summary;
  expect(projectStoredFormula(propertyRaw, workbook, 'inputs').text).toBe('=ROUND(@Input[1]*2,0)');
  expect(projectStoredFormula(functionBinding, workbook, 'summary').text).toBe('=CONCAT("Total: ",@Inputs!Total[1])');
  expect(projectStoredFormula(functionBinding, workbook, 'summary').analysis.references).toMatchObject([{ live: true }]);
  const calculate = (current: typeof workbook) => new FormulaCalculation().updateStored(calculationProjection(current), current, { kind: 'structure' });
  expect(calculate(workbook).summary.A1).toMatchObject({ kind: 'text', value: 'Total: 4' });

  workbook = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(workbook))));
  expect(cellRawContent(workbook.documents.inputs, 'B1')).toBe(propertyRaw);
  expect(workbook.functions![0].body).toBe('=CONCAT("Total: ",@Inputs!Total[1])');
  expect(workbook.functions![0].bodyBindings!.summary).toBe(functionBinding);
  expect(cellRawContent(workbook.documents.summary, 'A1')).toBe('=label()');
  expect(projectStoredFormula(functionBinding, workbook, 'summary').analysis.references).toMatchObject([{ live: true }]);
  expect(calculate(workbook).summary.A1).toMatchObject({ kind: 'text', value: 'Total: 4' });
  workbook = commitCellRawContent(workbook, 'inputs', 'A1', '3');
  expect(calculate(workbook).summary.A1).toMatchObject({ kind: 'text', value: 'Total: 6' });
  workbook = commitCellRawContent(workbook, 'inputs', 'A1', 'bad');
  expect(formulaDiagnostic(calculate(workbook).summary.A1)).toMatchObject({ cell: { sheetId: 'summary' }, causes: [{ cell: { sheetId: 'inputs' } }] });
  const source = workbook.documents.inputs;
  const removed = { ...workbook, documents: { ...workbook.documents, inputs: { ...source, content: { ...source.content, rows: [] } } } };
  expect(projectStoredFormula(functionBinding, removed, 'summary').analysis.diagnostics).toContainEqual(expect.objectContaining({ kind: 'reference', code: '#REF!' }));
});
