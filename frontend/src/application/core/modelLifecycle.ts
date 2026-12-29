import { retainSortingColumns } from '@workbook/core/sorting';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { classifyCellValue, materializeFormulaValue, type FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { cellKey } from '@workbook/core/address';
import { cellIdentityFromKey, cellIdentityKey } from '@workbook/core/cellIdentity';
import type { DataModel, SheetDocument, Workbook } from '@workbook/core/model';
import type { ModelFormulaBindings } from '@workbook/core/modelFormula';
import { bindModelFormula, bindModelFormulas, instantiateModelFormulas, refreshDerivedInstances } from '@workbook/formula/modelTemplate';
import { hasModelNameCollision, validateDataModel, type ModelMutationResult } from '@workbook/mutations/dataModel';
import { projectRenamedModelFormulas } from '@workbook/formula/renamedModelFormulas';
import { calculationProjection } from '@workbook/read/calculationProjection';

/** Must allocate globally fresh identities, including identities removed by earlier edits. */
export type CreateModelColumnId = () => string;

export function bindSheetToModel(workbook: Workbook, sheetId: string, modelId: string, createColumnId: CreateModelColumnId): ModelMutationResult {
  const sheet = workbook.documents[sheetId];
  if (!sheet) return { ok: false, reason: 'unknown-sheet' };
  const model = workbook.dataModels?.[modelId];
  if (!model) return { ok: false, reason: 'unknown-model' };
  const invalid = validateDataModel(model);
  if (invalid && !invalid.ok) return invalid;
  if (sheet.modelId === modelId) return { ok: true, value: workbook };
  const excludedColumns = new Set(sheet.content.columns.slice(model.columns.length));
  if (Object.entries(sheet.content.cells).some(([key, value]) => value !== '' && excludedColumns.has(cellIdentityFromKey(key)!.columnId))) {
    return { ok: false, reason: 'data-outside-model' };
  }
  if (hasModelNameCollision(sheet, model, Object.fromEntries(model.columns.map((property, index) => [property.id, sheet.content.columns[index]])))) return { ok: false, reason: 'invalid-model' };
  const materialized = sheet.modelId ? freezeCalculatedColumns(workbook, sheet, calculate(workbook)) : sheet;
  const columns = model.columns.map((_, index) => materialized.content.columns[index] ?? createColumnId());
  const structured = withSheet(workbook, reshapeSheet(materialized, model, columns, !sheet.modelId));
  return { ok: true, value: finishLifecycle(workbook, structured, { [sheetId]: bindModelFormulas(structured, sheetId) }) };
}

export function unbindSheetFromModel(workbook: Workbook, sheetId: string): ModelMutationResult {
  const sheet = workbook.documents[sheetId];
  if (!sheet) return { ok: false, reason: 'unknown-sheet' };
  if (!sheet.modelId) return { ok: true, value: workbook };
  const unbound = { ...freezeCalculatedColumns(workbook, sheet, calculate(workbook)) };
  delete unbound.modelId;
  delete unbound.modelColumnBindings;
  delete unbound.modelFormulaBindings;
  return { ok: true, value: finishLifecycle(workbook, withSheet(workbook, unbound), { [sheetId]: undefined }) };
}

export function replaceModelDeclaration(workbook: Workbook, model: DataModel, createColumnId: CreateModelColumnId): ModelMutationResult {
  const previous = workbook.dataModels?.[model.id];
  if (!previous) return { ok: false, reason: 'unknown-model' };
  const invalid = validateDataModel(model);
  if (invalid && !invalid.ok) return invalid;
  const affectedSheets = Object.values(workbook.documents).filter((sheet) => sheet.modelId === model.id);
  if (affectedSheets.some((sheet) => hasModelNameCollision(sheet, model, sheet.modelColumnBindings ?? {}))) return { ok: false, reason: 'invalid-model' };
  if (JSON.stringify(previous) === JSON.stringify(model)) return { ok: true, value: workbook };
  if (namesOnly(previous, model)) {
    return { ok: true, value: projectRenamedModelFormulas(workbook, { ...workbook, dataModels: { ...workbook.dataModels, [model.id]: model } }, (id) => storedBindings(workbook, id)) };
  }
  if (affectedSheets.some((sheet) => model.columns.some((property) => {
    const bound = sheet.modelColumnBindings?.[property.id];
    return (!bound || !sheet.content.columns.includes(bound)) && Object.entries(sheet.columnNames ?? {}).some(
      ([columnId, name]) => sheet.content.columns.includes(columnId) && name === property.name,
    );
  }))) return { ok: false, reason: 'invalid-model' };
  const snapshot = calculate(workbook);
  const oldBindings = new Map(affectedSheets.map((sheet) => [sheet.id, storedBindings(workbook, sheet.id)]));
  let next: Workbook = { ...workbook, dataModels: { ...workbook.dataModels, [model.id]: model } };
  for (const sheet of affectedSheets) {
    const frozen = freezeCalculatedColumns(workbook, sheet, snapshot, new Set(model.columns.filter((property) => property.kind === 'manual').map((property) => property.id)));
    const columns = model.columns.map((property) => {
      const retained = sheet.modelColumnBindings?.[property.id];
      return retained && sheet.content.columns.includes(retained) ? retained : createColumnId();
    });
    next = withSheet(next, reshapeSheet(frozen, model, columns));
  }
  const changes: Record<string, ModelFormulaBindings> = {};
  for (const sheet of affectedSheets) {
    changes[sheet.id] = Object.fromEntries(model.columns.flatMap((property) => {
      if (property.kind !== 'calculated') return [];
      const old = oldBindings.get(sheet.id)![property.id];
      const oldProperty = previous.columns.find((candidate) => candidate.id === property.id);
      return [[property.id, old && oldProperty?.kind === 'calculated' && oldProperty.formula === property.formula ? old : bindModelFormula(property.formula, next, sheet.id)]];
    }));
  }
  return { ok: true, value: finishLifecycle(workbook, next, changes) };
}

function namesOnly(previous: DataModel, next: DataModel): boolean {
  return previous.columns.length === next.columns.length && previous.columns.every((column, index) => {
    const candidate = next.columns[index]!;
    return column.id === candidate.id && column.kind === candidate.kind && column.type === candidate.type && column.formula === candidate.formula;
  });
}

function storedBindings(workbook: Workbook, sheetId: string): ModelFormulaBindings {
  return workbook.documents[sheetId]!.modelFormulaBindings ?? bindModelFormulas(workbook, sheetId);
}

function finishLifecycle(source: Workbook, structured: Workbook, changes: Readonly<Record<string, ModelFormulaBindings | undefined>>): Workbook {
  let next = structured;
  for (const [sheetId, bindings] of Object.entries(changes)) {
    if (bindings) next = refreshModelSheet(next, sheetId, bindings, source.documents[sheetId]);
  }
  return refreshDerivedInstances(next);
}

function refreshModelSheet(workbook: Workbook, sheetId: string, bindings: ModelFormulaBindings, previous = workbook.documents[sheetId]): Workbook {
  return withSheet(workbook, { ...instantiateModelFormulas(workbook, sheetId, bindings, previous), modelFormulaBindings: bindings });
}

function calculate(workbook: Workbook): FormulaEvaluationSnapshot {
  return new FormulaCalculation().updateStored(calculationProjection(workbook), workbook, { kind: 'structure' });
}

export function freezeCalculatedColumns(workbook: Workbook, sheet: SheetDocument, snapshot: FormulaEvaluationSnapshot, propertyIds?: ReadonlySet<string>): SheetDocument {
  const model = workbook.dataModels?.[sheet.modelId!];
  const cells = { ...sheet.content.cells };
  for (const property of model?.columns ?? []) {
    if (property.kind !== 'calculated' || (propertyIds && !propertyIds.has(property.id))) continue;
    const columnId = sheet.modelColumnBindings?.[property.id];
    const columnIndex = columnId === undefined ? -1 : sheet.content.columns.indexOf(columnId);
    if (columnIndex < 0) continue;
    sheet.content.rows.forEach((rowId, rowIndex) => {
      const key = cellIdentityKey({ rowId, columnId: columnId! });
      const value = snapshot[sheet.id]![cellKey({ rowIndex, columnIndex })];
      const raw = materializeFormulaValue(value ?? classifyCellValue(sheet.content.cells[key] ?? ''));
      if (raw === '') delete cells[key];
      else cells[key] = raw;
    });
  }
  return { ...sheet, content: { ...sheet.content, cells } };
}

export function reshapeSheet(sheet: SheetDocument, model: DataModel, columns: string[], pruneUnusedRows = false): SheetDocument {
  const retained = new Set(columns);
  const populatedRows = new Set(Object.entries(sheet.content.cells).flatMap(([key, value]) => {
    const cell = cellIdentityFromKey(key)!;
    return retained.has(cell.columnId) && value !== '' ? [cell.rowId] : [];
  }));
  const rows = pruneUnusedRows ? sheet.content.rows.filter((id) => populatedRows.has(id)) : sheet.content.rows;
  const retainedRows = new Set(rows);
  const keepCell = (key: string) => {
    const cell = cellIdentityFromKey(key)!;
    return retained.has(cell.columnId) && retainedRows.has(cell.rowId);
  };
  const filter = <T,>(values: Record<string, T>, keep: (key: string) => boolean) => Object.fromEntries(Object.entries(values).filter(([key]) => keep(key)));
  const formats = sheet.presentation.formatOverrides;
  return {
    ...sheet,
    modelId: model.id,
    sorting: retainSortingColumns(sheet, columns),
    modelColumnBindings: Object.fromEntries(model.columns.map((property, index) => [property.id, columns[index]!])),
    modelFormulaBindings: undefined,
    columnNames: sheet.columnNames && filter(sheet.columnNames, (id) => retained.has(id)),
    content: { ...sheet.content, rows, columns, cells: filter(sheet.content.cells, keepCell) },
    presentation: {
      ...sheet.presentation,
      rowHeights: filter(sheet.presentation.rowHeights, (id) => retainedRows.has(id)),
      columnWidths: filter(sheet.presentation.columnWidths, (id) => retained.has(id)),
      ...(formats ? { formatOverrides: { ...formats, rows: filter(formats.rows, (id) => retainedRows.has(id)), columns: filter(formats.columns, (id) => retained.has(id)), cells: filter(formats.cells, keepCell) } } : {}),
    },
  };
}

export function withSheet(workbook: Workbook, sheet: SheetDocument): Workbook {
  return { ...workbook, documents: { ...workbook.documents, [sheet.id]: sheet } };
}
