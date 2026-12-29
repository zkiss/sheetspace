import { prepareFunctionBody } from '@workbook/formula/formulaPreparation';
import { describe, expect, it } from 'vitest';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { evaluateFormulaCells } from './formulaEvaluator';
import { FormulaCalculation } from './formulaCalculation';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { formulaDiagnostic } from './formulaValue';

function evaluate(cells: Record<string, string>) {
  return evaluateFormulaCells(calculationProjection(workbookWithSheets([
    sheetDocument({ id: 's', name: 'Sheet', cells }),
  ]))).s;
}

describe('error handling and inspection', () => {
  it('selects fallback lazily and retains the selected error', () => {
    const values = evaluate({
      A1: '=IFERROR(1,UNKNOWN())', A2: '=IFERROR(1/0,2)',
      A3: '=IFERROR(1/0,UNKNOWN())', A4: '=IFERROR(@B[1],2)',
      A5: '=IFERROR(1,)', A6: '=IFERROR(1)', A7: '=IFERROR(1,@B[1]:B[2])',
      A8: '=IFERROR(1/0,2/0)',
    });
    expect(values.A1).toMatchObject({ kind: 'number', value: 1 });
    expect(values.A2).toMatchObject({ kind: 'number', value: 2 });
    expect(values.A3).toMatchObject({ kind: 'error', error: '#NAME!' });
    expect(values.A4).toMatchObject({ kind: 'blank' });
    expect(values.A5).toMatchObject({ kind: 'error', error: '#PARSE!' });
    expect(values.A8).toMatchObject({ kind: 'error', error: '#DIV/0!' });
    expect(formulaDiagnostic(values.A8)).toMatchObject({ message: 'Cannot divide 2 by zero.' });
    for (const key of ['A6', 'A7']) expect(values[key]).toMatchObject({ kind: 'error', error: '#VALUE!' });
  });

  it('rejects grouped canonical and positional row-reference ranges', () => {
    const result = evaluate({
      A1: '=ISERROR((@s:column:2[s:row:1]:s:column:2[s:row:2]))',
      A2: '=IFERROR(1,(@B[#1]:B[#2]))',
      A3: '=ISNUMBER((@B[1]:B[#2]))',
      B1: '=1/0',
    });
    for (const key of ['A1', 'A2', 'A3']) expect(result[key]).toMatchObject({ kind: 'error', error: '#VALUE!' });
  });

  it.each([
    ['ISBLANK', '@B[1]', true], ['ISBLANK', '""', false],
    ['ISTEXT', '""', true], ['ISTEXT', '"12"', true], ['ISTEXT', '12', false],
    ['ISNUMBER', '0', true], ['ISNUMBER', '"0"', false], ['ISNUMBER', 'FALSE', false],
    ['ISLOGICAL', 'FALSE', true], ['ISLOGICAL', '0', false],
    ['ISERROR', '1/0', true], ['ISERROR', '0', false],
    ['ISBLANK', '1/0', false], ['ISTEXT', '1/0', false],
    ['ISNUMBER', '1/0', false], ['ISLOGICAL', '1/0', false],
    ['ISNUMBER', '@B[2]', false], ['ISTEXT', '@B[3]', false],
  ])('%s inspects %s', (name, argument, expected) => {
    const result = evaluate({ A1: `=${name}(${argument})`, B2: '@date:2024-01-02', B3: '@datetime:2024-01-02 12:30' });
    expect(result.A1).toMatchObject({ kind: 'boolean', value: expected });
  });

  it('rejects ranges and invalid arity rather than inspecting their contents', () => {
    const result = evaluate({
      A1: '=ISERROR((@B[1]:B[2]))', A2: '=IFERROR(@B[1]:B[2],3)',
      A3: '=ISBLANK()', A4: '=ISNUMBER(1,2)', B1: '=1/0',
    });
    for (const key of ['A1', 'A2', 'A3', 'A4']) expect(result[key]).toMatchObject({ kind: 'error', error: '#VALUE!' });
  });

  it('preserves structural cycles including unvisited fallbacks', () => {
    const sheet = sheetDocument({ id: 's', name: 'Sheet', cells: {
      A1: '=IFERROR(1,@A[1])', A2: '=ISERROR(@B[2])', B2: '=@A[2]',
      A3: '=ISNUMBER(@A[1])', A4: '=IFERROR(1/0,2)',
    } });
    const result = new FormulaCalculation().update(calculationProjection(workbookWithSheets([sheet])), { kind: 'structure' }).s;
    for (const key of ['A1', 'A2', 'B2', 'A3']) expect(result[key]).toMatchObject({ kind: 'error', error: '#CYCLE!' });
    expect(result.A4).toMatchObject({ kind: 'number', value: 2 });
  });

  it('detects cycles through an unvisited workbook-function body', () => {
    const sheet = sheetDocument({ id: 's', name: 'Sheet', cells: { A1: '=IFERROR(1,loop())', B1: '=ISERROR(@A[1])' } });
    const workbook = { ...workbookWithSheets([sheet]), functions: [{ name: 'loop', body: prepareFunctionBody('=@Sheet!A[1]', workbookWithSheets([sheet]), []), parameters: [] }] };
    const result = new FormulaCalculation().update(calculationProjection(workbook), { kind: 'structure' }).s;
    for (const key of ['A1', 'B1']) expect(result[key]).toMatchObject({ kind: 'error', error: '#CYCLE!' });
  });

  it('invalidates both lazy arguments without recalculating unrelated formulas', () => {
    const calculation = new FormulaCalculation();
    let workbook = workbookWithSheets([sheetDocument({ id: 's', name: 'Sheet', cells: {
      A1: '1', B1: '2', C1: '=IFERROR(@A[1],@B[1])', D1: '=3+4',
    } })]);
    calculation.update(calculationProjection(workbook), { kind: 'structure' });
    for (const [key, content, expected] of [['B1', '5', 1], ['A1', '=1/0', 5], ['B1', '8', 8]] as const) {
      workbook = commitCellRawContent(workbook, 's', key, content);
      const evaluated: string[] = [];
      const result = calculation.update(calculationProjection(workbook), { kind: 'cells', cells: [{ sheetId: 's', key }] }, (_sheet, cell) => evaluated.push(cell)).s;
      expect(result.C1).toMatchObject({ kind: 'number', value: expected });
      expect(evaluated).toContain('C1');
      expect(evaluated).not.toContain('D1');
    }
  });
});
