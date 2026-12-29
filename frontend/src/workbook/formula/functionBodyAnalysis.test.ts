import { describe, expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import type { CustomFunction } from '../core/model';
import { analyzeFunctionBody } from './functionBodyAnalysis';
import { prepareFunctionBody } from './formulaPreparation';
import { collectFormulaReferences, parseFormula } from './syntax';

const first = sheetDocument({ id: 'first', name: 'First', rowCount: 2, columnCount: 2 });
const second = sheetDocument({ id: 'second', name: 'Second', rowCount: 2, columnCount: 2 });
const workbook = workbookWithSheets([first, second]);
const definition = (body: string, names: string[] = ['a', 'b']): CustomFunction => ({ name: 'f', body, parameters: names.map((name) => ({ name, type: 'int' })) });

describe('function body syntax', () => {
  it('parses parameters lexically with precedence, calls, strings and exact spans', () => {
    const body = '=SUM(@a, @b*2, "a", a(3))';
    const analysis = analyzeFunctionBody(definition(body), workbook);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.syntax.tokens.map((token) => body.slice(token.sourceSpan.start, token.sourceSpan.end)).join('')).toBe(body);
    expect(analysis.syntax.result).toMatchObject({ kind: 'formula', expression: { kind: 'function', arguments: [
      { kind: 'parameter', name: 'A', sourceSpan: { start: 5, end: 7 } },
      { kind: 'binary', operator: '*', left: { kind: 'parameter', name: 'B' } },
      { kind: 'text', value: 'a' }, { kind: 'function', functionName: 'A' },
    ] } });
    if (analysis.syntax.result.kind === 'formula') expect(collectFormulaReferences(analysis.syntax.result.expression)).toEqual([]);
    expect(parseFormula('=a').kind).toBe('error');
  });

  it('accepts zero or many parameters and reports unrelated names and malformed text', () => {
    expect(analyzeFunctionBody(definition('=later()', []), workbook).diagnostics).toEqual([]);
    expect(analyzeFunctionBody(definition('=@p99', Array.from({ length: 100 }, (_, i) => `p${i}`)), workbook).diagnostics).toEqual([]);
    for (const body of ['=a+1', '=aa+1', '=SUM(@a,', '=~{invalid}', 'plain']) {
      expect(analyzeFunctionBody(definition(body), workbook).diagnostics[0].code).toBe('#PARSE!');
    }
  });

  it('accepts only explicitly named sheets and does not trust internal identity spelling', () => {
    const body = prepareFunctionBody('=@a+@Second!B[2]', workbook, ['a', 'b']);
    const analysis = analyzeFunctionBody(definition(body), workbook);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.bound?.references.map((entry) => entry.reference?.coordinate)).toEqual([
      { columnId: second.content.columns[1], rowId: second.content.rows[1] },
    ]);
    for (const raw of ['=@A[1]', '=@Missing!A[1]', `=@${first.content.columns[0]}[${first.content.rows[0]}]`]) {
      const invalid = analyzeFunctionBody(definition(prepareFunctionBody(raw, workbook, ['a', 'b'])), workbook);
      expect(invalid.diagnostics[0].code).toBe('#REF!');
    }
    const unsafe = analyzeFunctionBody(definition(`=@${first.content.columns[0]}[${first.content.rows[0]}]`), workbook);
    expect(unsafe.bound?.result).toMatchObject({ kind: 'error', error: '#REF!' });
  });
});
