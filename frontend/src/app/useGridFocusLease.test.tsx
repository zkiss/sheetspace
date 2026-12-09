import { act, fireEvent, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CellTarget } from '@grid/cellInteractionContracts';
import { useGridFocusLease } from './useGridFocusLease';

const source: CellTarget = { sheetId: 'source', cell: { rowId: 'row', columnId: 'col' } };
const peer: CellTarget = { ...source, sheetId: 'peer' };

function setup(activeCell: CellTarget | null = source) {
  const onKeyboardFocusRequestCancelled = vi.fn();
  const onKeyboardFocusRequestConsumed = vi.fn();
  const onRestoreGridFocus = vi.fn<() => number | null>().mockReturnValue(9);
  type Options = Parameters<typeof useGridFocusLease>[0];
  const props: Options = { sheetIds: [source.sheetId, peer.sheetId], activeCell, keyboardFocusRequest: null, onKeyboardFocusRequestCancelled, onKeyboardFocusRequestConsumed, onRestoreGridFocus };
  const hook = renderHook((changes: Partial<Options>) => useGridFocusLease({ ...props, ...changes }), { initialProps: {} });
  return { ...hook, onKeyboardFocusRequestCancelled, onKeyboardFocusRequestConsumed, onRestoreGridFocus };
}

it('releases a pending grid focus request as soon as its destination sheet disappears', () => {
  const { result, rerender, onKeyboardFocusRequestCancelled, onRestoreGridFocus } = setup();
  rerender({ keyboardFocusRequest: { id: 7, target: source } });
  expect(result.current.ownsKeyboardFocusRequest(7)).toBe(true);

  rerender({ sheetIds: [peer.sheetId], activeCell: peer, keyboardFocusRequest: null });
  expect(onKeyboardFocusRequestCancelled).toHaveBeenCalledExactlyOnceWith(7);
  expect(result.current.ownsKeyboardFocusRequest(7)).toBe(false);
  act(() => result.current.handleDetailedBodyAvailable(source.sheetId));
  expect(onRestoreGridFocus).not.toHaveBeenCalled();
});

it('does not release a valid pending grid request when focus is temporarily on the document body', () => {
  const { result, rerender, onKeyboardFocusRequestCancelled } = setup();
  rerender({ keyboardFocusRequest: { id: 7, target: source } });
  fireEvent.focusIn(document.body);
  expect(result.current.ownsKeyboardFocusRequest(7)).toBe(true);
  expect(onKeyboardFocusRequestCancelled).not.toHaveBeenCalled();
});

it('does not retain a deferred frame pin if the controller has no grid focus to restore', () => {
  const { result, onRestoreGridFocus } = setup();
  onRestoreGridFocus.mockReturnValue(null);
  act(() => result.current.handleDetailedFocusDisplaced(source.sheetId));
  expect(result.current.gridFocusLease).toMatchObject({ phase: 'awaiting-detail', target: source });

  act(() => result.current.handleDetailedBodyAvailable(source.sheetId));
  expect(onRestoreGridFocus).toHaveBeenCalledOnce();
  expect(result.current.gridFocusLease).toBeNull();
  act(() => result.current.handleDetailedFocusDisplaced(peer.sheetId));
  expect(result.current.gridFocusLease).toBeNull();
});
