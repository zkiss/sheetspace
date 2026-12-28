import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { deferred } from '@test-support/apiClients';
import { setup } from '@test-support/workspaceActionCommands';

it.each(['declined', 'save-rejected', 'selection-changed'] as const)('does not hand off a deleted column on %s', async (outcome) => {
  const { command, commands, props, sheet, cell, hook } = setup(2);
  const restore = vi.fn();
  props.restoreSelection = restore;
  props.selection = { mode: 'cells', anchor: cell, extent: cell };
  hook.rerender();
  const original = props.selection;
  const saved = deferred();
  commands.deleteColumn.mockReturnValue(outcome === 'declined'
    ? { result: { ok: false, reason: 'pending-model-transition' } }
    : { result: { ok: true }, completion: saved.promise });
  act(() => command('delete-column').run());
  expect(commands.deleteColumn).toHaveBeenCalledWith(sheet.id, cell.cell.columnId, undefined);

  if (outcome === 'selection-changed') {
    const next = { ...cell, cell: { ...cell.cell, columnId: sheet.content.columns[1]! } };
    props.activeCell = next;
    props.selection = { mode: 'cells', anchor: next, extent: next };
    hook.rerender();
  }
  if (outcome !== 'declined') await act(async () => { saved.reject(new Error('write failed')); });

  expect(props.onColumnDeleted).not.toHaveBeenCalled();
  expect(props.onFeedback).toHaveBeenCalledWith(outcome === 'declined'
    ? 'Wait for the pending workbook change to finish, then try again. Your change was not applied.' : 'The command could not be saved.');
  if (outcome === 'save-rejected') {
    expect(restore).toHaveBeenCalledWith(original);
    expect(props.closePalette).toHaveBeenLastCalledWith();
  } else {
    expect(restore).not.toHaveBeenCalled();
    if (outcome === 'selection-changed') {
      expect(props.closePalette).toHaveBeenCalledTimes(1);
      expect(props.closePalette).toHaveBeenCalledWith(false);
    }
  }
});

it.each(['admission refused', 'save rejected'] as const)('keeps a property deletion retryable when %s', async (outcome) => {
  const { command, commands, hook, props, sheet, cell } = setup();
  const bound = { ...sheet, modelId: 'model', modelColumnBindings: { amount: cell.cell.columnId } };
  const model = { id: 'model', name: 'Model', columns: [{ id: 'amount', name: 'Amount', kind: 'manual' as const, type: 'float' as const }] };
  props.sheet = bound;
  props.workbook = { ...props.workbook, documents: { [bound.id]: bound }, dataModels: { model } };
  props.selection = { mode: 'cells', anchor: cell, extent: cell };
  const restore = vi.fn(() => true);
  props.restoreSelection = restore;
  const saved = deferred();
  commands.replaceModelDeclaration.mockReturnValue(outcome === 'admission refused'
    ? { result: { ok: false, reason: 'pending-model-transition' } }
    : { result: { ok: true }, completion: saved.promise });
  hook.rerender();
  act(() => command('delete-column').run());
  render(<>{hook.result.current.panel?.content}</>);
  fireEvent.click(screen.getByRole('button', { name: 'Delete property' }));
  expect(commands.replaceModelDeclaration).toHaveBeenCalledExactlyOnceWith({ ...model, columns: [] }, undefined);
  if (outcome === 'save rejected') await act(async () => saved.reject(new Error('offline')));
  expect(await screen.findByRole('alert')).toHaveTextContent(outcome === 'admission refused' ? 'pending-model-transition' : 'save failed');
  expect(screen.getByRole('button', { name: 'Delete property' })).toBeEnabled();
  expect(restore).toHaveBeenCalledExactlyOnceWith(props.selection);
  expect(props.onColumnDeleted).not.toHaveBeenCalled();
  expect(props.closePalette).not.toHaveBeenCalled();
});

it.each(['still owned', 'selection changed'] as const)('only restores the old row after persistence rejects while %s', async (ownership) => {
  const { command, commands, props, sheet, cell, hook } = setup(2);
  const selected = { mode: 'cells' as const, anchor: cell, extent: cell };
  props.selection = selected;
  const restore = vi.fn(() => true);
  props.restoreSelection = restore;
  const save = deferred();
  commands.deleteRow.mockReturnValue({ result: { ok: true }, completion: save.promise });
  hook.rerender();
  act(() => command('delete-row').run());
  expect(commands.deleteRow).toHaveBeenCalledExactlyOnceWith(sheet.id, cell.cell.rowId, undefined);
  if (ownership === 'selection changed') {
    const next = { ...cell, cell: { ...cell.cell, columnId: sheet.content.columns[1] } };
    props.activeCell = next;
    props.selection = { mode: 'cells', anchor: next, extent: next };
    hook.rerender();
  }

  await act(async () => save.reject(new Error('save failed')));
  expect(props.onFeedback).toHaveBeenCalledExactlyOnceWith('The command could not be saved.');
  expect(props.onRowDeleted).not.toHaveBeenCalled();
  if (ownership === 'still owned') expect(restore).toHaveBeenCalledExactlyOnceWith(selected);
  else expect(restore).not.toHaveBeenCalled();
});

it.each(['row', 'column'] as const)('refuses model %s batches without bypassing the existing single-item command', (axis) => {
  const { commands, hook, props, sheet, cell } = setup(2);
  const second = { ...cell, cell: { rowId: 'second-row', columnId: sheet.content.columns[1]! } };
  const document = { ...sheet, modelId: 'model', content: { ...sheet.content, rows: [...sheet.content.rows, second.cell.rowId] },
    modelColumnBindings: { amount: cell.cell.columnId, note: second.cell.columnId } };
  const model = { id: 'model', name: 'Model', columns: [
    { id: 'amount', name: 'Amount', kind: 'manual' as const, type: 'float' as const },
    { id: 'note', name: 'Note', kind: 'manual' as const, type: 'string' as const },
  ] };
  props.sheet = document;
  props.workbook = { ...props.workbook, documents: { [document.id]: document }, dataModels: { model } };
  const deleteAxes = vi.fn();
  props.commands = { ...props.commands, currentWorkbook: () => props.workbook, deleteAxes };
  const mode = axis === 'row' ? 'rows' : 'columns';
  const ids = document.content[mode];
  props.selection = { mode, anchor: cell, extent: second, members: ids };
  hook.rerender();

  const target = { kind: axis, axisId: ids[0]! };
  const batch = hook.result.current.axisMenuDeletion(document, { ...target, deleteIds: ids });
  expect(batch.unavailable).toMatch(/at a time on model sheets/);
  const palette = hook.result.current.commands.find(({ id }) => id === `delete-${axis}`)!;
  expect(palette.unavailable).toBe(batch.unavailable);
  act(() => palette.run());

  act(() => batch.run());
  expect(deleteAxes).not.toHaveBeenCalled();
  expect(commands.deleteRow).not.toHaveBeenCalled();
  expect(commands.deleteColumn).not.toHaveBeenCalled();

  props.selection = { mode, anchor: cell, extent: cell, members: [target.axisId] };
  hook.rerender();
  const single = hook.result.current.axisMenuDeletion(document, target);
  expect(single.unavailable).toBeUndefined();
  commands.deleteRow.mockReturnValue({ result: { ok: true }, completion: Promise.resolve({ ok: true }) });
  act(() => single.run());
  if (axis === 'row') expect(commands.deleteRow).toHaveBeenCalledExactlyOnceWith(sheet.id, target.axisId, undefined);
  else {
    expect(hook.result.current.panel?.title).toBe('Delete property');
    expect(commands.replaceModelDeclaration).not.toHaveBeenCalled();
  }
  expect(deleteAxes).not.toHaveBeenCalled();
});

it('does not apply an open batch menu after the queued selection changes', () => {
  const { hook, props, sheet, cell } = setup(2);
  const [first, second] = sheet.content.columns;
  const extent = { ...cell, cell: { ...cell.cell, columnId: second! } };
  props.selection = { mode: 'columns', anchor: cell, extent, members: [first!, second!] };
  const readQueuedSelection = vi.fn(() => props.selection);
  props.selectionSettlement = { queuedSelection: readQueuedSelection, beginSelectionSettlement: vi.fn(),
    ownsSelectionSettlement: vi.fn(), cancelSelectionSettlement: vi.fn(), reconcileSelectionPublication: vi.fn() };
  const deleteAxes = vi.fn();
  props.commands = { ...props.commands, deleteAxes };
  hook.rerender();

  const menu = hook.result.current.axisMenuDeletion(sheet, { kind: 'column', axisId: first!, deleteIds: [first!, second!] });
  expect(menu.unavailable).toBeUndefined();
  readQueuedSelection.mockReturnValue({ mode: 'columns', anchor: cell, extent: cell, members: [first!] });
  act(() => menu.run());
  expect(props.onFeedback).toHaveBeenCalledWith('Selection changed. Reopen the menu.');
  expect(deleteAxes).not.toHaveBeenCalled();
});

it.each(['row', 'column'] as const)('uses the same selected %s batch for palette and header deletion', async (axis) => {
  const { hook, props, sheet, cell } = setup(2);
  const document = { ...sheet, content: { ...sheet.content, rows: [...sheet.content.rows, 'second-row'] } };
  const mode = axis === 'row' ? 'rows' : 'columns';
  const ids = document.content[mode];
  const extent = { ...cell, cell: { rowId: document.content.rows[1]!, columnId: document.content.columns[1]! } };
  props.selection = { mode, anchor: cell, extent, members: ids };
  props.sheet = document;
  props.workbook = { ...props.workbook, documents: { [document.id]: document } };
  const deleteAxes = vi.fn().mockReturnValue({ result: { ok: true }, completion: Promise.resolve({ ok: true }) });
  props.commands = { ...props.commands, deleteAxes };
  hook.rerender();

  const palette = hook.result.current.commands.find(({ id }) => id === `delete-${axis}`)!;
  const menu = hook.result.current.axisMenuDeletion(document, { kind: axis, axisId: ids[0]!, deleteIds: ids });
  expect(palette.label).toBe(menu.label);
  expect(palette.unavailable).toBeUndefined();
  await act(async () => palette.run());
  await act(async () => menu.run());
  expect(deleteAxes.mock.calls).toEqual([[sheet.id, axis, ids, undefined], [sheet.id, axis, ids, undefined]]);
});
