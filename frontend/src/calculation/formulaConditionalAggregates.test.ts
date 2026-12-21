import { describe, expect, it } from 'vitest';
import { formulaDiagnostic } from './formulaValue';
import { FormulaCalculation } from './formulaCalculation';
import { commitStoredCellContent } from '@workbook/mutations/operations';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { evaluateFormulaCells } from '@calculation/formulaEvaluator';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';

describe('conditional aggregate formula functions', () => {
  it('counts equality and ordered matches across cells and 2D ranges', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '9', B1: '10',
        A2: '="10"', B2: '11',
        D1: '=COUNTIF(@A[1]:B[2], ">=10")',
        D2: '=COUNTIF(@A[1]:B[2], 9)',
        D3: '=COUNTIF(@B[2], ">10")',
        D4: '=COUNTIF(@A[1]:B[2], "missing")',
        D5: '=COUNTIF(@B[1]:B[2], ">=10")',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.D1).toMatchObject({ kind: 'number', value: 2 });
    expect(results.D2).toMatchObject({ kind: 'number', value: 1 });
    expect(results.D3).toMatchObject({ kind: 'number', value: 1 });
    expect(results.D4).toMatchObject({ kind: 'number', value: 0 });
    expect(results.D5).toMatchObject({ kind: 'number', value: 2 });
  });

  it('matches blank, text, and boolean criteria without cross-category coercion', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '', A2: '=""', A3: 'FALSE', A4: 'TRUE', A5: '10', A6: '="10"',
        B1: '=COUNTIF(@A[1]:A[6], "=")',
        B2: '=COUNTIF(@A[1]:A[6], "<>")',
        B3: '=COUNTIF(@A[1]:A[6], TRUE)',
        B4: '=COUNTIF(@A[1]:A[6], "=""10""")',
        B5: '=COUNTIF(@A[1]:A[6], "=10")',
        B6: '=COUNTIF(@A[1]:A[6], @A[1])',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.B1).toMatchObject({ kind: 'number', value: 1 });
    expect(results.B2).toMatchObject({ kind: 'number', value: 5 });
    expect(results.B3).toMatchObject({ kind: 'number', value: 1 });
    expect(results.B4).toMatchObject({ kind: 'number', value: 1 });
    expect(results.B5).toMatchObject({ kind: 'number', value: 1 });
    expect(results.B6).toMatchObject({ kind: 'number', value: 1 });
  });

  it('sums aligned numeric values in two- and three-argument forms', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '1', B1: '-1', A2: '2', B2: 'open',
        A3: 'match', B3: '', A4: 'match', B4: 'text', A5: 'match', B5: 'TRUE',
        C1: '10', D1: '20', C2: '30', D2: '40',
        F1: '=SUMIF(@A[1]:B[2], ">0", @C[1]:D[2])',
        F2: '=SUMIF(@A[1]:B[2], ">0")',
        F3: '=SUMIF(@A[1]:B[2], "missing", @C[1]:D[2])',
        F4: '=SUMIF(@B[2], "open", @D[2])',
        F5: '=SUMIF(@A[3]:A[5], "match", @B[3]:B[5])',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.F1).toMatchObject({ kind: 'number', value: 40 });
    expect(results.F2).toMatchObject({ kind: 'number', value: 3 });
    expect(results.F3).toMatchObject({ kind: 'number', value: 0 });
    expect(results.F4).toMatchObject({ kind: 'number', value: 40 });
    expect(results.F5).toMatchObject({ kind: 'number', value: 0 });
  });

  it('checks positional SUMIF ranges against their resolved shape', () => {
    const sheet = sheetDocument({
      id: 'inputs', name: 'Inputs', rowCount: 3, columnCount: 3,
      cells: { A1: 'Design', A2: 'Print', A3: 'Design', B1: '60', B2: '15', B3: '40' },
    });
    const initial = workbookWithSheets([sheet]);
    const equal = prepareUserFormula('=SUMIF((@A[#1]:A), "Design", @B[#1]:B)', initial, sheet.id);
    const unequal = prepareUserFormula('=SUMIF(@A[#1]:A, "Design", @B[#2]:B)', initial, sheet.id);
    const workbook = commitStoredCellContent(commitStoredCellContent(initial, sheet.id, 'C1', equal), sheet.id, 'C2', unequal);
    const results = new FormulaCalculation().updateStored(calculationProjection(workbook), workbook, { kind: 'structure' }).inputs;

    expect(results.C1, JSON.stringify(formulaDiagnostic(results.C1))).toMatchObject({ kind: 'number', value: 100 });
    expect(formulaDiagnostic(results.C2)?.message).toBe('SUMIF criteria shape 3x1 does not match sum shape 2x1.');
  });

  it('validates arity, reference positions, criteria, and shapes before value evaluation', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '1', A2: '2',
        B1: '=COUNTIF(@A[1]:A[2])',
        B2: '=COUNTIF(1, 1)',
        B3: '=COUNTIF(@A[1]:A[2], @A[1]:A[2])',
        B4: '=COUNTIF(@A[1]:A[2], ">")',
        B5: '=SUMIF(@A[1]:A[2], 1, @A[1])',
        B6: '=SUMIF(@A[1]:A[2], 1, @Missing!A[1])',
        B7: '=SUMIF(@A[1]:A[2], 1, @Missing!A[1]:A[2])',
        B8: '=COUNTIF(@A[1]:A[2], @Missing!A[1])',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    for (const key of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']) {
      expect(results[key]).toMatchObject({ kind: 'error', error: '#VALUE!' });
    }
    expect(results.B7).toMatchObject({ kind: 'error', error: '#REF!' });
    expect(results.B8).toMatchObject({ kind: 'error', error: '#REF!' });
  });

  it('propagates criteria errors and only propagates sum errors at matching positions', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '0', A2: '1', A3: '=1/0',
        B1: '=1/0', B2: '=@Missing!A[1]', B3: '10',
        C1: '=SUMIF(@A[1], ">0", @B[1])',
        C2: '=SUMIF(@A[1]:A[2], ">0", @B[1]:B[2])',
        C3: '=COUNTIF(@A[1]:A[3], ">0")',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.C1).toMatchObject({ kind: 'number', value: 0 });
    expect(results.C2).toMatchObject({ kind: 'error', error: '#REF!' });
    expect(results.C3).toMatchObject({ kind: 'error', error: '#DIV/0!' });
  });

  it('propagates invalid criteria and errors in SUMIF criteria ranges', () => {
    const sheet = sheetDocument({
      id: 'sheet-1', name: 'Inputs',
      cells: {
        A1: '1', A2: '=1/0', B1: '10', B2: '20',
        C1: '=SUMIF(@A[1]:A[2], ">0", @B[1]:B[2])',
        C2: '=SUMIF(@A[1], ">", @B[1])',
        C3: '=SUMIF(@A[1], @Missing!A[1], @B[1])',
        C4: '=COUNTIF(@A[1], @Missing!A[1])',
      },
    });
    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.C1).toMatchObject({ kind: 'error', error: '#DIV/0!' });
    expect(results.C2).toMatchObject({ kind: 'error', error: '#VALUE!' });
    expect(results.C3).toMatchObject({ kind: 'error', error: '#REF!' });
    expect(results.C4).toMatchObject({ kind: 'error', error: '#REF!' });
  });

  it('evaluates cross-sheet criteria and sum ranges', () => {
    const inputs = sheetDocument({
      id: 'sheet-inputs', name: 'Inputs',
      cells: { A1: 'east', A2: 'west', A3: 'east', B1: '2', B2: '5', B3: '7' },
    });
    const outputs = sheetDocument({
      id: 'sheet-outputs', name: 'Outputs',
      cells: {
        A1: '=COUNTIF(@sheet-inputs!A[1]:A[3], "east")',
        A2: '=SUMIF(@sheet-inputs!A[1]:A[3], "east", @sheet-inputs!B[1]:B[3])',
      },
    });

    const results = evaluateFormulaCells(
      calculationProjection(workbookWithSheets([inputs, outputs])),
    )['sheet-outputs'];

    expect(results.A1).toMatchObject({ kind: 'number', value: 2 });
    expect(results.A2).toMatchObject({ kind: 'number', value: 9 });
  });

  it('rejects mismatched runtime ranges and a non-finite matching sum', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '1', A2: '2',
        B1: '1e308', B2: '1e308',
        C1: '=SUMIF(@A[1]:A[2], ">=0", @B[1])',
        C2: '=SUMIF(@A[1]:A[2], ">=0", @B[1]:B[2])',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.C1).toMatchObject({ kind: 'error', error: '#VALUE!' });
    expect(results.C2).toMatchObject({ kind: 'error', error: '#VALUE!' });
  });

  it('resolves grouped canonical ranges and rejects missing or mismatched stable targets', () => {
    const sheet = sheetDocument({
      id: 'sheet-1',
      name: 'Inputs',
      cells: {
        A1: '1', A2: '2',
        B1: '10', B2: '20',
        C1: '=SUMIF((@sheet-1:column:1[sheet-1:row:1]:sheet-1:column:1[sheet-1:row:2]), ">0", (@sheet-1:column:2[sheet-1:row:1]:sheet-1:column:2[sheet-1:row:2]))',
        C2: '=SUMIF(@sheet-1:column:1[sheet-1:row:1]:sheet-1:column:1[sheet-1:row:2], ">0", @sheet-1:column:2[sheet-1:row:1])',
        C3: '=COUNTIF(@missing-column[missing-row], 1)',
        C4: '=SUMIF(@missing-column[missing-row], 1)',
        C5: '=SUMIF(@sheet-1:column:1[sheet-1:row:1], 1, @missing-column[missing-row])',
      },
    });

    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet])))['sheet-1'];

    expect(results.C1).toMatchObject({ kind: 'number', value: 30 });
    for (const key of ['C2', 'C3', 'C4', 'C5']) {
      expect(results[key]).toMatchObject({ kind: 'error' });
    }
  });
});

it('attaches both matched source failures to a grouped SUMIF range', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', cells: {
    A1: '1', A2: '1', A3: '0',
    B1: '=1/0', B2: '=@Missing!A[1]', B3: '=UNKNOWN(1)',
    C1: '=SUMIF((@A[1]:A[3]), 1, (@B[1]:B[3]))',
  } });
  const result = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet]))).inputs.C1;

  expect(result).toMatchObject({ kind: 'error', error: '#DIV/0!' });
  const diagnostic = formulaDiagnostic(result!);
  expect(diagnostic?.message).toBe('Multiple matched sum cells failed.');
  expect(diagnostic?.causes.map(({ cell }) => cell?.rowId)).toEqual(sheet.content.rows.slice(0, 2));
});

it('reports a malformed SUMIF criterion even when there is a valid candidate and separate sum range', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '1', B1: '2', C1: '=SUMIF(@A[1],">",@B[1])' } });
  const result = evaluateFormulaCells(calculationProjection(workbookWithSheets([sheet]))).inputs.C1;
  expect(result).toMatchObject({ kind: 'error', error: '#VALUE!' });
  expect(formulaDiagnostic(result)?.message).toBe('Invalid criterion ">".');
});
