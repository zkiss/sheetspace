import { describe, expect, it } from 'vitest';
import { cellInteractionReducer, cellTargetAt, EMPTY_CELL_INTERACTION_STATE } from '@grid/cellInteraction';
import { sheetDocument } from '@test-support/workbookFactories';
import { projectSelection } from '@workbook/read/selection';

describe.each(['rows', 'columns'] as const)('%s selection reconciliation', (mode) => {
  it.each(['anchor', 'extent', 'interior'] as const)('repairs a removed %s without synthesizing focus', (removed) => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 3, columnCount: 3 });
    const anchor = cellTargetAt(sheet, 'A1')!;
    const extent = cellTargetAt(sheet, mode === 'rows' ? 'A3' : 'C1')!;
    const selected = cellInteractionReducer(cellInteractionReducer(EMPTY_CELL_INTERACTION_STATE,
      { type: 'select-axis', mode, target: anchor, extend: false, sheet }),
    { type: 'select-axis', mode, target: extent, extend: true, sheet });
    const focused = cellInteractionReducer(selected, { type: 'focus-current-selection' });
    const index = removed === 'anchor' ? 0 : removed === 'extent' ? 2 : 1;
    const reduced = { ...sheet, content: { ...sheet.content, [mode]: sheet.content[mode].filter((_, i) => i !== index) } };
    const result = cellInteractionReducer(focused, { type: 'reconcile-selection', sheets: [reduced] });
    expect(result.rangeSelection?.members).toEqual(reduced.content[mode]);
    expect(projectSelection(reduced, result.rangeSelection!)).toBeTruthy();
    expect(result.selectionsBySheet.sheet).toEqual(result.selection);
    expect(result.nextFocusRequestId).toBe(focused.nextFocusRequestId);
    expect(result.focusRequest).toEqual(removed === 'extent' ? null : focused.focusRequest);
  });

  it('keeps identity and gesture ownership across noncontiguous reorder, then rejects stale continuations after pruning', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 4, columnCount: 4 });
    const start = cellTargetAt(sheet, 'A1')!;
    const end = cellTargetAt(sheet, mode === 'rows' ? 'A4' : 'D1')!;
    const owner = Symbol('gesture');
    const selected = cellInteractionReducer(cellInteractionReducer(EMPTY_CELL_INTERACTION_STATE,
      { type: 'select-axis', mode, target: start, extend: false, sheet, gesture: { owner, start: true } }),
    { type: 'select-axis', mode, target: end, extend: true, sheet, gesture: { owner } });
    const order = sheet.content[mode];
    const moved = { ...sheet, content: { ...sheet.content, [mode]: [order[0]!, order[2]!, order[1]!, order[3]!] } };
    const reordered = cellInteractionReducer(selected, { type: 'reconcile-selection', sheets: [moved] });
    expect(reordered.selectionOwner).toBe(owner);
    expect(new Set(reordered.rangeSelection?.members)).toEqual(new Set(order));
    const reduced = { ...moved, content: { ...moved.content, [mode]: moved.content[mode].filter((id) => id !== order[1]) } };
    const pruned = cellInteractionReducer(reordered, { type: 'reconcile-selection', sheets: [reduced] });
    expect(pruned.selectionOwner).toBeNull();
    expect(cellInteractionReducer(pruned, { type: 'extend-selection', target: end, sheet: reduced, gesture: { owner } })).toBe(pruned);
    expect(cellInteractionReducer(pruned, { type: 'settle-selection-gesture', gesture: { owner } })).toBe(pruned);
  });
});

it('drops a selected axis when no cells remain and never resurrects queued pointer work', () => {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 2 });
  const anchor = cellTargetAt(sheet, 'A1')!;
  const owner = Symbol('drag');
  const selected = cellInteractionReducer(EMPTY_CELL_INTERACTION_STATE,
    { type: 'select-axis', mode: 'columns', target: anchor, extend: false, sheet, gesture: { owner, start: true } });
  const focused = cellInteractionReducer(selected, { type: 'focus-current-selection' });
  const empty = { ...sheet, content: { ...sheet.content, rows: [] } };
  const emptyResult = cellInteractionReducer(focused, { type: 'extend-selection', target: anchor, sheet: empty, gesture: { owner } });
  expect(emptyResult).toMatchObject({ selection: null, rangeSelection: null, selectionOwner: null, focusRequest: null });
  expect(emptyResult.selectionsBySheet).toEqual({});
  expect(cellInteractionReducer(emptyResult, { type: 'focus-current-selection' })).toBe(emptyResult);
});

it('does not select a header identity removed between hover and pointer callback', () => {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2 });
  const first = cellTargetAt(sheet, 'A1')!;
  const removed = cellTargetAt(sheet, 'B1')!;
  const selected = cellInteractionReducer(EMPTY_CELL_INTERACTION_STATE, { type: 'select', target: first });
  const resized = { ...sheet, content: { ...sheet.content, columns: [first.cell.columnId] } };
  expect(cellInteractionReducer(selected, { type: 'select-axis', mode: 'columns', target: removed, extend: false, sheet: resized })).toBe(selected);
});

it('ignores queued axis clicks whose owner lost an interior row to optimistic deletion', () => {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 3, columnCount: 1 });
  const start = cellTargetAt(sheet, 'A1')!;
  const end = cellTargetAt(sheet, 'A3')!;
  const owner = Symbol('drag');
  const startDrag = cellInteractionReducer(EMPTY_CELL_INTERACTION_STATE,
    { type: 'select-axis', mode: 'rows', target: start, extend: false, gesture: { owner, start: true }, sheet });
  const selected = cellInteractionReducer(startDrag, { type: 'select-axis', mode: 'rows', target: end, extend: true, gesture: { owner }, sheet });
  const rows = [start.cell.rowId, end.cell.rowId];
  const changed = { ...sheet, content: { ...sheet.content, rows } };
  const result = cellInteractionReducer(selected, { type: 'select-axis', mode: 'rows', target: start, extend: true, gesture: { owner }, sheet: changed });
  expect(result.selectionOwner).toBeNull();
  expect(result.selection).toEqual(end);
  expect(result.rangeSelection?.members).toEqual(rows);
});

it('keeps remembered cells from unrelated sheets during local axis reconciliation', () => {
  const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 2, columnCount: 2 });
  const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 2 });
  const remembered = cellTargetAt(other, 'B2')!;
  const start = cellTargetAt(source, 'A1')!;
  const end = cellTargetAt(source, 'A2')!;
  const otherSelection = cellInteractionReducer(EMPTY_CELL_INTERACTION_STATE, { type: 'select', target: remembered });
  const startRows = cellInteractionReducer(otherSelection, { type: 'select-axis', mode: 'rows', target: start, extend: false, sheet: source });
  const extended = cellInteractionReducer(startRows, { type: 'extend-selection', target: end, sheet: source });
  expect(extended.rangeSelection?.members).toEqual(source.content.rows);
  expect(extended.selectionsBySheet).toEqual({ other: remembered, source: end });
});
