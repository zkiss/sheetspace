import { formatPublicColumnReference, formatPublicReference, formatPublicRowReference } from '@workbook/formula/publicReferenceFormatting';
import { formulaDiagnostic, type FormulaDiagnostic, type FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { parseA1Address } from '@workbook/core/address';
import { namedColumns } from '@workbook/core/columnNames';
import type { StableCellIdentity, Workbook } from '@workbook/core/model';
import { formatSheetReferenceToken, type FormulaErrorCode } from '@workbook/formula/syntax';
import { sheetsInOrder } from '@workbook/read/queries';

function columnReferences(workbook: Workbook, sheet: ReturnType<typeof sheetsInOrder>[number]): string[] {
  const names = namedColumns(workbook, sheet);
  const named = new Map(names.map((column) => [column.columnId, column.name]));
  const usedNames = new Set(names.map((column) => column.name));
  return sheet.content.columns.map((columnId, columnIndex) => formatPublicColumnReference(columnIndex, named.get(columnId), (label) => usedNames.has(label)));
}

export type WorkbookError = {
  key: string;
  sheetId: string;
  cell: StableCellIdentity;
  reference: string;
  code: FormulaErrorCode;
  text: string;
  textReference?: ErrorTraceLine['target'];
  traceMessage?: string;
  hasCauses?: boolean;
  trace?: readonly ErrorTraceLine[];
};

export type ErrorTraceLine = {
  key: string;
  depth: number;
  message: string;
  target?: { sheetId: string; cell: StableCellIdentity; reference: string };
};

export function cellReference(workbook: Workbook, identity: NonNullable<FormulaDiagnostic['cell']>): ErrorTraceLine['target'] {
  const sheet = sheetsInOrder(workbook).find((item) => item.id === identity.sheetId);
  if (!sheet) return undefined;
  const rowIndex = sheet.content.rows.indexOf(identity.rowId);
  const columnIndex = sheet.content.columns.indexOf(identity.columnId);
  if (rowIndex < 0 || columnIndex < 0) return undefined;
  const names = namedColumns(workbook, sheet);
  const name = names.find((column) => column.columnId === identity.columnId)?.name;
  const column = formatPublicColumnReference(columnIndex, name, (label) => names.some((item) => item.name === label));
  const reference = formatPublicReference(formatPublicRowReference(column, rowIndex), formatSheetReferenceToken(sheet.name));
  return { sheetId: sheet.id, cell: { rowId: identity.rowId, columnId: identity.columnId }, reference };
}

export function errorTrace(workbook: Workbook, diagnostic: FormulaDiagnostic): ErrorTraceLine[] {
  const lines: ErrorTraceLine[] = [];
  const references = new Map<string, { sheetName: string; rows: Map<string, number>; columns: Map<string, string> }>();
  for (const sheet of sheetsInOrder(workbook)) {
    const labels = columnReferences(workbook, sheet);
    const columns = new Map(sheet.content.columns.map((columnId, index) => [columnId, labels[index]]));
    references.set(sheet.id, { sheetName: formatSheetReferenceToken(sheet.name), rows: new Map(sheet.content.rows.map((id, index) => [id, index])), columns });
  }
  type Item = { node: FormulaDiagnostic; depth: number; exit?: boolean } | { graph: NonNullable<FormulaDiagnostic['structural']>['graph']; id: string; depth: number; exit?: boolean };
  const stack: Item[] = [{ node: diagnostic, depth: 0 }];
  const expanded = new Set<object | string>();
  const active = new Set<object | string>();
  while (stack.length) {
    const item = stack.pop()!;
    const structural = 'graph' in item ? item : item.node.structural ? { ...item.node.structural, id: item.node.structural.root, depth: item.depth, exit: item.exit } : undefined;
    const identity = structural ? structural.graph.nodes.get(structural.id)! : 'node' in item ? item.node : '';
    if (item.exit) { active.delete(identity); continue; }
    const node = structural ? structural.graph.nodes.get(structural.id)! : (item as { node: FormulaDiagnostic }).node;
    const repeated = expanded.has(identity);
    const marker = repeated ? (active.has(identity) ? 'Cycle reference: ' : 'Already shown: ') : '';
    const cell = node.cell;
    const sheet = cell && references.get(cell.sheetId);
    const row = cell && sheet?.rows.get(cell.rowId);
    const column = cell && sheet?.columns.get(cell.columnId);
    const target = cell && sheet && row !== undefined && column ? { sheetId: cell.sheetId, cell: { rowId: cell.rowId, columnId: cell.columnId }, reference: formatPublicReference(formatPublicRowReference(column, row), sheet.sheetName) } : undefined;
    lines.push({ key: String(lines.length), depth: item.depth, message: marker + node.message, target });
    if (repeated) continue;
    expanded.add(identity);
    active.add(identity);
    stack.push({ ...item, exit: true });
    if (structural) {
      const dependencies = structural.graph.nodes.get(structural.id)!.dependencies;
      for (let i = dependencies.length - 1; i >= 0; i--) stack.push({ graph: structural.graph, id: dependencies[i], depth: item.depth + 1 });
    } else {
      const causes = (node as FormulaDiagnostic).causes;
      for (let i = causes.length - 1; i >= 0; i--) stack.push({ node: causes[i], depth: item.depth + 1 });
    }
  }
  return lines;
}

export function workbookErrors(workbook: Workbook, snapshot: FormulaEvaluationSnapshot): WorkbookError[] {
  return sheetsInOrder(workbook).flatMap((sheet) => {
    const columns = columnReferences(workbook, sheet);
    const sheetName = formatSheetReferenceToken(sheet.name);
    return Object.entries(snapshot[sheet.id] ?? {}).flatMap(([key, result]) => {
      if (result.kind !== 'error') return [];
      const parsed = parseA1Address(key, { rowCount: sheet.content.rows.length, columnCount: sheet.content.columns.length });
      if (!parsed.ok) return [];
      const { rowIndex, columnIndex } = parsed.value;
      const cell = { rowId: sheet.content.rows[rowIndex], columnId: sheet.content.columns[columnIndex] };
      const reference = formatPublicReference(formatPublicRowReference(columns[columnIndex], rowIndex), sheetName);
      const diagnostic = formulaDiagnostic(result);
      const cause = diagnostic?.causes[0]?.cell;
      const textReference = diagnostic?.message.startsWith('Propagated ') && cause ? cellReference(workbook, cause) : undefined;
      const text = textReference ? `Could not calculate ${textReference.reference}.` : diagnostic?.message ?? result.error;
      let trace: readonly ErrorTraceLine[] | undefined;
      const hasCauses = Boolean(diagnostic && (diagnostic.causes.length || diagnostic.structural?.graph.nodes.get(diagnostic.structural.root)?.dependencies.length));
      return [{ key: JSON.stringify([sheet.id, cell.rowId, cell.columnId]), sheetId: sheet.id, cell, reference, code: result.error, text, textReference, traceMessage: diagnostic?.message, hasCauses, get trace() { return diagnostic ? (trace ??= errorTrace(workbook, diagnostic)) : undefined; }, rowIndex, columnIndex }];
    }).sort((a, b) => a.rowIndex - b.rowIndex || a.columnIndex - b.columnIndex);
  });
}
