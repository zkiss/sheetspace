import { canonicalFunctions } from '@workbook/core/model';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { columnIndexToLabel } from '@workbook/core/address';
import { cellIdentityAt, cellIdentityKey } from '@workbook/core/cellIdentity';
import { WORKBOOK_SCHEMA_VERSION, type CellAppearance, type CustomFunction, type DataModel, type FrameState, type ModelColumn, type ModelColumnType, type SheetDocument, type SheetFormatOverrides, type Workbook } from '@workbook/core/model';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { formatPropertyReferenceToken } from '@workbook/formula/syntax';
import {
  EXPENSES,
  FREELANCE_TIME,
  OVERHEAD_RATE,
  PROJECTS,
  TEAM_TIME,
  type EntryValues,
} from './studioDemoData';

export const MAIN_SHEET = 'Project Profitability';
export const LABOUR_SUMMARY_SHEET = 'Labour Summary';
export const EXPENSE_SUMMARY_SHEET = 'Expense Summary';
export const TEAM_TIME_SHEET = 'Team Time';
export const FREELANCE_TIME_SHEET = 'Freelance Time';
export const PROJECT_EXPENSES_SHEET = 'Project Expenses';

/** Creation and list order: the report first, its sources after it. */
export const DEMO_SHEET_NAMES = [
  MAIN_SHEET,
  LABOUR_SUMMARY_SHEET,
  EXPENSE_SUMMARY_SHEET,
  TEAM_TIME_SHEET,
  FREELANCE_TIME_SHEET,
  PROJECT_EXPENSES_SHEET,
] as const;

const NAVY = '#1f3a5f';
const TEAL = '#2f6f6a';
const TOTAL_FILL = '#e6ecf2';
const MUTED_TEXT = '#5f6b76';

const REPORT_WIDTHS = [160, 150, 75, 95, 62, 85, 85, 85, 95, 95, 70, 106];
const TIME_WIDTHS = [125, 100, 138, 55, 84, 68, 85, 94];
const EXPENSE_WIDTHS = [125, 110, 150, 72, 85, 86];
const SUMMARY_ROW_HEIGHT = 26;

const randomId = (): string => crypto.randomUUID();

const manual = (name: string, type: ModelColumnType): ModelColumn => ({ id: randomId(), name, kind: 'manual', type });
const calculated = (name: string, formula: string): ModelColumn => ({ id: randomId(), name, kind: 'calculated', type: 'float', formula });

function buildTimeModel(): DataModel {
  return { id: randomId(), name: 'Time entry', columns: [
    manual('Project', 'string'), manual('Person', 'string'), manual('Activity', 'string'), manual('Hours', 'float'),
    manual('Hourly Cost', 'float'), manual('Billable', 'boolean'),
    calculated('Labour Cost', "=@Hours[1]*@'Hourly Cost'[1]"),
    calculated('Billable Hours', '=IF(@Billable[1], @Hours[1], 0)'),
  ] };
}

function buildExpenseModel(): DataModel {
  return { id: randomId(), name: 'Project expense', columns: [
    manual('Project', 'string'), manual('Supplier', 'string'), manual('Category', 'string'), manual('Quantity', 'int'),
    manual('Unit Cost', 'float'), calculated('Amount', "=@Quantity[1]*@'Unit Cost'[1]"),
  ] };
}

const budgetStatusFunction: CustomFunction = {
  name: 'BUDGET_STATUS',
  parameters: ['cost', 'budget', 'warnAt'].map((name) => ({ name, type: 'float' })),
  body: '=IF(@cost > @budget, "Over budget", IF(@cost >= @budget * @warnAt, "Near budget", "On track"))',
};

function demoBudgetFunction(existing: readonly CustomFunction[]): CustomFunction {
  const matching = canonicalFunctions(existing).find((fn) => /^BUDGET_STATUS(?:_\d+)?$/i.test(fn.name)
    && fn.body === budgetStatusFunction.body && fn.parameters.length === budgetStatusFunction.parameters.length
    && fn.parameters.every(({ name, type }, index) => {
      const parameter = budgetStatusFunction.parameters[index];
      return name === parameter?.name && type === parameter.type;
    }));
  if (matching) return matching;
  const names = new Set(existing.map((fn) => fn.name.toUpperCase()));
  let name = budgetStatusFunction.name;
  for (let suffix = 2; names.has(name); suffix++) name = `BUDGET_STATUS_${suffix}`;
  return { ...budgetStatusFunction, name };
}

export function buildStudioDemoWorkbook(existingFunctions: readonly CustomFunction[] = []): Workbook {
  const budgetStatus = demoBudgetFunction(existingFunctions);
  const timeModel = buildTimeModel();
  const expenseModel = buildExpenseModel();
  const sheets: SheetDocument[] = DEMO_SHEET_NAMES.map((name, index) => ({
    id: randomId(), revision: 0, name,
    frame: { ...frames[name], zIndex: DEMO_SHEET_NAMES.length - index },
    content: { kind: 'tabular', rows: [], columns: [], cells: {} },
    presentation: { rowHeights: {}, columnWidths: {} },
  }));
  let workbook: Workbook = {
    manifest: { version: WORKBOOK_SCHEMA_VERSION, revision: 0, sheetIds: sheets.map(({ id }) => id) },
    dataModels: { [timeModel.id]: timeModel, [expenseModel.id]: expenseModel },
    documents: Object.fromEntries(sheets.map((sheet) => [sheet.id, sheet])),
    functions: canonicalFunctions(existingFunctions.includes(budgetStatus) ? existingFunctions : [...existingFunctions, budgetStatus]),
  };
  workbook = buildBoundSheet(workbook, TEAM_TIME_SHEET, timeModel, TEAM_TIME);
  workbook = buildBoundSheet(workbook, FREELANCE_TIME_SHEET, timeModel, FREELANCE_TIME);
  workbook = buildBoundSheet(workbook, PROJECT_EXPENSES_SHEET, expenseModel, EXPENSES);
  workbook = buildLabourSummary(workbook);
  workbook = buildExpenseSummary(workbook);
  workbook = buildMainSheet(workbook, budgetStatus.name);
  return decorateMainSheet(prepareFormulas(workbook, [LABOUR_SUMMARY_SHEET, EXPENSE_SUMMARY_SHEET, MAIN_SHEET]));
}

function buildBoundSheet(workbook: Workbook, name: string, model: DataModel, entries: readonly EntryValues[]): Workbook {
  const sheet = requireSheet(workbook, name);
  const columns = model.columns.map(randomId);
  const rows = entries.map(randomId);
  const cells: Record<string, string> = {};
  entries.forEach((entry, rowIndex) => {
    model.columns.forEach((column, columnIndex) => {
      if (column.kind !== 'manual') return;
      const value = entry[column.name];
      if (value === undefined) throw new Error(`${name} row ${rowIndex + 1} has no value for ${column.name}.`);
      const raw = cellText(value);
      cells[cellIdentityKey({ rowId: rows[rowIndex]!, columnId: columns[columnIndex]! })] = raw;
    });
  });
  const structured = replaceSheet(workbook, {
    ...sheet,
    content: { kind: 'tabular', rows, columns, cells },
  });
  const bound = bindSheetToModel(structured, sheet.id, model.id, randomId);
  if (!bound.ok) throw new Error(`Could not bind ${name} to ${model.name}: ${bound.reason}`);
  const boundSheet = bound.value.documents[sheet.id]!;
  const widths = name === PROJECT_EXPENSES_SHEET ? EXPENSE_WIDTHS : TIME_WIDTHS;
  return replaceSheet(bound.value, { ...boundSheet, presentation: {
    ...boundSheet.presentation, columnWidths: columnWidths(boundSheet, widths),
  } });
}

function buildLabourSummary(workbook: Workbook): Workbook {
  const headers = ['Project', 'Hours', 'Billable Hours', 'Labour Cost'];
  const cells: Record<string, string> = {};
  headers.forEach((header, index) => { cells[`${columnIndexToLabel(index)}1`] = header; });
  PROJECTS.forEach((project, index) => {
    const row = index + 2;
    cells[`A${row}`] = project.name;
    cells[`B${row}`] = `=${sumTimeSheets('Hours', row)}`;
    cells[`C${row}`] = `=${sumTimeSheets('Billable Hours', row)}`;
    cells[`D${row}`] = `=${sumTimeSheets('Labour Cost', row)}`;
  });
  return buildSummary(workbook, LABOUR_SUMMARY_SHEET, headers, [160, 74, 110, 125], cells);
}

function buildExpenseSummary(workbook: Workbook): Workbook {
  const headers = ['Project', 'Expenses', 'Items'];
  const cells: Record<string, string> = {};
  headers.forEach((header, index) => { cells[`${columnIndexToLabel(index)}1`] = header; });
  PROJECTS.forEach((project, index) => {
    const row = index + 2;
    cells[`A${row}`] = project.name;
    cells[`B${row}`] = `=${sumIf(PROJECT_EXPENSES_SHEET, 'Project', `@Project[${row}]`, 'Amount')}`;
    cells[`C${row}`] = `=${countIf(PROJECT_EXPENSES_SHEET, 'Project', `@Project[${row}]`)}`;
  });
  return buildSummary(workbook, EXPENSE_SUMMARY_SHEET, headers, [160, 100, 65], cells);
}

function buildMainSheet(workbook: Workbook, budgetStatusName: string): Workbook {
  const headers = ['Project', 'Client', 'Fee', 'Cost Budget', 'Hours', 'Labour', 'Expenses', 'Overhead', 'Total Cost', 'Profit', 'Margin', 'Budget Status'];
  const cells: Record<string, string> = {
    A1: 'Studio profitability',
    B1: 'Amounts in GBP',
    A2: 'Overhead rate',
    B2: String(OVERHEAD_RATE),
    A3: 'Budget warning',
    B3: '0.9',
    A11: 'Total',
    A13: 'Try: change B2',
    B13: 'Watch Profit update',
    C13: 'Try B3:',
    D13: 'Budget status',
    A14: 'Try: F2 on F5',
    B14: 'Follow the references',
  };
  headers.forEach((header, index) => { cells[`${columnIndexToLabel(index)}4`] = header; });
  PROJECTS.forEach((project, index) => {
    const row = index + 5;
    const summaryRow = index + 2;
    cells[`A${row}`] = project.name;
    cells[`B${row}`] = project.client;
    cells[`C${row}`] = String(project.fee);
    cells[`D${row}`] = String(project.costBudget);
    cells[`E${row}`] = `=@'${LABOUR_SUMMARY_SHEET}'!Hours[${summaryRow}]`;
    cells[`F${row}`] = `=@'${LABOUR_SUMMARY_SHEET}'!${formatPropertyReferenceToken('Labour Cost')}[${summaryRow}]`;
    cells[`G${row}`] = `=@'${EXPENSE_SUMMARY_SHEET}'!Expenses[${summaryRow}]`;
    cells[`H${row}`] = `=@Labour[${row}]*@$Client[$2]`;
    cells[`I${row}`] = `=@Labour[${row}]+@Expenses[${row}]+@Overhead[${row}]`;
    cells[`J${row}`] = `=@Fee[${row}]-@'Total Cost'[${row}]`;
    cells[`K${row}`] = `=IF(@Fee[${row}]=0, 0, @Profit[${row}]/@Fee[${row}])`;
    cells[`L${row}`] = `=${budgetStatusName}(@'Total Cost'[${row}], @'Cost Budget'[${row}], @$Client[$3])`;
  });
  for (const column of ['C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']) {
    const name = formatPropertyReferenceToken(headers[column.charCodeAt(0) - 65]!);
    cells[`${column}11`] = `=SUM(@${name}[5]:${name}[10])`;
  }
  cells.K11 = '=IF(@Fee[11]=0, 0, @Profit[11]/@Fee[11])';
  return buildOrdinarySheet(workbook, MAIN_SHEET, headers, 14, cells);
}

function decorateMainSheet(workbook: Workbook): Workbook {
  const sheet = requireSheet(workbook, MAIN_SHEET);
  const { rows, columns } = sheet.content;
  const key = (rowIndex: number, columnIndex: number) => cellIdentityKey({ rowId: rows[rowIndex]!, columnId: columns[columnIndex]! });
  const assumptionFormat: CellAppearance = { numberFormat: { kind: 'percent', precision: 0 }, fontWeight: 'bold', fillColor: '#def1ec' };
  const cells: Record<string, CellAppearance> = {
    [key(0, 0)]: { textColor: '#ffffff', fontWeight: 'bold' },
    [key(1, 0)]: { fontWeight: 'bold' },
    [key(1, 1)]: assumptionFormat,
    [key(2, 0)]: { fontWeight: 'bold' },
    [key(2, 1)]: assumptionFormat,
  };
  const formats: SheetFormatOverrides = {
    rows: {
      [rows[0]!]: { fillColor: NAVY, textColor: '#ffffff', fontWeight: 'bold' },
      [rows[3]!]: { fillColor: TEAL, textColor: '#ffffff', fontWeight: 'bold', horizontalAlignment: 'center' },
      [rows[10]!]: { fillColor: TOTAL_FILL, fontWeight: 'bold' },
      [rows[12]!]: { textColor: MUTED_TEXT },
      [rows[13]!]: { textColor: MUTED_TEXT },
    },
    columns: Object.fromEntries([
      [columns[2]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[3]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[4]!, { numberFormat: { kind: 'number', precision: 1 } }],
      [columns[5]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[6]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[7]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[8]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[9]!, { numberFormat: { kind: 'number', precision: 0 } }],
      [columns[10]!, { numberFormat: { kind: 'percent', precision: 1 } }],
    ]),
    cells,
  };
  const rowHeights: Record<string, number> = {
    [rows[0]!]: 38,
    [rows[1]!]: 24,
    [rows[2]!]: 16,
    [rows[3]!]: 30,
    [rows[10]!]: 28,
    [rows[11]!]: 16,
    [rows[12]!]: 22,
    [rows[13]!]: 22,
  };
  for (let index = 4; index < 10; index += 1) rowHeights[rows[index]!] = SUMMARY_ROW_HEIGHT;
  return replaceSheet(workbook, { ...sheet, presentation: { rowHeights, columnWidths: columnWidths(sheet, REPORT_WIDTHS), formatOverrides: formats } });
}

function columnWidths(sheet: SheetDocument, widths: readonly number[]): SheetDocument['presentation']['columnWidths'] {
  return Object.fromEntries(sheet.content.columns.map((id, index) => [id, widths[index]!]));
}

function buildSummary(workbook: Workbook, name: string, headers: readonly string[], widths: readonly number[], cells: Readonly<Record<string, string>>): Workbook {
  const populated = buildOrdinarySheet(workbook, name, headers, PROJECTS.length + 1, cells);
  const sheet = requireSheet(populated, name);
  const header = sheet.content.rows[0]!;
  return replaceSheet(populated, { ...sheet, presentation: {
    rowHeights: { [header]: 30 },
    columnWidths: columnWidths(sheet, widths),
    formatOverrides: {
      rows: { [header]: { fillColor: TEAL, textColor: '#ffffff', fontWeight: 'bold' } },
      columns: Object.fromEntries(sheet.content.columns.slice(1).map((id) => [id, { numberFormat: { kind: 'number', precision: 0 } }])),
      cells: {},
    },
  } });
}

function buildOrdinarySheet(
  workbook: Workbook,
  name: string,
  columnNames: readonly string[],
  rowCount: number,
  cellsByAddress: Readonly<Record<string, string>>,
): Workbook {
  const sheet = requireSheet(workbook, name);
  const columns = columnNames.map(randomId);
  const rows = Array.from({ length: rowCount }, randomId);
  const content: SheetDocument['content'] = { kind: 'tabular', rows, columns, cells: {} };
  for (const [address, raw] of Object.entries(cellsByAddress)) {
    const identity = cellIdentityAt(content, address);
    if (!identity) throw new Error(`${name}!${address} is outside the demo sheet.`);
    content.cells[cellIdentityKey(identity)] = raw;
  }
  return replaceSheet(workbook, {
    ...sheet,
    content,
    columnNames: Object.fromEntries(columns.map((id, index) => [id, columnNames[index]!])),
  });
}

/** Prepared once every sheet, row, column and name exists, exactly as a committed edit would be. */
function prepareFormulas(workbook: Workbook, sheetNames: readonly string[]): Workbook {
  const documents = { ...workbook.documents };
  for (const name of sheetNames) {
    const sheet = requireSheet(workbook, name);
    const cells = { ...sheet.content.cells };
    for (const [key, raw] of Object.entries(cells)) {
      if (raw.startsWith('=')) cells[key] = prepareUserFormula(raw, workbook, sheet.id);
    }
    documents[sheet.id] = { ...sheet, content: { ...sheet.content, cells } };
  }
  return { ...workbook, documents };
}

const frames: Record<typeof DEMO_SHEET_NAMES[number], Omit<FrameState, 'zIndex'>> = {
  [MAIN_SHEET]: { position: { x: 0, y: 0 }, size: { width: 1220, height: 425 }, visualScale: 1 },
  [LABOUR_SUMMARY_SHEET]: { position: { x: 0, y: 450 }, size: { width: 530, height: 235 }, visualScale: 0.9 },
  [EXPENSE_SUMMARY_SHEET]: { position: { x: 505, y: 450 }, size: { width: 415, height: 235 }, visualScale: 0.9 },
  [TEAM_TIME_SHEET]: { position: { x: 0, y: 690 }, size: { width: 805, height: 365 }, visualScale: 0.56 },
  [FREELANCE_TIME_SHEET]: { position: { x: 475, y: 690 }, size: { width: 805, height: 365 }, visualScale: 0.56 },
  [PROJECT_EXPENSES_SHEET]: { position: { x: 950, y: 690 }, size: { width: 690, height: 365 }, visualScale: 0.64 },
};

function sumTimeSheets(columnName: string, criterionRow: number): string {
  return [
    sumIf(TEAM_TIME_SHEET, 'Project', `@Project[${criterionRow}]`, columnName),
    sumIf(FREELANCE_TIME_SHEET, 'Project', `@Project[${criterionRow}]`, columnName),
  ].join(' + ');
}

function sourceColumn(sheetName: string, columnName: string): string {
  const column = formatPropertyReferenceToken(columnName);
  return `@'${sheetName}'!$${column}[#$1]:$${column}`;
}

function sumIf(sheetName: string, rangeColumn: string, criterion: string, sumColumn: string): string {
  return `SUMIF(${sourceColumn(sheetName, rangeColumn)}, ${criterion}, ${sourceColumn(sheetName, sumColumn)})`;
}

function countIf(sheetName: string, rangeColumn: string, criterion: string): string {
  return `COUNTIF(${sourceColumn(sheetName, rangeColumn)}, ${criterion})`;
}

function cellText(value: string | number | boolean): string {
  return typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value);
}

function findSheet(workbook: Workbook, name: string): SheetDocument | undefined {
  return Object.values(workbook.documents).find((sheet) => sheet.name === name);
}

function requireSheet(workbook: Workbook, name: string): SheetDocument {
  const sheet = findSheet(workbook, name);
  if (!sheet) throw new Error(`The demo needs a sheet named ${JSON.stringify(name)}.`);
  return sheet;
}

function replaceSheet(workbook: Workbook, sheet: SheetDocument): Workbook {
  return { ...workbook, documents: { ...workbook.documents, [sheet.id]: sheet } };
}
