import { describe, expect, it, vi } from 'vitest';
import * as dependencies from '@calculation/formulaDependencies';
import { createEmptyWorkbook } from '@workbook/mutations/operations';
import type { DataModel } from '@workbook/core/model';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { changeEntryField, createModelEntryDraft, dismissEntryFeedback, leaveEntryField, validateEntryDraft } from './modelEntryDraft';

const model: DataModel = { id: 'model', name: 'Model', columns: [
  { id: 'number', name: 'Number', kind: 'manual', type: 'int' },
  { id: 'text', name: 'Text', kind: 'manual', type: 'string' },
  { id: 'formula', name: 'Formula', kind: 'calculated', type: 'float', formula: '=1' },
] };
const workbook = createEmptyWorkbook();

describe('model entry drafts', () => {
  it('delays feedback until leave, retains dismissed input, and clears invalid state on correction', () => {
    let draft = createModelEntryDraft(model);
    draft = changeEntryField(draft, model, 'number', '1e', workbook, 'sheet');
    expect(draft.fields.number).toEqual({ raw: '1e', invalid: false });
    draft = leaveEntryField(draft, model, 'number', workbook, 'sheet');
    expect(draft.fields.number).toEqual({ raw: '1e', invalid: true, message: 'Enter a valid int value.' });
    draft = dismissEntryFeedback(draft, 'number');
    expect(draft.fields.number).toEqual({ raw: '1e', invalid: true });
    draft = changeEntryField(draft, model, 'number', '12', workbook, 'sheet');
    expect(draft.fields.number).toEqual({ raw: '12', invalid: false });
  });

  it('validates in declaration order without requiring blank values or accepting calculated edits', () => {
    let draft = createModelEntryDraft(model);
    expect(validateEntryDraft(draft, model, workbook, 'sheet').firstInvalid).toBeUndefined();
    expect(changeEntryField(draft, model, 'formula', 'x', workbook, 'sheet')).toBe(draft);
    draft = changeEntryField(draft, model, 'number', '1.5', workbook, 'sheet');
    draft = changeEntryField(draft, model, 'text', '42', workbook, 'sheet');
    const result = validateEntryDraft(draft, model, workbook, 'sheet');
    expect(result.firstInvalid).toBe('number');
    expect(result.draft.fields.text?.invalid).toBe(true);
  });

  it.each([
    ['int', '42', false], ['int', '1.5', true],
    ['float', '1.5', false], ['float', '1e', true],
    ['boolean', 'TRUE', false], ['boolean', 'maybe', true],
    ['string', 'hello', false], ['string', '42', true],
    ['int', '', false], ['float', '', false], ['boolean', '', false], ['string', '', false],
  ] as const)('validates %s input %j', (type, raw, invalid) => {
    const typedModel: DataModel = { ...model, columns: [{ id: 'value', name: 'Value', kind: 'manual', type }] };
    const draft = changeEntryField(createModelEntryDraft(typedModel), typedModel, 'value', raw, workbook, 'sheet');
    expect(leaveEntryField(draft, typedModel, 'value', workbook, 'sheet').fields.value?.invalid).toBe(invalid);
  });

  it.each([
    ['=', true], ['=1+', true], ['=1/0', true], ['="text"', true], ['=1.5', true], ['=1+2', false],
  ])('validates formula result %s before admission', (raw, invalid) => {
    const committed = workbookWithSheets([sheetDocument({ id: 'sheet', name: 'Sheet' })]);
    const draft = changeEntryField(createModelEntryDraft(model), model, 'number', raw, committed, 'sheet');
    expect(validateEntryDraft(draft, model, committed, 'sheet').firstInvalid).toBe(invalid ? 'number' : undefined);
  });

  it('validates references and ranges against committed rows without adding draft coordinates', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 1, cells: { A1: '2', A2: '4' } });
    sheet.modelId = model.id;
    sheet.modelColumnBindings = { number: sheet.content.columns[0] };
    const committed = { ...workbookWithSheets([sheet]), dataModels: { [model.id]: model } };
    const before = structuredClone(committed);
    for (const [raw, invalid] of [['=SUM(@Number[1]:Number[2])', false], ['=@Number[3]', true], ['=SUM(@Number[1]:Number[3])', true], ['=@B[1]', true]] as const) {
      const draft = changeEntryField(createModelEntryDraft(model), model, 'number', raw, committed, sheet.id);
      expect(validateEntryDraft(draft, model, committed, sheet.id).firstInvalid).toBe(invalid ? 'number' : undefined);
    }
    expect(committed).toEqual(before);
  });
});

it('ignores late entry events for a replacement model and keeps unrelated feedback untouched', () => {
  const draft = createModelEntryDraft(model);
  const replacement = { ...model, id: 'replacement', columns: model.columns.filter((column) => column.id !== 'number') };
  expect(changeEntryField(draft, { ...replacement, columns: model.columns }, 'number', '12', workbook, 'sheet')).toBe(draft);
  expect(leaveEntryField(draft, replacement, 'number', workbook, 'sheet')).toBe(draft);
  expect(dismissEntryFeedback(draft, 'text')).toBe(draft);
});

it('validates multiple formula fields against one committed snapshot', () => {
  const committed = workbookWithSheets([sheetDocument({ id: 'sheet', name: 'Sheet' })]);
  let draft = createModelEntryDraft(model);
  draft = changeEntryField(draft, model, 'number', '=1', committed, 'sheet');
  draft = changeEntryField(draft, model, 'text', '="text"', committed, 'sheet');
  const graph = vi.spyOn(dependencies, 'buildFormulaDependencyGraph');
  try {
    expect(validateEntryDraft(draft, model, committed, 'sheet').firstInvalid).toBeUndefined();
    expect(graph).toHaveBeenCalledOnce();
  } finally { graph.mockRestore(); }
});
