import { expect, it } from 'vitest';
import { smallSheetDocument } from '@test-support/workbookFactories';
import type { Selection } from '@workbook/read/selection';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { FORMAT_RESET_PROPERTIES } from './formattingActions';
import { gridMenuCommandIds, gridMenuFormatResetWrites, selectedHeaderIds } from './gridMenuCommands';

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

it('resets only the clicked property across a containing cell rectangle, otherwise just the clicked cell', () => {
  const sheet = smallSheetDocument({ id: 's', name: 'Inputs', rowCount: 3, columnCount: 3 });
  const [r1, r2, r3] = sheet.content.rows;
  const [c1, c2, c3] = sheet.content.columns;
  const point = (rowId: string, columnId: string, sheetId = sheet.id) => ({ sheetId, cell: { rowId, columnId } });
  const selection: Selection = { mode: 'cells', anchor: point(r1!, c1!), extent: point(r2!, c2!) };
  const target = (rowId: string, columnId: string) => ({ kind: 'cell' as const, rowId, columnId, selected: true });
  const write = (rowId: string, columnId: string) => ({ scope: 'cell', targetId: cellIdentityKey({ rowId, columnId }), properties: { fontWeight: null } });
  expect(gridMenuFormatResetWrites(sheet, selection, target(r2!, c2!), 'fontWeight')).toEqual([
    write(r1!, c1!), write(r1!, c2!), write(r2!, c1!), write(r2!, c2!),
  ]);
  expect(gridMenuFormatResetWrites(sheet, selection, target(r3!, c3!), 'fontWeight')).toEqual([write(r3!, c3!)]);
  expect(gridMenuFormatResetWrites(sheet, { ...selection, anchor: point(r1!, c1!, 'other') }, target(r2!, c2!), 'fontWeight')).toEqual([write(r2!, c2!)]);
  expect(gridMenuFormatResetWrites(sheet, selection, target('stale', c1!), 'fontWeight')).toEqual([]);
  expect(gridMenuFormatResetWrites(sheet, selection, target(r1!, 'placeholder'), 'fontWeight')).toEqual([]);
});

it.each(['row', 'column'] as const)('resets a matching %s group by stable IDs and rejects stale clicked targets', (kind) => {
  const sheet = smallSheetDocument({ id: 's', name: 'Inputs', rowCount: 3, columnCount: 3 });
  const mode = kind === 'row' ? 'rows' : 'columns';
  const [first, middle, last] = sheet.content[mode];
  const point = (id: string) => ({ sheetId: sheet.id, cell: { rowId: kind === 'row' ? id : sheet.content.rows[0]!, columnId: kind === 'column' ? id : sheet.content.columns[0]! } });
  const selection: Selection = { mode, anchor: point(first!), extent: point(last!), members: [first!, last!] };
  const writes = (ids: readonly string[]) => ids.map((targetId) => ({ scope: kind, targetId, properties: { fillColor: null } }));
  expect(gridMenuFormatResetWrites(sheet, selection, { kind, axisId: last! }, 'fillColor')).toEqual(writes([first!, last!]));
  expect(gridMenuFormatResetWrites(sheet, selection, { kind, axisId: middle! }, 'fillColor')).toEqual(writes([middle!]));
  expect(gridMenuFormatResetWrites(sheet, { ...selection, mode: 'cells', members: undefined }, { kind, axisId: last! }, 'fillColor')).toEqual(writes([last!]));
  expect(gridMenuFormatResetWrites(sheet, selection, { kind, axisId: 'stale' }, 'fillColor')).toEqual([]);
});

it('offers all reset commands but no clear or axis move commands in grid menus', () => {
  for (const target of [{ kind: 'cell' as const, rowId: 'r', columnId: 'c', selected: true }, { kind: 'row' as const, axisId: 'r' }, { kind: 'column' as const, axisId: 'c' }]) {
    const ids = gridMenuCommandIds(target);
    expect(ids).toEqual(expect.arrayContaining(FORMAT_RESET_PROPERTIES.map((property) => `reset-${property}`)));
    for (const id of ['clear-cell', 'format-selection', 'move-row-up', 'move-row-down', 'move-column-left', 'move-column-right']) expect(ids).not.toContain(id);
  }
});
