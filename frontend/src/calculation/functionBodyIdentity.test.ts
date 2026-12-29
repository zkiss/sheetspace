import { describe, expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { displayFunctionBody, setCustomFunction } from './customFunctions';
import { analyzeFunctionBody } from '@workbook/formula/functionBodyAnalysis';
import { FormulaCalculation } from './formulaCalculation';
import { calculationProjection } from '@workbook/read/calculationProjection';
import type { Workbook } from '@workbook/core/model';

function save(workbook: Workbook, body: string, previousName?: string): Workbook {
  const result = setCustomFunction(workbook, { name: 'value', parameters: [], body }, previousName);
  if (!result.ok) throw new Error(result.error);
  return result.workbook;
}
const calculate = (workbook: Workbook) => new FormulaCalculation().update(calculationProjection(workbook), { kind: 'structure' });

describe('global function body identities', () => {
  it('uses the same qualified reference for every caller and never binds unqualified references', () => {
    const first = sheetDocument({ id: 'first', name: 'First', cells: { A1: '2', B1: '=value()' } });
    const second = sheetDocument({ id: 'second', name: 'Second', cells: { A1: '9', B1: '=value()' } });
    let workbook = save(workbookWithSheets([first, second]), '=@First!A[1]');
    expect(calculate(workbook).first.B1).toMatchObject({ kind: 'number', value: 2 });
    expect(calculate(workbook).second.B1).toMatchObject({ kind: 'number', value: 2 });
    const third = sheetDocument({ id: 'third', name: 'Third', cells: { A1: '3', B1: '=value()' } });
    workbook = { ...workbook, manifest: { ...workbook.manifest, sheetIds: [...workbook.manifest.sheetIds, third.id] }, documents: { ...workbook.documents, third } };
    expect(calculate(workbook).third.B1).toMatchObject({ kind: 'number', value: 2 });
    workbook = save(workbook, '=@A[1]', 'value');
    for (const id of ['first', 'second', 'third']) expect(calculate(workbook)[id].B1).toMatchObject({ error: '#REF!' });
  });

  it('preserves disjoint references when projected addresses change, and binds deliberate replacements anew', () => {
    const sheet = sheetDocument({ id: 'first', name: 'First', cells: { A1: '2', A2: '9', B1: '=value()' } });
    let workbook = save(workbookWithSheets([sheet]), '=(1+@First!A[1])+1');
    const before = workbook.functions![0].body;
    const reordered = { ...sheet, content: { ...sheet.content, rows: [sheet.content.rows[1], sheet.content.rows[0], ...sheet.content.rows.slice(2)] } };
    workbook = { ...workbook, documents: { first: reordered } };
    expect(displayFunctionBody(workbook.functions![0], workbook)).toBe('=(1+@First!A[2])+1');
    workbook = save(workbook, '=(2+@First!A[2])+3', 'value');
    expect(workbook.functions![0].body).toBe(before.replace('(1+', '(2+').replace(')+1', ')+3'));
    expect(calculate(workbook).first.B2).toMatchObject({ kind: 'number', value: 7 });
    workbook = save(workbook, '=@First!A[1]+2', 'value');
    expect(calculate(workbook).first.B2).toMatchObject({ kind: 'number', value: 11 });
  });

  it('projects renamed targets and retains deleted identity even after another sheet reuses the name', () => {
    const first = sheetDocument({ id: 'first', name: 'First', cells: { A1: '=value()' } });
    const target = sheetDocument({ id: 'target', name: 'Target', cells: { A1: '3' } });
    let workbook = save(workbookWithSheets([first, target]), '=@Target!A[1]');
    const body = workbook.functions![0].body;
    const replacement = sheetDocument({ id: 'replacement', name: 'Target', cells: { A1: '8' } });
    workbook = { ...workbook, documents: { first, target: { ...target, name: 'Renamed' }, replacement } };
    expect(displayFunctionBody(workbook.functions![0], workbook)).toBe('=@Renamed!A[1]');
    workbook = save(workbook, '=@Renamed!A[1]+1', 'value');
    expect(workbook.functions![0].body).toBe(body + '+1');
    expect(calculate(workbook).first.A1).toMatchObject({ kind: 'number', value: 4 });
    workbook = { ...workbook, manifest: { ...workbook.manifest, sheetIds: [first.id, replacement.id] }, documents: { first, replacement } };
    expect(displayFunctionBody(workbook.functions![0], workbook)).toBe('=#REF!+1');
    workbook = save(workbook, '=#REF!+2', 'value');
    expect(workbook.functions![0].body).toBe(body + '+2');
    expect(analyzeFunctionBody(workbook.functions![0], workbook).diagnostics).toContainEqual(expect.objectContaining({ code: '#REF!' }));
    expect(calculate(workbook).first.A1).toMatchObject({ error: '#REF!' });
    workbook = save(workbook, '=@Target!A[1]+2', 'value');
    expect(calculate(workbook).first.A1).toMatchObject({ kind: 'number', value: 10 });
  });

  it('does not silently bind a missing reference when a matching sheet later appears', () => {
    const first = sheetDocument({ id: 'first', name: 'First', cells: { A1: '=value()' } });
    const replacement = sheetDocument({ id: 'replacement', name: 'Missing', cells: { A1: '8' } });
    let workbook = save(workbookWithSheets([first]), '=@Missing!A[1]');
    const body = workbook.functions![0].body;
    workbook = { ...workbook, manifest: { ...workbook.manifest, sheetIds: ['first', 'replacement'] }, documents: { first, replacement } };
    workbook = save(workbook, '=@Missing!A[1]+1', 'value');
    expect(workbook.functions![0].body).toBe(body + '+1');
    expect(calculate(workbook).first.A1).toMatchObject({ error: '#REF!' });
    workbook = save(workbook, '=SUM(', 'value');
    expect(calculate(workbook).first.A1).toMatchObject({ error: '#PARSE!' });
    workbook = save(workbook, '=@Missing!A[1]', 'value');
    expect(calculate(workbook).first.A1).toMatchObject({ kind: 'number', value: 8 });
  });
});
