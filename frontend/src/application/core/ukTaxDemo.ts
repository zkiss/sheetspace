import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { WORKBOOK_SCHEMA_VERSION, type CellAppearance, type CustomFunction, type SheetDocument, type Workbook } from '@workbook/core/model';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { UK_TAX_DEMO_DATA } from './ukTaxDemoData';

type TaxTable = typeof UK_TAX_DEMO_DATA[number];

const tableLayout = {
  'UK Self Assessment 2026/27': { x: 0, y: 0, widths: [255, 170, 465], scale: 1 },
  'Tax inputs': { x: 0, y: 350, widths: [290, 115, 430], scale: 1 },
  'Tax parameters 2026-27': { x: 0, y: 780, widths: [280, 110, 1080], scale: 0.6 },
  'Income and allowances': { x: 970, y: 0, widths: [265, 115, 380], scale: 1 },
  'Pension annual allowance': { x: 970, y: 270, widths: [265, 115, 380], scale: 1 },
  'Taxable income': { x: 970, y: 510, widths: [265, 115, 380], scale: 1 },
  'Tax by band': { x: 970, y: 780, widths: [265, 125, 125, 125, 125], scale: 1 },
} satisfies Record<TaxTable['name'], { x: number; y: number; widths: number[]; scale: number }>;

const money: CellAppearance = { numberFormat: { kind: 'number', precision: 2 } };
const total: CellAppearance = { fillColor: '#e6ecf2', fontWeight: 'bold' };
const input: CellAppearance = { ...money, fillColor: '#def1ec' };
const parameterRateRows = new Set([5, 6, 7, 12, 13, 14, 20, 21]);

function buildTable(table: TaxTable, index: number): SheetDocument {
  const { name, rows: values } = table;
  const { x, y, widths, scale } = tableLayout[name];
  const parameters = name === 'Tax parameters 2026-27';
  const bands = name === 'Tax by band';
  const header = bands ? ['Income source', 'Basic', 'Higher', 'Additional', 'Tax due']
    : parameters ? ['Parameter', 'Value', 'Official HMRC source (URL)'] : ['Description', 'Amount', 'Notes'];
  const rows = values.map(() => crypto.randomUUID());
  const columns = header.map(() => crypto.randomUUID());
  const cells: Record<string, string> = {};
  const formatCells: Record<string, CellAppearance> = {};
  values.forEach((value, row) => {
    value.forEach((raw, column) => {
      if (raw !== '') cells[cellIdentityKey({ rowId: rows[row]!, columnId: columns[column]! })] = raw;
    });
    const key = cellIdentityKey({ rowId: rows[row]!, columnId: columns[1]! });
    if (name === 'Tax inputs') formatCells[key] = input;
    if (parameters) formatCells[key] = parameterRateRows.has(row + 1)
      ? { numberFormat: { kind: 'percent', precision: 2 }, fillColor: '#def1ec' } : input;
  });
  const formatRows: Record<string, CellAppearance> = {};
  if (name === 'UK Self Assessment 2026/27') {
    formatRows[rows[0]!] = total;
    formatRows[rows[3]!] = { ...total, fillColor: '#1f3a5f', textColor: '#ffffff' };
    formatRows[rows[4]!] = { fontWeight: 'bold' };
  } else if (bands) {
    formatRows[rows[4]!] = total;
    formatRows[rows[5]!] = total;
  }
  return {
    id: crypto.randomUUID(), revision: 0, name,
    frame: { position: { x, y }, size: { width: widths.reduce((sum, width) => sum + width, 54), height: rows.length * 26 + 70 }, visualScale: scale, zIndex: UK_TAX_DEMO_DATA.length - index },
    content: { kind: 'tabular', rows, columns, cells },
    columnNames: Object.fromEntries(columns.map((id, i) => [id, header[i]!])),
    presentation: {
      rowHeights: Object.fromEntries(rows.map((id) => [id, 26])),
      columnWidths: Object.fromEntries(columns.map((id, i) => [id, widths[i]!])),
      formatOverrides: {
        rows: formatRows,
        columns: Object.fromEntries((bands ? columns.slice(1) : columns.slice(1, 2)).map((id) => [id, money])),
        cells: formatCells,
      },
    },
  };
}

export function buildUkTaxDemoWorkbook(existingFunctions: readonly CustomFunction[] = []): Workbook {
  const sheets = UK_TAX_DEMO_DATA.map(buildTable);
  const workbook: Workbook = {
    manifest: { version: WORKBOOK_SCHEMA_VERSION, revision: 0, sheetIds: sheets.map(({ id }) => id) },
    documents: Object.fromEntries(sheets.map((sheet) => [sheet.id, sheet])),
    dataModels: {},
    functions: existingFunctions,
  };
  return {
    ...workbook,
    documents: Object.fromEntries(sheets.map((sheet) => [sheet.id, {
      ...sheet,
      content: { ...sheet.content, cells: Object.fromEntries(Object.entries(sheet.content.cells).map(([key, raw]) =>
        [key, raw.startsWith('=') ? prepareUserFormula(raw, workbook, sheet.id) : raw])) },
    }])),
  };
}
