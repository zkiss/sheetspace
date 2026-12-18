import { expect, it } from 'vitest';
import { smallSheetDocument } from '@test-support/workbookFactories';
import type { Selection } from '@workbook/read/selection';
import { selectedHeaderIds } from './gridMenuCommands';

it.each(['row', 'column'] as const)('projects only a matching saved %s selection, by stable identities', (kind) => {
  const mode = kind === 'row' ? 'rows' : 'columns';
  const initial = smallSheetDocument({ id: 's', name: 'Inputs' });
  const [first, skipped, last] = initial.content[mode];
  const sheet = { ...initial, content: { ...initial.content, [mode]: [last!, skipped!, first!] } };
  const point = (id: string) => ({ sheetId: sheet.id, cell: {
    rowId: kind === 'row' ? id : sheet.content.rows[0]!,
    columnId: kind === 'column' ? id : sheet.content.columns[0]!,
  } });
  const selection: Selection = { mode, anchor: point(first!), extent: point(last!), members: [first!, last!] };
  const target = { kind, axisId: last! };

  expect(selectedHeaderIds(sheet, selection, target)).toEqual([last, first]);
  expect(selectedHeaderIds(sheet, selection, { kind, axisId: skipped! })).toBeUndefined();
  expect(selectedHeaderIds(sheet, selection, { kind, axisId: 'placeholder' })).toBeUndefined();
  expect(selectedHeaderIds(sheet, { ...selection, mode: 'cells', members: undefined }, target)).toBeUndefined();
  expect(selectedHeaderIds({ ...sheet, id: 'elsewhere' }, selection, target)).toBeUndefined();
  expect(selectedHeaderIds(sheet, { ...selection, members: [first!, last!, 'stale'] }, target)).toBeUndefined();
});
