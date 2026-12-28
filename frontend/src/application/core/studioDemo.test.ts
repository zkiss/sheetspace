import { expect, it } from 'vitest';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { applyAxisPermutation } from '@workbook/mutations/reorderAxis';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { cellRawContent, sheetsInOrder } from '@workbook/read/queries';
import { appendModelEntry } from './modelRowAppend';
import { deleteRow } from './deleteRow';
import { buildStudioDemoWorkbook } from './studioDemo';

it('opens an error-free studio workbook with linked model records, budgets and margins', () => {
  const workbook = buildStudioDemoWorkbook();
  const [report, labour, expenses, team, freelance, purchases] = sheetsInOrder(workbook);
  const snapshot = new FormulaCalculation().updateStored(calculationProjection(workbook), workbook, { kind: 'structure' });

  expect(sheetsInOrder(workbook).map(({ name }) => name)).toEqual([
    'Project Profitability', 'Labour Summary', 'Expense Summary', 'Team Time', 'Freelance Time', 'Project Expenses',
  ]);
  expect(Object.values(snapshot).flatMap(Object.values).filter(({ kind }) => kind === 'error')).toEqual([]);
  expect(team!.modelId).toBeDefined();
  expect(team!.modelId).toBe(freelance!.modelId);
  expect(purchases!.modelId).not.toBe(team!.modelId);
  expect(snapshot[team!.id]?.G1).toMatchObject({ kind: 'number', value: 620 });
  expect(snapshot[freelance!.id]?.H4).toMatchObject({ kind: 'number', value: 0 });
  expect(snapshot[labour!.id]?.D2).toMatchObject({ kind: 'number', value: 5188 });
  expect(snapshot[expenses!.id]?.B2).toMatchObject({ kind: 'number', value: 2000 });
  expect(projectStoredFormula(cellRawContent(report!, 'L5')!, workbook, report!.id).text)
    .toBe("=BUDGET_STATUS(@'Total Cost'[5], @'Cost Budget'[5], @$Client[$3])");
  expect(snapshot[report!.id]).toMatchObject({
    L5: { kind: 'text', value: 'On track' },
    L7: { kind: 'text', value: 'Near budget' },
    L8: { kind: 'text', value: 'Over budget' },
  });
  expect(snapshot[report!.id]?.J11).toMatchObject({ kind: 'number', value: expect.closeTo(39518.8) });
  expect(snapshot[report!.id]?.K11).toMatchObject({ kind: 'number', value: expect.closeTo(39518.8 / 105200, 5) });
});

it('recalculates the rollup after a source edit and regenerates all IDs on reset', () => {
  const original = buildStudioDemoWorkbook();
  const [report, , , team] = sheetsInOrder(original);
  const edited = commitCellRawContent(original, team!.id, 'D1', '15');
  const snapshot = new FormulaCalculation().updateStored(calculationProjection(edited), edited, { kind: 'structure' });

  expect(snapshot[report!.id]?.J5).toMatchObject({ kind: 'number', value: expect.closeTo(9402.4) });
  const reset = buildStudioDemoWorkbook();
  const ids = (workbook: typeof original) => [
    ...sheetsInOrder(workbook).flatMap(({ id, content }) => [id, ...content.rows, ...content.columns]),
    ...Object.values(workbook.dataModels ?? {}).flatMap(({ id, columns }) => [id, ...columns.map(({ id }) => id)]),
  ];
  const previous = new Set(ids(original));
  expect(ids(reset).filter((id) => previous.has(id))).toEqual([]);
  expect(reset.documents[reset.manifest.sheetIds[0]!]?.name).toBe(report!.name);
});

it('includes newly logged hours and expenses in profit and the expense item count', () => {
  const workbook = buildStudioDemoWorkbook();
  const [report, , expenseSummary, team, , purchases] = sheetsInOrder(workbook);
  const brandRefresh = 'Brand refresh';
  const withTime = addEntry(workbook, team!, {
    Project: brandRefresh, Person: 'Maya Chen', Activity: 'Client review', Hours: '2', 'Hourly Cost': '50', Billable: 'TRUE',
  });
  const withExpense = addEntry(withTime, purchases!, {
    Project: brandRefresh, Supplier: 'Type Foundry', Category: 'Additional licences', Quantity: '2', 'Unit Cost': '50',
  });
  const snapshot = new FormulaCalculation().updateStored(calculationProjection(withExpense), withExpense, { kind: 'structure' });

  expect(snapshot[report!.id]).toMatchObject({
    E5: { value: 86 }, F5: { value: 5288 }, G5: { value: 2100 }, J5: { value: expect.closeTo(9554.4) },
  });
  expect(snapshot[expenseSummary!.id]?.C2).toMatchObject({ value: 4 });
});

it('keeps the rollup independent of which record occupies the first source row', () => {
  const workbook = buildStudioDemoWorkbook();
  const [report, , , team] = sheetsInOrder(workbook);
  const [first, ...others] = team!.content.rows;
  const reordered = applyAxisPermutation(workbook, team!.id, 'row', [...others, first!]);
  const deleted = deleteRow(workbook, team!.id, first!);
  if (reordered.status !== 'changed' || !deleted.ok) throw new Error('Expected the fixture rows to change');
  const profit = (current: typeof workbook) => new FormulaCalculation()
    .updateStored(calculationProjection(current), current, { kind: 'structure' })[report!.id]?.J5;

  expect(profit(reordered.workbook)).toMatchObject({ value: expect.closeTo(9774.4) });
  expect(profit(deleted.value)).toMatchObject({ value: expect.closeTo(10518.4) });
});

function addEntry(workbook: ReturnType<typeof buildStudioDemoWorkbook>, sheet: ReturnType<typeof sheetsInOrder>[number], values: Readonly<Record<string, string>>) {
  const model = workbook.dataModels![sheet.modelId!]!;
  const byProperty = Object.fromEntries(model.columns.filter((column) => column.kind === 'manual').map(({ id, name }) => [id, values[name]!]));
  return appendModelEntry(workbook, sheet.id, model.id, crypto.randomUUID(), byProperty);
}

it('uses the editable warning threshold without changing over-budget classification', () => {
  const workbook = buildStudioDemoWorkbook();
  const [report] = sheetsInOrder(workbook);
  const edited = commitCellRawContent(workbook, report!.id, 'B3', '0.97');
  const snapshot = new FormulaCalculation().updateStored(calculationProjection(edited), edited, { kind: 'structure' });

  expect(snapshot[report!.id]).toMatchObject({
    L7: { kind: 'text', value: 'On track' },
    L8: { kind: 'text', value: 'Over budget' },
  });
});

it('keeps a user’s same-named function and reuses the demo definition on subsequent loads', () => {
  const userFunction = { name: 'budget_status', parameters: [], body: '="User rule"' };
  const first = buildStudioDemoWorkbook([userFunction]);
  const second = buildStudioDemoWorkbook(first.functions);
  const [report] = sheetsInOrder(second);

  expect(first.functions).toEqual([userFunction, expect.objectContaining({ name: 'BUDGET_STATUS_2' })]);
  expect(second.functions).toEqual(first.functions);
  expect(buildStudioDemoWorkbook(first.functions?.slice(1)).functions).toEqual(first.functions?.slice(1));
  const snapshot = new FormulaCalculation().updateStored(calculationProjection(second), second, { kind: 'structure' });
  expect(snapshot[report!.id]?.L7).toMatchObject({ kind: 'text', value: 'Near budget' });
});
