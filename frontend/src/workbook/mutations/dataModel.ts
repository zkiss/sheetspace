import type { DataModel, SheetDocument, Workbook } from '../core/model';

export type ModelMutationResult = { ok: true; value: Workbook } | { ok: false; reason: 'unknown-model' | 'unknown-sheet' | 'duplicate-model' | 'invalid-model' | 'data-outside-model' };

/** Validates declarations only: model metadata never changes sheet content. */
export function validateDataModel(model: DataModel): ModelMutationResult | undefined {
  if (!nonBlank(model.id) || !nonBlank(model.name)) return { ok: false, reason: 'invalid-model' };
  const ids = model.columns.map((column) => column.id);
  const names = model.columns.map((column) => column.name.trim());
  if (ids.some((id) => !nonBlank(id)) || names.some((name) => !name) || new Set(ids).size !== ids.length || new Set(names).size !== names.length) return { ok: false, reason: 'invalid-model' };
  if (model.columns.some((column) => !['manual', 'calculated'].includes(column.kind) || !['string', 'int', 'float', 'boolean', 'date', 'datetime'].includes(column.type) || (column.kind === 'calculated' ? !nonBlank(column.formula) : 'formula' in column))) return { ok: false, reason: 'invalid-model' };
  return undefined;
}

export function addDataModel(workbook: Workbook, model: DataModel): ModelMutationResult {
  if (workbook.dataModels?.[model.id]) return { ok: false, reason: 'duplicate-model' };
  return validateDataModel(model) ?? { ok: true, value: { ...workbook, dataModels: { ...workbook.dataModels, [model.id]: model } } };
}

export function hasModelNameCollision(sheet: SheetDocument, model: DataModel, bindings: Readonly<Record<string, string | undefined>>): boolean {
  return model.columns.some((property) => {
    const bound = bindings[property.id];
    return bound !== undefined && sheet.content.columns.includes(bound) && Object.entries(sheet.columnNames ?? {}).some(
      ([columnId, name]) => sheet.content.columns.includes(columnId) && (columnId === bound || name === property.name),
    );
  });
}

function nonBlank(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }
