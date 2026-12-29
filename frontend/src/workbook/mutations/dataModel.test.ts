import { describe, expect, it } from 'vitest';
import type { DataModel, Workbook } from '../core/model';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { addDataModel, validateDataModel, type ModelMutationResult } from './dataModel';

const model: DataModel = {
  id: 'budget', name: 'Budget', columns: [
    { id: 'revenue', name: 'Revenue', kind: 'manual', type: 'float' },
    { id: 'cost', name: 'Cost', kind: 'manual', type: 'float' },
    { id: 'extra', name: 'Extra', kind: 'manual', type: 'string' },
  ],
};
const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', columnCount: 2, rowCount: 2, cells: { A1: '12' } });
const otherSheet = sheetDocument({ id: 'other', name: 'Other', columnCount: 1, rowCount: 0 });
const workbook: Workbook = { ...workbookWithSheets([sheet, otherSheet]), dataModels: { [model.id]: model } };

function successful(result: ModelMutationResult): Workbook {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

describe('declaration mutations', () => {
  it('adds valid declarations and rejects duplicate models', () => {
    expect(successful(addDataModel({ ...workbook, dataModels: undefined }, model)).dataModels).toEqual({ [model.id]: model });
    expect(addDataModel(workbook, model)).toEqual({ ok: false, reason: 'duplicate-model' });
    expect(validateDataModel({ ...model, columns: [] })).toBeUndefined();
  });

  it.each([
    { ...model, id: '' }, { ...model, name: ' ' },
    { ...model, columns: [{ ...model.columns[0]!, id: ' ' }] },
    { ...model, columns: [{ ...model.columns[0]!, name: '' }] },
    { ...model, columns: [model.columns[0]!, { ...model.columns[1]!, id: model.columns[0]!.id }] },
    { ...model, columns: [model.columns[0]!, { ...model.columns[1]!, name: ` ${model.columns[0]!.name} ` }] },
    { ...model, columns: [{ ...model.columns[1]!, formula: ' ' }] } as unknown as DataModel,
    { ...model, columns: [{ ...model.columns[0]!, formula: '=1' }] } as unknown as DataModel,
    { ...model, columns: [{ ...model.columns[0]!, type: 'decimal' }] } as unknown as DataModel,
  ])('rejects invalid metadata without changing bound sheets: %j', (invalid) => {
    expect(validateDataModel(invalid)).toEqual({ ok: false, reason: 'invalid-model' });
    expect(addDataModel({ ...workbook, dataModels: undefined }, invalid)).toEqual({ ok: false, reason: 'invalid-model' });
  });
});
