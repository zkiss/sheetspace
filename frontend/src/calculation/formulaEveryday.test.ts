import { describe, expect, it } from 'vitest';
import { FormulaEvaluator, evaluateFormulaCells } from '@calculation/formulaEvaluator';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';

const sheet = sheetDocument({ id: 's', name: 'Sheet', cells: { A1: '1', B1: 'TRUE', A2: 'hello', B2: '=1/0' } });
const evaluator = new FormulaEvaluator(calculationProjection(workbookWithSheets([sheet])));
const evaluate = (formula: string) => evaluator.evaluateExpressionContent(`=${formula}`, 's');

describe('everyday scalar formulas', () => {
  it.each([
    ['1+2+3', { kind: 'number', value: 6 }],
    ['"1"+"2"+"3"', { kind: 'text', value: '123' }],
    ['1+"2"', { kind: 'error', error: '#VALUE!' }],
    ['TRUE+FALSE', { kind: 'error', error: '#VALUE!' }],
    ['@C[1]+"x"', { kind: 'error', error: '#VALUE!' }],
    ['@A[1]:B[1]+1', { kind: 'error', error: '#VALUE!' }],
    ['1/0+"x"', { kind: 'error', error: '#DIV/0!' }],
    ['concat()', { kind: 'text', value: '' }],
    ['CONCAT(5)', { kind: 'text', value: '5' }],
    ['CONCAT("x",@A[1]:B[1],@C[1],-0)', { kind: 'text', value: 'x1TRUE0' }],
    ['CONCAT(@A[1]:B[2])', { kind: 'error', error: '#DIV/0!' }],
    ['LEN("a😀b")', { kind: 'number', value: 3 }],
    ['LEFT("a😀b",2)', { kind: 'text', value: 'a😀' }],
    ['RIGHT("a😀b",2)', { kind: 'text', value: '😀b' }],
    ['RIGHT("abc",0)', { kind: 'text', value: '' }],
    ['MID("a😀b",2,9)', { kind: 'text', value: '😀b' }],
    ['MID("abc",8,2)', { kind: 'text', value: '' }],
    ['TRIM("  a   b  ")', { kind: 'text', value: 'a b' }],
    ['UPPER("straße")', { kind: 'text', value: 'STRASSE' }],
    ['LOWER("ABC")', { kind: 'text', value: 'abc' }],
    ['TRIM(" a\t  b ")', { kind: 'text', value: 'a\t b' }],
    ['TRIM(" a  \n")', { kind: 'text', value: 'a \n' }],
    ['LEFT("",9)', { kind: 'text', value: '' }],
    ['RIGHT("abc",99)', { kind: 'text', value: 'abc' }],
    ['LEN(1)', { kind: 'error', error: '#VALUE!' }],
    ['LEFT("a",-1)', { kind: 'error', error: '#VALUE!' }],
    ['MID("a",0,1)', { kind: 'error', error: '#VALUE!' }],
    ['LEFT("a",1.5)', { kind: 'error', error: '#VALUE!' }],
    ['ROUND(1.005,2)', { kind: 'number', value: 1.01 }],
    ['ROUND(-1.005,2)', { kind: 'number', value: -1.01 }],
    ['ROUNDUP(1.01,2)', { kind: 'number', value: 1.01 }],
    ['ROUNDDOWN(1.01,2)', { kind: 'number', value: 1.01 }],
    ['ROUND(150,-2)', { kind: 'number', value: 200 }],
    ['ROUND(0,-2)', { kind: 'number', value: 0 }],
    ['ROUND(0.004,2)', { kind: 'number', value: 0 }],
    ['ROUND(-0.004,2)', { kind: 'number', value: -0 }],
    ['ROUNDUP(-121,-1)', { kind: 'number', value: -130 }],
    ['ROUNDDOWN(-129,-1)', { kind: 'number', value: -120 }],
    ['INT(-1.1)', { kind: 'number', value: -2 }],
    ['MOD(-5,3)', { kind: 'number', value: 1 }],
    ['MOD(5,-3)', { kind: 'number', value: -1 }],
    ['MOD(5,3)', { kind: 'number', value: 2 }],
    ['POWER(0,0)', { kind: 'number', value: 1 }],
    ['POWER(0,-1)', { kind: 'error', error: '#DIV/0!' }],
    ['POWER(-1,0.5)', { kind: 'error', error: '#VALUE!' }],
    ['POWER(10,999)', { kind: 'error', error: '#VALUE!' }],
    ['MOD(1,0)', { kind: 'error', error: '#DIV/0!' }],
    ['ROUND(1,0.5)', { kind: 'error', error: '#VALUE!' }],
    ['ROUND(1,9999)', { kind: 'number', value: 1 }],
    ['ROUNDDOWN(1,-9999)', { kind: 'number', value: 0 }],
    ['ROUNDUP(1,-9999)', { kind: 'error', error: '#VALUE!' }],
    ['ROUND("1",2)', { kind: 'error', error: '#VALUE!' }],
    ['ROUND(1)', { kind: 'error', error: '#VALUE!' }],
    ['INT(1/0)', { kind: 'error', error: '#DIV/0!' }],
  ])('%s', (formula, expected) => {
    expect(evaluate(formula)).toEqual(expected);
  });

  it('evaluates stored workbook formulas and preserves row-major range ordering', () => {
    const input = sheetDocument({ id: 'input', name: 'Inputs', cells: {
      A1: 'one', B1: '2', A2: 'TRUE', B2: 'four',
      C1: '=CONCAT("[",@A[1]:B[2],"]")',
      C2: '="Total: " + "ok"',
    } });
    const results = evaluateFormulaCells(calculationProjection(workbookWithSheets([input])));
    expect(results.input.C1).toMatchObject({ kind: 'text', value: '[one2TRUEfour]' });
    expect(results.input.C2).toMatchObject({ kind: 'text', value: 'Total: ok' });
  });
});
