import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CellSelection } from '@grid/cellInteractionContracts';
import { useNavigationHistory } from './useNavigationHistory';

const selectionAt = (columnId: string): CellSelection => {
  const target = { sheetId: 'sheet', cell: { rowId: 'row', columnId } };
  return { mode: 'cells', anchor: target, extent: target };
};

function setup() {
  vi.useFakeTimers();
  const restore = vi.fn();
  const view = renderHook(({ selection }) => useNavigationHistory({
    capture: () => ({ viewport: { x: 0, y: 0, scale: 1 }, selection, scroll: {} }),
    restore, selection,
  }), { initialProps: { selection: selectionAt('A') } });
  const move = (column: string) => view.rerender({ selection: selectionAt(column) });
  const click = (column: string) => {
    const owner = Symbol('click');
    act(() => view.result.current.beginSelectionMovement('click', owner));
    move(column);
    act(() => view.result.current.finishSelectionMovement(owner));
  };
  const stroke = (column: string) => {
    act(() => view.result.current.beginSelectionMovement('stroke'));
    move(column);
  };
  const back = () => act(() => expect(view.result.current.traverse('back')).toBe(true));
  return { ...view, click, stroke, move, back, restore };
}
afterEach(() => vi.useRealTimers());

it('records each deliberate click once, ignoring a repeated selection', () => {
  const h = setup();
  h.click('B');
  h.click('C');
  h.click('C');
  h.back();
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('B') }), expect.any(Function));
  h.back();
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('A') }), expect.any(Function));
  expect(h.result.current.canGoBack).toBe(false);
});

it('flushes an unfinished keyboard stroke immediately when Back is requested', () => {
  const h = setup();
  h.stroke('B');
  act(() => vi.advanceTimersByTime(200));
  h.stroke('C');
  expect(h.result.current.canGoBack).toBe(true);
  h.back();
  expect(h.restore).toHaveBeenCalledOnce();
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('A') }), expect.any(Function));
  expect(h.result.current.canGoForward).toBe(true);
  act(() => h.result.current.traverse('forward'));
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('C') }), expect.any(Function));
});

it('separates settled strokes and starts a fresh click after the burst', () => {
  const h = setup();
  h.stroke('B');
  h.stroke('C');
  act(() => vi.advanceTimersByTime(2_000));
  h.stroke('D');
  h.stroke('E');
  h.click('F');
  h.back();
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('E') }), expect.any(Function));
  h.back();
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('C') }), expect.any(Function));
  h.back();
  expect(h.restore).toHaveBeenLastCalledWith(expect.objectContaining({ selection: selectionAt('A') }), expect.any(Function));
});

it('does not record incidental selection changes or a stroke that returns to the departure', () => {
  const h = setup();
  h.move('B');
  expect(h.result.current.canGoBack).toBe(false);
  h.stroke('C');
  h.stroke('B');
  act(() => vi.advanceTimersByTime(2_000));
  expect(h.result.current.canGoBack).toBe(false);
});

// An unrelated focus change after a no-op key does not turn it into a navigation stroke.
it('does not append a later incidental focus change after a no-op arrow', () => {
  const h = setup();
  h.stroke('A');
  h.move('B');
  act(() => vi.advanceTimersByTime(2_000));
  expect(h.result.current.canGoBack).toBe(false);
});
