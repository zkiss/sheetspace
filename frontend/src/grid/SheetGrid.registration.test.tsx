import { FormulaEditorPanel } from '@application/react/FormulaEditorPanel';
import { createRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { projectGridAxes } from './gridAxisProjection';
import { SheetGrid } from './SheetGrid';
import { cellTargetAt } from './cellInteraction';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { sheetDocument } from '@test-support/workbookFactories';
import * as queries from '@workbook/read/queries';
import * as metrics from './gridAxisMetrics';
import * as gridModel from './sheetGridModel';

const registrations = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./SheetGridCell', async (importOriginal) => {
  const original = await importOriginal<typeof import('./SheetGridCell')>();
  return { ...original, SheetGridCell: (props: Parameters<typeof original.SheetGridCell>[0]) => {
    registrations.set(props.cellKey, props.registerCell);
    return <original.SheetGridCell {...props} />;
  } };
});
afterEach(() => { cleanup(); registrations.clear(); vi.restoreAllMocks(); });

function gridProps() {
  const sheet = queries.tabularProjection(sheetDocument({ id: 'inputs', name: 'Inputs', rowCount: 2, columnCount: 2 }));
  return {
    sheet, activeCellKey: 'A1', editingCell: null, formulaResults: {}, navigationHighlightCellKey: null,
    cellInteraction: { clear: vi.fn(), navigate: vi.fn(), select: vi.fn(), startEditing: vi.fn() },
    editorInteraction: { FormulaEditor: FormulaEditorPanel, cancel: vi.fn(), commit: vi.fn(), commitAndNavigate: vi.fn(), updateValue: vi.fn() },
    scrollContainerRef: createRef<HTMLDivElement>(), onKeyboardFocusRequestConsumed: vi.fn(),
  };
}

it('moves native focus after an edit without rereading cell contents or rebuilding geometry', () => {
  const props = gridProps();
  const { sheet, scrollContainerRef: ref, onKeyboardFocusRequestConsumed: consumed } = props;
  const axisMetrics = vi.spyOn(metrics, 'createSheetGridAxisMetrics');
  const display = vi.spyOn(gridModel, 'getSheetCellDisplayText');
  const reads: (string | symbol)[] = [];
  const countReads = (cells: typeof sheet.cells) => new Proxy(cells, {
    get: (record, key, receiver) => {
      reads.push(key);
      return Reflect.get(record, key, receiver);
    },
  });
  const a1 = cellTargetAt(sheet, 'A1')!;
  const b2 = cellTargetAt(sheet, 'B2')!;
  const original = { ...sheet, cells: countReads({ [cellIdentityKey(b2.cell)]: 'unchanged' }) };
  const edited = { ...sheet, cells: countReads({ ...original.cells, [cellIdentityKey(a1.cell)]: 'edited' }) };
  const grid = (current: typeof sheet, key: string, requestId?: number) => <div ref={ref}>
    <SheetGrid {...props} sheet={current} activeCellKey={key}
      keyboardFocusRequest={requestId === undefined ? null : { id: requestId, targetKey: key }} />
  </div>;
  const view = render(grid(original, 'A1'));
  const registerCell = registrations.get('A1');
  expect(registerCell).toBeTypeOf('function');
  const changed = view.getByRole('cell', { name: 'Inputs A1 empty cell' });
  view.rerender(grid(edited, 'A1'));
  expect(changed).toHaveAccessibleName('Inputs A1 cell');
  expect(changed).toHaveTextContent('edited');

  axisMetrics.mockClear();
  display.mockClear();
  reads.length = 0;
  view.rerender(grid(edited, 'B2', 1));
  const target = view.getByRole('cell', { name: 'Inputs B2 cell' });
  expect(target).toHaveFocus();
  expect(target).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(target, { key: 'ArrowUp' });
  expect(props.cellInteraction.navigate).toHaveBeenCalledWith(b2, 'up');
  view.rerender(grid(edited, 'B1', 2));

  expect(registrations.get('B2')).toBe(registerCell);
  expect(axisMetrics).not.toHaveBeenCalled();
  expect(display).not.toHaveBeenCalled();
  expect(reads).toEqual([]);
  expect(view.getByRole('cell', { name: 'Inputs B1 empty cell' })).toHaveFocus();
  expect(consumed.mock.calls).toEqual([[1], [2]]);

  const changedRows = [...sheet.rows, 'added-row'];
  view.rerender(grid({ ...edited, rows: changedRows }, 'B1'));
  expect(axisMetrics).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector('[data-cell-key="A3"]')).toBeInTheDocument();
});

it('keeps unrelated rows out of cell rendering when keyboard selection moves', () => {
  const props = gridProps();
  const sheet = { ...props.sheet, rows: [...props.sheet.rows, 'other-row'] };
  const grid = (targetKey: string, id: number, rowIndex: number) => {
    const address = { columnIndex: 0, rowIndex };
    return <div ref={props.scrollContainerRef}>
      <SheetGrid {...props} sheet={sheet} activeCellKey={targetKey}
        cellInteraction={{ ...props.cellInteraction }}
        selectedRange={{ start: address, end: address }}
        keyboardFocusRequest={{ targetKey, id }} />
    </div>;
  };
  const view = render(grid('A1', 1, 0));
  registrations.clear();
  view.rerender(grid('A2', 2, 1));

  expect(new Set(registrations.keys())).toEqual(new Set(['A1', 'B1', 'A2', 'B2']));
  expect(view.getByRole('cell', { name: 'Inputs A2 empty cell' })).toHaveFocus();
  expect(view.getByRole('cell', { name: 'Inputs A1 empty cell' })).not.toHaveAttribute('aria-selected');
});

it('clears the cut outline only on the cut cells', () => {
  const props = gridProps();
  const grid = (pendingCutCells?: ReadonlySet<string>) => <div ref={props.scrollContainerRef}>
    <SheetGrid {...props} keyboardFocusRequest={null} pendingCutCells={pendingCutCells} />
  </div>;
  const view = render(grid(new Set(['A1'])));
  const cut = view.container.querySelector('[data-cell-key="A1"]');
  expect(cut).toHaveAttribute('data-pending-cut', 'true');

  view.rerender(grid());

  expect(cut).not.toHaveAttribute('data-pending-cut');
  expect(view.container.querySelector('[data-pending-cut]')).toBeNull();
});

it('keeps concurrent focus targets independent across detach and replacement', () => {
  const { scrollContainerRef: ref, onKeyboardFocusRequestConsumed: consumed, ...rest } = gridProps();
  const axisProjection = projectGridAxes(rest.sheet);
  const props = { ...rest, scrollContainerRef: ref, onKeyboardFocusRequestConsumed: consumed,
    axisProjection, navigationRequestGeneration: 1, navigationRequestCellKey: 'B2' };
  const view = render(<div ref={ref}><SheetGrid {...props} keyboardFocusRequest={{ id: 1, targetKey: 'A1' }} /></div>);
  expect(consumed).toHaveBeenCalledWith(1);
  const register = registrations.get('B2') as (key: string, element: HTMLElement | null) => void;
  const b2 = view.container.querySelector<HTMLElement>('[data-cell-key="B2"]')!;
  register('B2', null);
  view.rerender(<div ref={ref}><SheetGrid {...props} keyboardFocusRequest={{ id: 2, targetKey: 'A1' }} /></div>);
  expect(consumed).toHaveBeenCalledWith(2);
  register('B2', b2);
  view.rerender(<div ref={ref}><SheetGrid {...props} keyboardFocusRequest={{ id: 3, targetKey: 'B2' }} /></div>);
  expect(consumed).toHaveBeenCalledWith(3);
  expect(b2).toHaveFocus();
});
