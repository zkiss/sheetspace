import { createRecordValueValidator } from '@calculation/recordValidation';
import { prepareCellEdit, prepareCellInput } from './cellInputPreparation';
import type { DataModel, Workbook } from '@workbook/core/model';

export type EntryField = { raw: string; invalid: boolean; message?: string };
export type ModelEntryDraft = { modelId: string; fields: Readonly<Record<string, EntryField>> };

export function createModelEntryDraft(model: DataModel): ModelEntryDraft {
  return { modelId: model.id, fields: Object.fromEntries(model.columns.filter((column) => column.kind === 'manual').map((column) => [column.id, { raw: '', invalid: false }])) };
}

export function prepareEntryValue(raw: string, type: import('@workbook/core/model').ModelColumnType, workbook: Workbook, sheetId: string): string | undefined {
  if (type !== 'date' && type !== 'datetime') return prepareCellInput(raw, workbook, sheetId);
  const prepared = prepareCellEdit(raw, workbook, sheetId);
  return prepared.ok ? prepared.raw : undefined;
}

function fieldError(model: DataModel, propertyId: string, raw: string, workbook: Workbook, sheetId: string, validate = createRecordValueValidator(workbook, sheetId)): string | undefined {
  const property = model.columns.find((column) => column.id === propertyId && column.kind === 'manual');
  if (!property) return undefined;
  const stored = prepareEntryValue(raw, property.type, workbook, sheetId);
  if (stored !== undefined && validate(stored, property.type)) return undefined;
  return `Enter a valid ${property.type} value.`;
}

export function changeEntryField(draft: ModelEntryDraft, model: DataModel, propertyId: string, raw: string, workbook: Workbook, sheetId: string): ModelEntryDraft {
  const field = draft.fields[propertyId];
  if (!field || draft.modelId !== model.id) return draft;
  const error = field.invalid ? fieldError(model, propertyId, raw, workbook, sheetId) : undefined;
  return { ...draft, fields: { ...draft.fields, [propertyId]: { raw, invalid: Boolean(error), ...(error && field.message ? { message: error } : {}) } } };
}

export function leaveEntryField(draft: ModelEntryDraft, model: DataModel, propertyId: string, workbook: Workbook, sheetId: string, validate = createRecordValueValidator(workbook, sheetId)): ModelEntryDraft {
  const field = draft.fields[propertyId];
  if (!field || draft.modelId !== model.id) return draft;
  const message = fieldError(model, propertyId, field.raw, workbook, sheetId, validate);
  return { ...draft, fields: { ...draft.fields, [propertyId]: { raw: field.raw, invalid: Boolean(message), ...(message ? { message } : {}) } } };
}

export function dismissEntryFeedback(draft: ModelEntryDraft, propertyId: string): ModelEntryDraft {
  const field = draft.fields[propertyId];
  if (!field?.message) return draft;
  return { ...draft, fields: { ...draft.fields, [propertyId]: { raw: field.raw, invalid: field.invalid } } };
}

export function validateEntryDraft(draft: ModelEntryDraft, model: DataModel, workbook: Workbook, sheetId: string): { draft: ModelEntryDraft; firstInvalid?: string } {
  let next = draft;
  let firstInvalid: string | undefined;
  const validate = createRecordValueValidator(workbook, sheetId);
  for (const column of model.columns) {
    if (column.kind !== 'manual') continue;
    next = leaveEntryField(next, model, column.id, workbook, sheetId, validate);
    if (next.fields[column.id]?.invalid && !firstInvalid) firstInvalid = column.id;
  }
  return { draft: next, ...(firstInvalid ? { firstInvalid } : {}) };
}
