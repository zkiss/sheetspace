import { expect, it } from 'vitest';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import type { Workbook } from '@workbook/core/model';
import type { CellKey } from '@workbook/core/address';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { sheetsInOrder, cellRawContent } from '@workbook/read/queries';
import { buildUkTaxDemoWorkbook } from './ukTaxDemo';

function calculate(workbook: Workbook) {
  const values = new FormulaCalculation().updateStored(calculationProjection(workbook), workbook, { kind: 'structure' });
  expect(Object.values(values).flatMap(Object.values).filter(({ kind }) => kind === 'error')).toEqual([]);
  return Object.fromEntries(sheetsInOrder(workbook).map(({ id, name }) => [name, values[id]!]));
}

function withInputs(inputs: Record<string, number>, workbook = buildUkTaxDemoWorkbook()) {
  const sheet = sheetsInOrder(workbook).find(({ name }) => name === 'Tax inputs')!;
  return Object.entries(inputs).reduce((current, [key, value]) => commitCellRawContent(current, sheet.id, key as CellKey, String(value)), workbook);
}

it('loads only zero personal amounts, retaining the statutory tax parameters and sources', () => {
  const workbook = buildUkTaxDemoWorkbook();
  const values = calculate(workbook);
  const input = sheetsInOrder(workbook).find(({ name }) => name === 'Tax inputs')!;
  expect(input.content.rows.map((_, index) => cellRawContent(input, `B${index + 1}` as CellKey))).toEqual(Array(13).fill('0'));
  expect(values['UK Self Assessment 2026/27']).toMatchObject({
    B1: { value: 0 }, B2: { value: 0 }, B3: { value: 0 }, B4: { value: 0 }, B5: { value: 'OK' },
  });
  expect(values['Income and allowances']).toMatchObject({ B5: { value: 12570 }, B6: { value: 37700 }, B7: { value: 125140 } });
  expect(values['Pension annual allowance']).toMatchObject({ B3: { value: 60000 }, B5: { value: 0 }, B6: { value: 0 } });
  const params = sheetsInOrder(workbook).find(({ name }) => name === 'Tax parameters 2026-27')!;
  expect(params.content.rows.slice(0, 21).map((_, index) => cellRawContent(params, `B${index + 1}` as CellKey))).toEqual(
    ['12570', '100000', '37700', '125140', '0.2', '0.4', '0.45', '5000', '1000', '500', '500', '0.1075', '0.3575', '0.3935', '60000', '10000', '200000', '260000', '3000', '0.18', '0.24'],
  );
  for (let index = 1; index <= 23; index++) expect(cellRawContent(params, `C${index}` as CellKey)).toMatch(/^https:\/\/www\.gov\.uk\//);
});

it('calculates income, interest, dividends, split-rate CGT and credits from synthetic inputs', () => {
  const values = calculate(withInputs({ B1: 30000, B2: 1500, B3: 2000, B4: 3000, B5: 25, B11: 25000, B12: 500 }));
  expect(values['Tax by band']).toMatchObject({
    E1: { value: 3486 }, E2: { value: 100 }, E3: { value: 161.25 },
    B6: { value: 16770 }, C6: { value: 5230 }, E6: { value: expect.closeTo(4273.8) },
  });
  expect(values['UK Self Assessment 2026/27']).toMatchObject({ B1: { value: expect.closeTo(8021.05) }, B4: { value: expect.closeTo(4496.05) } });
});

it('grosses up contributions, extends bands, tapers the pension allowance and assesses the excess', () => {
  const values = calculate(withInputs({ B1: 230000, B2: 2000, B3: 1500, B6: 8000, B7: 80000, B8: 50000, B9: 5000, B10: 4000, B11: 7000 }));
  expect(values['Income and allowances']).toMatchObject({
    B2: { value: 10000 }, B3: { value: 5000 }, B4: { value: 218500 }, B5: { value: 0 }, B6: { value: 52700 }, B7: { value: 140140 },
  });
  expect(values['Pension annual allowance']).toMatchObject({
    B1: { value: 273500 }, B2: { value: 313500 }, B3: { value: 33250 }, B4: { value: 38250 }, B5: { value: 90000 }, B6: { value: 51750 },
  });
  expect(values['Tax by band']?.E4).toMatchObject({ value: 23287.5 });
  expect(values['UK Self Assessment 2026/27']?.B4).toMatchObject({ value: expect.closeTo(111494) });
});

it('reports review conditions and uses the separately editable rates', () => {
  const original = buildUkTaxDemoWorkbook();
  const parameters = sheetsInOrder(original).find(({ name }) => name === 'Tax parameters 2026-27')!;
  const revised = commitCellRawContent(original, parameters.id, 'B12', '0.15');
  const response = calculate(withInputs({ B1: 30000, B3: 1500 }, revised));
  expect(response['Tax by band']?.E3).toMatchObject({ value: 150 });
  expect(calculate(withInputs({ B1: 10000, B2: 1000 }))['UK Self Assessment 2026/27']?.B5).toMatchObject({ value: 'Review PA allocation' });
  expect(calculate(withInputs({ B7: 100, B8: 200 }))['UK Self Assessment 2026/27']?.B5).toMatchObject({ value: 'Check pension inputs' });
  expect(calculate(withInputs({ B1: 500, B6: 800 }))['UK Self Assessment 2026/27']?.B5).toMatchObject({ value: 'Check earnings limit' });
});

it('builds fresh sheet and axis identities while preserving custom functions', () => {
  const existing = [{ name: 'MY_RULE', parameters: [], body: '=1' }];
  const first = buildUkTaxDemoWorkbook(existing);
  const second = buildUkTaxDemoWorkbook(first.functions);
  expect(second.functions).toEqual(existing);
  const ids = (workbook: Workbook) => sheetsInOrder(workbook).flatMap(({ id, content }) => [id, ...content.rows, ...content.columns]);
  const prior = new Set(ids(first));
  expect(ids(second).filter((id) => prior.has(id))).toEqual([]);
});

it('respects the personal allowance taper, pension threshold equality and minimum taper floor', () => {
  const personal = calculate(withInputs({ B1: 110000 }));
  expect(personal['Income and allowances']?.B5).toMatchObject({ value: 7570 });
  expect(personal['UK Self Assessment 2026/27']?.B4).toMatchObject({ value: 33432 });
  const threshold = calculate(withInputs({ B1: 200000, B7: 100000 }));
  expect(threshold['Pension annual allowance']?.B3).toMatchObject({ value: 60000 });
  const floor = calculate(withInputs({ B1: 350000, B7: 100000 }));
  expect(floor['Pension annual allowance']).toMatchObject({ B3: { value: 10000 }, B6: { value: 90000 } });
});
