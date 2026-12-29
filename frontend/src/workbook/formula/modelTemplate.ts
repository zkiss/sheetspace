import { cellIdentityKey } from '../core/cellIdentity';
import type { SheetDocument, Workbook } from '../core/model';
import type { BoundModelFormula, ModelFormulaBindings } from '../core/modelFormula';
import { prepareModelFormulaContent } from './formulaPreparation';
import { instantiateStoredModelFormula } from './modelFormulaInstance';

export function bindModelFormula(raw: string, workbook: Workbook, sheetId: string): BoundModelFormula {
  return { content: prepareModelFormulaContent(raw, workbook, sheetId) };
}

export function bindModelFormulas(workbook: Workbook, sheetId: string): ModelFormulaBindings {
  const sheet = workbook.documents[sheetId];
  const model = sheet?.modelId ? workbook.dataModels?.[sheet.modelId] : undefined;
  return Object.fromEntries((model?.columns ?? []).flatMap((property) => property.kind === 'calculated'
    ? [[property.id, bindModelFormula(property.formula, workbook, sheetId)]] : []));
}

export function instantiateModelFormula(template: BoundModelFormula, workbook: Workbook, rowIndex: number, declaration: string, sheetId: string) {
  return instantiateStoredModelFormula(template.content, workbook, rowIndex, declaration, sheetId);
}

/** Call only after every affected sheet has its final reconciled structure. */
export function instantiateModelFormulas(workbook: Workbook, sheetId: string, bindings = workbook.documents[sheetId].modelFormulaBindings ?? bindModelFormulas(workbook, sheetId), previous = workbook.documents[sheetId]): SheetDocument {
  const sheet = workbook.documents[sheetId];
  const cells = { ...sheet.content.cells };
  const previousRows = new Set(previous.content.rows);
  for (const [propertyId, template] of Object.entries(bindings)) {
    const property = sheet.modelId ? workbook.dataModels?.[sheet.modelId]?.columns.find((property) => property.id === propertyId) : undefined;
    if (property?.kind !== 'calculated') continue;
    const columnId = sheet.modelColumnBindings?.[propertyId];
    if (!columnId || !sheet.content.columns.includes(columnId)) continue;
    const continuing = previous.modelId === sheet.modelId && previous.modelColumnBindings?.[propertyId] === columnId
      && previous.modelFormulaBindings?.[propertyId]?.content === template.content;
    sheet.content.rows.forEach((rowId, rowIndex) => {
      const key = cellIdentityKey({ rowId, columnId });
      const retained = continuing && previousRows.has(rowId) ? previous.content.cells[key] : undefined;
      cells[key] = retained ?? instantiateModelFormula(template, workbook, rowIndex, property.formula, sheetId);
    });
  }
  return { ...sheet, content: { ...sheet.content, cells } };
}

/** Target deletion affects evaluation, never identities in surviving contents. */
export function refreshDerivedInstances(workbook: Workbook): Workbook {
  const documents = { ...workbook.documents };
  for (const sheet of Object.values(workbook.documents)) {
    const bindings = sheet.modelFormulaBindings;
    if (!bindings || Object.keys(bindings).length === 0) continue;
    documents[sheet.id] = instantiateModelFormulas(workbook, sheet.id, bindings);
  }
  return { ...workbook, documents };
}
