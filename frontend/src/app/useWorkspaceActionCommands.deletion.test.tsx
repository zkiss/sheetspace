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
    ? expect.stringContaining('pending-model-transition') : 'The command could not be saved.');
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
