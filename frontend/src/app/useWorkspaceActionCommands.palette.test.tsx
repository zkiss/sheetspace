import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '@test-support/workspaceActionCommands';

describe('workspace palette actions', () => {
  it('opens Functions and sorting for the selected sheet from the palette', () => {
    const { command, hook, props, sheet } = setup();
    props.onOpenFunctions = vi.fn();
    props.onSortSheet = vi.fn();
    hook.rerender();
    expect(command('functions').unavailable).toBeUndefined();
    expect(command('sort-sheet').unavailable).toBeUndefined();
    act(() => command('functions').run());
    act(() => command('sort-sheet').run());
    expect(props.onOpenFunctions).toHaveBeenCalledOnce();
    expect(props.onSortSheet).toHaveBeenCalledWith(sheet.id, sheet.content.columns[0]);
    expect(props.closePalette).toHaveBeenCalledWith(false);
  });

  it('defaults a range sort to the anchor column even when the active cell is at the other end', () => {
    const { command, hook, props, sheet, cell } = setup(3);
    const anchor = { ...cell, cell: { ...cell.cell, columnId: sheet.content.columns[2]! } };
    props.selection = { mode: 'cells', anchor, extent: cell };
    props.onSortSheet = vi.fn();
    hook.rerender();
    act(() => command('sort-sheet').run());
    expect(props.onSortSheet).toHaveBeenCalledExactlyOnceWith(sheet.id, anchor.cell.columnId);
  });

  it('passes no preferred column for a whole-row selection', () => {
    const { command, hook, props, sheet, cell } = setup(3);
    const anchor = { ...cell, cell: { ...cell.cell, columnId: sheet.content.columns[2]! } };
    props.selection = { mode: 'rows', anchor, extent: anchor };
    props.onSortSheet = vi.fn();
    hook.rerender();
    act(() => command('sort-sheet').run());
    expect(props.onSortSheet).toHaveBeenCalledExactlyOnceWith(sheet.id, undefined);
  });

  it('makes sorting unavailable without a selected sheet', () => {
    const { command, hook, props } = setup();
    props.sheet = undefined;
    props.onSortSheet = vi.fn();
    hook.rerender();
    expect(command('sort-sheet').unavailable).toBe('Select a sheet first');
  });

});

it.each([false, true])('zooms out in the correct viewport (maximised: %s)', (active) => {
  const { command, controller, hook, props } = setup();
  const zoom = vi.fn();
  props.maximise = { active, zoom, toggle: vi.fn() };
  hook.rerender();
  act(() => command('zoom-out').run());
  expect(active ? zoom : controller.zoomWorkspaceBy).toHaveBeenCalledExactlyOnceWith(1 / 1.2);
  expect(active ? controller.zoomWorkspaceBy : zoom).not.toHaveBeenCalled();
});

it('routes sheet, column and whole-sheet actions using the selected sheet', () => {
  const { command, hook, props, sheet } = setup();
  const appendColumn = vi.fn();
  props.commands.appendColumn = appendColumn;
  hook.rerender();
  act(() => command('append-column').run());
  expect(appendColumn).toHaveBeenCalledExactlyOnceWith(sheet.id);
  act(() => command('rename-sheet').run());
  expect(props.onRename).toHaveBeenCalledExactlyOnceWith(sheet);
  expect(props.closePalette).toHaveBeenLastCalledWith(false);
  act(() => command('select-all').run());
  expect(props.onSelectAll).toHaveBeenCalledExactlyOnceWith(sheet);
});
