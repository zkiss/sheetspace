import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { formattingWorkspaceProps } from '@test-support/formattingWorkspace';
import { smallSheetDocument, workbookWithLegacyFormulaFixtures } from '@test-support/workbookFactories';
import { cellTargetAt } from '@grid/cellInteraction';
import type { DataModel } from '@workbook/core/model';
import { Workspace } from './Workspace';

function fixture(raw: string) {
  const inputs = smallSheetDocument({ id: 'inputs', name: 'Inputs', rowCount: 3, columnCount: 3 });
  const outputs = smallSheetDocument({ id: 'outputs', name: 'Outputs', rowCount: 3, columnCount: 3, cells: { A1: raw } });
  const model: DataModel = {
    id: 'budget', name: 'Budget', columns: [
      { id: 'income', name: 'Income', kind: 'manual', type: 'float' },
      { id: 'expense', name: 'Expense', kind: 'manual', type: 'float' },
    ],
  };
  const bound = { ...inputs, modelId: model.id, modelColumnBindings: { income: inputs.content.columns[0]!, expense: inputs.content.columns[1]! } };
  const activeCell = cellTargetAt(outputs, 'A1')!;
  const selection = { mode: 'cells' as const, anchor: activeCell, extent: activeCell };
  const onOpenDataModels = vi.fn();
  const workbook = { ...workbookWithLegacyFormulaFixtures([bound, outputs]), dataModels: { [model.id]: model } };
  const props = { ...formattingWorkspaceProps(outputs, selection), workbook, onOpenDataModels };
  return { props };
}

function command(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  const palette = screen.getByRole('dialog', { name: 'Command palette' });
  fireEvent.click(within(palette).getByRole('button', { name }));
  return palette;
}

it('offers the declarations for two referenced properties but not an ordinary referenced cell', () => {
  const { props } = fixture('=@inputs!A[1]+@inputs!B[1]+@inputs!C[1]');
  render(<Workspace {...props} />);
  command(/^Go to property definition\b/);
  expect(screen.getByRole('button', { name: 'Go to property definition: Income' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /Go to property definition: C/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go to property definition: Expense' }));
  expect(props.onOpenDataModels).toHaveBeenCalledExactlyOnceWith('budget', 'expense', expect.any(Function));
  expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
});

it('opens the sole referenced property directly and returns focus to the palette invoker', () => {
  const { props } = fixture('=@inputs!B[1]+@inputs!C[1]');
  render(<Workspace {...props} />);
  const invoker = screen.getByRole('button', { name: 'Command palette' });
  invoker.focus();
  command(/^Go to property definition\b/);
  expect(props.onOpenDataModels).toHaveBeenCalledExactlyOnceWith('budget', 'expense', expect.any(Function));
  invoker.blur();
  props.onOpenDataModels.mock.calls[0]![2]();
  expect(invoker).toHaveFocus();
});

it('selects the inclusively bounded cells of the active sheet from the command palette', () => {
  const { props } = fixture('=@inputs!A[1]');
  render(<Workspace {...props} />);
  command(/^Select all cells\b/);
  const outputs = props.workbook.documents.outputs!;
  expect(props.onSelectCell).toHaveBeenCalledExactlyOnceWith(cellTargetAt(outputs, 'A1'));
  expect(props.onExtendSelection).toHaveBeenCalledExactlyOnceWith(cellTargetAt(outputs, 'C3'));
});

it('cancels a stale draft before removing its own sheet via the palette', () => {
  const { props } = fixture('=@inputs!A[1]');
  render(<Workspace {...props} editingCell={{ target: props.activeCell!, draft: '=7', sessionId: 1 }} />);
  command(/^Delete sheet\b/);
  expect(props.onCancelEdit).toHaveBeenCalledOnce();
  expect(props.commands.deleteSheet).toHaveBeenCalledExactlyOnceWith('outputs');
  expect(props.onCommitEdit).not.toHaveBeenCalled();
});

it('returns focus to the cell that opened a property definition by its shortcut', () => {
  const { props } = fixture('=@inputs!B[1]+@inputs!C[1]');
  render(<Workspace {...props} />);
  const source = screen.getByRole('cell', { name: 'Outputs A1 cell' });
  source.focus();
  fireEvent.keyDown(source, { altKey: true, shiftKey: true, key: 'd', code: 'KeyD' });
  expect(props.onOpenDataModels).toHaveBeenCalledExactlyOnceWith('budget', 'expense', expect.any(Function));
  source.blur();
  props.onOpenDataModels.mock.calls[0][2]();
  expect(source).toHaveFocus();
});
