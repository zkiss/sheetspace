import { expect, it } from 'vitest';
import { formulaPanelReferenceValues } from './formulaPanelValues';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { workbookFormulaReferenceResolver } from '@workbook/formula/reference';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import type { FormulaEvaluationSnapshot } from '@calculation/formulaValue';

const sheet = sheetDocument({ id: 'summary', name: 'Summary', rowCount: 2, columnCount: 2 });
const resolver = workbookFormulaReferenceResolver(workbookWithSheets([sheet]), sheet.id);
const coordinate = (key: string) => cellIdentityAt(sheet.content, key)!;
const blank = { kind: 'blank', display: '' };
const first = { kind: 'number', value: 7, display: '7' } as const;
const last = { kind: 'text', value: 'done', display: 'done' } as const;
const results: FormulaEvaluationSnapshot = { [sheet.id]: { A1: first, B2: last } };

it('distinguishes a blank resolved cell from an unavailable reference', () => {
  expect(formulaPanelReferenceValues({ kind: 'cell', sheetId: sheet.id, ...coordinate('B1') }, resolver, results)).toEqual(blank);
  expect(formulaPanelReferenceValues({ kind: 'cell', sheetId: sheet.id, ...coordinate('A1') }, resolver, results)).toEqual(first);
  expect(formulaPanelReferenceValues({ kind: 'cell', sheetId: 'deleted', ...coordinate('A1') }, resolver, results)).toBeUndefined();
});

it.each([['A1', 'B2'], ['B2', 'A1']])('shows values in display order for range %s:%s', (start, end) => {
  expect(formulaPanelReferenceValues({ kind: 'range', sheetId: sheet.id, start: coordinate(start), end: coordinate(end) }, resolver, results))
    .toEqual([first, blank, blank, last]);
});

it.each(['start', 'end'] as const)('does not show a partial range after its %s has been deleted', (endpoint) => {
  const missing = { ...coordinate('A1'), rowId: 'deleted' };
  expect(formulaPanelReferenceValues({
    kind: 'range', sheetId: sheet.id, start: coordinate('A1'), end: coordinate('B2'), [endpoint]: missing,
  }, resolver, results)).toEqual([]);
});
