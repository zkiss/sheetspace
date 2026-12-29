import { expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { prepareFunctionBody, prepareFunctionBodyEdit } from '@workbook/formula/formulaPreparation';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';

it('retains existing references amid malformed surrounding text without treating quoted examples as references', () => {
  const sheet = sheetDocument({ id: 'first', name: 'First', cells: { A1: '1', A2: '2', B1: '3', B2: '4' } });
  const workbook = workbookWithSheets([sheet]);
  const original = prepareFunctionBody('=x+@First!A[1]+@First!B[1]+"@First!A[1]"+', workbook, []);
  const reordered = { ...workbook, documents: { first: { ...sheet, content: { ...sheet.content, rows: [...sheet.content.rows].reverse() } } } };
  const draft = projectStoredFormula(original, reordered).text;
  const edited = prepareFunctionBodyEdit(draft.replace('=x+', '=y-'), original, reordered, ['param'], []);
  expect(edited).toBe(original.replace('=x+', '=y-'));
  expect(edited).toContain('"@First!A[1]"');
});

it('binds distinct and repeated qualified references without confusing their source positions', () => {
  const sheet = sheetDocument({ id: 'first', name: 'First', rowCount: 2, columnCount: 2 });
  const workbook = workbookWithSheets([sheet]);
  const a = prepareFunctionBody('=@First!A[1]', workbook, []).slice(1);
  const b = prepareFunctionBody('=@First!B[1]', workbook, []).slice(1);
  const old = prepareFunctionBody('=@First!A[1]+@First!B[1]+@First!A[1]', workbook, []);
  const next = prepareFunctionBodyEdit('=@First!B[1]+@First!A[1]+@First!A[1]+@First!B[1]', old, workbook, [], []);
  expect(next).toBe(`=${b}+${a}+${a}+${b}`);
});

it('keeps new broken references distinct from quoted text when editing a global body', () => {
  const workbook = workbookWithSheets([]);
  const original = prepareFunctionBody('=1', workbook, []);
  const draft = '="quoted ""#REF!"" text"& #REF!';
  const edited = prepareFunctionBodyEdit(draft, original, workbook, [], []);
  expect(projectStoredFormula(edited, workbook).text).toBe(draft);
  expect(edited).not.toBe(draft);
  expect(edited).toContain('"quoted ""#REF!"" text"');
});
