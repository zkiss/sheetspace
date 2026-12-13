import { expect, it } from 'vitest';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { evaluateStoredFormulaCells } from '@calculation/formulaEvaluator';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { cellRawContent } from '@workbook/read/queries';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellFormulaPreview } from './cellFormulaPreview';

it('previews a formula draft across sheets without changing the stored cell', () => {
  const inputs = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '7' } });
  const forecast = sheetDocument({ id: 'out', name: 'Forecast', cells: { A1: '=2' } });
  const workbook = workbookWithSheets([inputs, forecast]);
  const target = { sheetId: forecast.id, cell: cellIdentityAt(forecast.content, 'A1')! };
  const results = evaluateStoredFormulaCells(calculationProjection(workbook), workbook);
  expect(cellFormulaPreview(workbook, target, '=2', results)).toBe('2');
  expect(cellFormulaPreview(workbook, target, '=@Inputs!A[1]*3', results)).toBe('21');
  expect(cellFormulaPreview(workbook, target, '=SUM(', results)).toBe('#PARSE!');
  expect(cellRawContent(workbook.documents.out, 'A1')).toBe('=2');
  expect(results.out.A1.display).toBe('2');
});

it('checks cycles against the draft rather than the saved contents', () => {
  const sheet = sheetDocument({ id: 'single', name: 'Single', cells: { A1: '2' } });
  const workbook = workbookWithSheets([sheet]);
  const target = { sheetId: sheet.id, cell: cellIdentityAt(sheet.content, 'A1')! };
  expect(cellFormulaPreview(workbook, target, '=@A[1]+1', {})).toBe('#CYCLE!');
});
