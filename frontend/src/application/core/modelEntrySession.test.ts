import { describe, expect, it, vi } from 'vitest';
import { createEmptyWorkbook } from '@workbook/mutations/operations';
import type { DataModel, SheetDocument } from '@workbook/core/model';
import { ModelEntrySessions } from './modelEntrySession';

const model: DataModel = { id: 'm', name: 'Model', columns: [
  { id: 'n', name: 'Number', kind: 'manual', type: 'int' },
  { id: 'c', name: 'Calculated', kind: 'calculated', type: 'int', formula: '=1' },
] };
const workbook = createEmptyWorkbook();
const sheet = {} as SheetDocument;

describe('entry sessions', () => {
  it('keeps independent drafts and validates before admission', async () => {
    const sessions = new ModelEntrySessions();
    sessions.change('a', model, 'n', '1e', workbook);
    sessions.change('b', model, 'n', '2', workbook);
    const admit = vi.fn();
    expect(await sessions.submit('a', model, workbook, () => 'id', admit)).toEqual({ firstInvalid: 'n' });
    expect(admit).not.toHaveBeenCalled();
    sessions.dismiss('a', model, 'n');
    expect(sessions.get('a', model).draft.fields.n).toEqual({ raw: '1e', invalid: true });
    expect(sessions.get('b', model).draft.fields.n?.raw).toBe('2');
    sessions.leave('a', model, 'n', workbook);
    sessions.change('a', model, 'n', '3', workbook);
    expect(sessions.get('a', model).draft.fields.n?.invalid).toBe(false);
    sessions.remove('a');
    expect(sessions.get('a', model).draft.fields.n?.raw).toBe('');
  });

  it('blocks concurrent submissions and allows a newly edited draft after failure', async () => {
    const sessions = new ModelEntrySessions();
    sessions.change('a', model, 'n', '12', workbook);
    let reject!: (error: Error) => void;
    const admit = vi.fn().mockImplementationOnce((submission) => { submission.revision = 4; return new Promise((_, fail) => { reject = fail; }); })
      .mockResolvedValueOnce({ rowId: 'other', sheet });
    const first = sessions.submit('a', model, workbook, () => 'id', admit);
    expect(sessions.get('a', model).pending).toBe(true);
    expect(await sessions.submit('a', model, workbook, () => 'other', admit)).toEqual({});
    sessions.change('a', model, 'n', '99', workbook);
    reject(new Error('offline'));
    await first;
    expect(sessions.get('a', model).failure).toBe('offline');
    expect(sessions.get('a', model).draft.fields.n?.raw).toBe('12');
    sessions.change('a', model, 'n', '99', workbook);
    expect(sessions.get('a', model).draft.fields.n?.raw).toBe('99');
    expect(await sessions.submit('a', model, workbook, () => 'other', admit)).toEqual({ result: { rowId: 'other', sheet } });
    expect(admit.mock.calls[0]).toEqual([{ rowId: 'id', revision: 4, values: { n: '12' } }]);
    expect(admit.mock.calls[1]).toEqual([{ rowId: 'other', values: { n: '99' } }]);
    expect(sessions.get('a', model).draft.fields.n?.raw).toBe('');
  });

  it('preserves and guards input when the model shape changes', () => {
    const sessions = new ModelEntrySessions();
    sessions.change('a', model, 'n', '7', workbook);
    const changed: DataModel = { ...model, columns: [{ id: 'n', name: 'Number', kind: 'manual', type: 'string' }] };
    expect(sessions.get('a', changed).draft.fields.n?.raw).toBe('7');
    expect(sessions.get('a', changed).stale).toBe(true);
    sessions.change('a', changed, 'n', '8', workbook);
    expect(sessions.get('a', model).draft.fields.n?.raw).toBe('7');
  });

  it('preserves drafts by property identity when columns are reordered or renamed', () => {
    const sessions = new ModelEntrySessions();
    sessions.change('a', model, 'n', '7', workbook);
    const reordered = { ...model, columns: [...model.columns].reverse().map((column) => ({ ...column, name: 'Renamed' })) };
    expect(sessions.get('a', reordered).draft.fields.n?.raw).toBe('7');
    expect(sessions.get('a', reordered).stale).toBeUndefined();
  });

  it('protects unfinished input from deletion, rebinding and incompatible model changes', () => {
    const sessions = new ModelEntrySessions();
    const bound = { ...sheet, id: 'a', modelId: 'm', modelColumnBindings: { n: 'col' } };
    const before = { ...workbook, documents: { a: bound }, dataModels: { m: model } };
    sessions.change('a', model, 'n', '7', before);
    expect(sessions.protectsTransition(before, { ...before, documents: {} }, 'a')).toBe(true);
    expect(sessions.protectsTransition(before, { ...before, documents: { a: { ...bound, modelColumnBindings: { n: 'other' } } } }, 'a')).toBe(true);
    const changed: DataModel = { ...model, columns: [{ id: 'n', name: 'Number', kind: 'manual', type: 'string' }] };
    expect(sessions.protectsTransition(before, { ...before, dataModels: { m: changed } }, 'a')).toBe(true);
    const renamed = { ...model, name: 'Renamed', columns: [...model.columns].reverse() };
    expect(sessions.protectsTransition(before, { ...before, dataModels: { m: renamed } }, 'a')).toBe(false);
    sessions.remove('a');
    expect(sessions.protectsTransition(before, { ...before, documents: {} }, 'a')).toBe(false);
  });
});

it('does not normalize or submit retained input against a different model type', async () => {
  const sessions = new ModelEntrySessions();
  sessions.change('a', model, 'n', '1e', workbook);
  const changed: DataModel = { ...model, columns: [{ id: 'n', name: 'Number now text', kind: 'manual', type: 'string' }] };
  const staleDraft = structuredClone(sessions.get('a', changed).draft);
  const admit = vi.fn();
  const allocate = vi.fn();

  sessions.leave('a', changed, 'n', workbook);
  expect(await sessions.submit('a', changed, workbook, allocate, admit)).toEqual({});
  expect(sessions.get('a', changed)).toMatchObject({ stale: true, draft: staleDraft });
  expect(allocate).not.toHaveBeenCalled();
  expect(admit).not.toHaveBeenCalled();
});

it('does not clear the replacement session when an older admission is acknowledged', async () => {
  const sessions = new ModelEntrySessions();
  sessions.change('a', model, 'n', '12', workbook);
  let confirm!: (result: { rowId: string; sheet: SheetDocument }) => void;
  const admit = vi.fn(() => new Promise<{ rowId: string; sheet: SheetDocument }>((resolve) => { confirm = resolve; }));
  const pending = sessions.submit('a', model, workbook, () => 'old', admit);
  sessions.remove('a');
  sessions.change('a', model, 'n', '34', workbook);

  confirm({ rowId: 'old', sheet });
  await expect(pending).resolves.toEqual({ result: { rowId: 'old', sheet } });
  expect(sessions.get('a', model).draft.fields.n?.raw).toBe('34');
  expect(sessions.get('a', model).pending).toBe(false);
});

it('validates and submits the same canonical temporal values', async () => {
  const temporal: DataModel = { id: 't', name: 'Temporal', columns: [
    { id: 'd', name: 'Day', kind: 'manual', type: 'date' },
    { id: 'dt', name: 'When', kind: 'manual', type: 'datetime' },
  ] };
  const sessions = new ModelEntrySessions();
  const admit = vi.fn().mockResolvedValue({ rowId: 'id', sheet });
  for (const invalid of ['2026-02-30', '2026-01-01 12:30', '"2026-01-01"', '42']) {
    sessions.change('a', temporal, 'd', invalid, workbook);
    expect(await sessions.submit('a', temporal, workbook, () => 'id', admit)).toEqual({ firstInvalid: 'd' });
  }
  sessions.change('a', temporal, 'd', '2026/01/01', workbook);
  sessions.change('a', temporal, 'dt', '2026-01-01T12:30:40.123456789', workbook);
  await sessions.submit('a', temporal, workbook, () => 'id', admit);
  expect(admit).toHaveBeenCalledWith({ rowId: 'id', values: { d: '@date:2026-01-01', dt: '@datetime:2026-01-01 12:30:40.123456789' } });
});
