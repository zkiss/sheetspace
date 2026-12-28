import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { commitCellRawContent } from '@workbook/mutations/operations';
import { shiftAxis } from '@workbook/mutations/reorderAxis';
import { cellTargetAt } from './cellInteraction';
import { useCellEditing } from './useCellEditing';

describe('sheet activation memory', () => {
  it('reopens the saved formula at the new row number after discarding an edit', () => {
    const inputs = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '10', A2: '20' } });
    const outputs = sheetDocument({ id: 'outputs', name: 'Outputs' });
    const workbook = commitCellRawContent(workbookWithSheets([inputs, outputs]), 'outputs', 'A1', '=@Inputs!A[1]');
    const commands = { updateCellContent: vi.fn(), writeCells: vi.fn() };
    const target = cellTargetAt(outputs, 'A1')!;
    const { result, rerender } = renderHook(({ workbook }) => useCellEditing({ commands, workbook }), { initialProps: { workbook } });
    act(() => result.current.startEditingCell(target));
    expect(result.current.editingCell?.draft).toBe('=@Inputs!A[1]');
    act(() => result.current.updateEditingCellValue('=@Inputs!A[1]+1'));
    const closedSession = result.current.editingCell!;
    act(() => {
      result.current.discardActiveEdit(closedSession);
      result.current.activateSheet('inputs');
      result.current.commitActiveEdit(closedSession);
    });

    const moved = shiftAxis(workbook, 'inputs', 'row', [inputs.content.rows[1]!], -1);
    expect(moved.status).toBe('changed');
    rerender({ workbook: moved.workbook });
    act(() => result.current.startEditingCell(target));

    expect(result.current.editingCell?.draft).toBe('=@Inputs!A[2]');
    act(() => result.current.commitActiveEdit());
    expect(commands.updateCellContent).not.toHaveBeenCalled();
  });

  it('looks up a remembered destination without changing the current selection', () => {
    const inputs = sheetDocument({ id: 'inputs', name: 'Inputs' });
    const outputs = sheetDocument({ id: 'outputs', name: 'Outputs' });
    const commands = { updateCellContent: vi.fn(), writeCells: vi.fn() };
    const workbook = workbookWithSheets([inputs, outputs]);
    const { result } = renderHook(() => useCellEditing({ workbook, commands }));
    const source = cellTargetAt(inputs, 'A1')!;
    const destination = cellTargetAt(outputs, 'B2')!;
    act(() => result.current.selectCell(destination));
    act(() => result.current.selectCell(source));
    expect(result.current.sheetSelectionTarget('outputs')).toEqual(destination);
    expect(result.current.activeCell).toEqual(source);
    expect(result.current.sheetSelectionTarget('missing')).toBeUndefined();
  });
  it('cancels an open draft when a live model change makes its column calculated', () => {
    const sheet = sheetDocument({ id: 'inputs', name: 'Inputs' });
    const commands = { updateCellContent: vi.fn(), writeCells: vi.fn() };
    const target = cellTargetAt(sheet, 'B1')!;
    const { result, rerender } = renderHook(({ workbook }) => useCellEditing({ commands, workbook }), {
      initialProps: { workbook: workbookWithSheets([sheet]) },
    });

    act(() => result.current.startEditingCell(target, 'draft'));
    const boundSheet = { ...sheet, modelId: 'model', modelColumnBindings: { property: target.cell.columnId } };
    rerender({ workbook: {
      ...workbookWithSheets([boundSheet]),
      dataModels: { model: { id: 'model', name: 'Model', columns: [{ id: 'property', name: 'Result', kind: 'calculated', type: 'float', formula: '=1' }] } },
    } });

    expect(result.current.editingCell).toBeNull();
    expect(commands.updateCellContent).not.toHaveBeenCalled();
  });

  it('discards the edit when switching sheets and opens the saved value on return', () => {
    const inputs = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { B2: 'saved' } });
    const outputs = sheetDocument({ id: 'outputs', name: 'Outputs' });
    const workbook = workbookWithSheets([inputs, outputs]);
    const commands = { updateCellContent: vi.fn(), writeCells: vi.fn() };
    const { result } = renderHook(() => useCellEditing({ workbook, commands }));
    const b2 = cellTargetAt(inputs, 'B2')!;
    const c3 = cellTargetAt(outputs, 'C3')!;
    act(() => result.current.startEditingCell(b2, 'draft'));
    act(() => result.current.activateSheet('outputs'));
    expect(commands.updateCellContent).not.toHaveBeenCalled();
    act(() => result.current.selectCell(c3));
    act(() => result.current.clearSelection());
    act(() => result.current.activateSheet('inputs'));
    expect(result.current.activeCell).toEqual(b2);
    act(() => result.current.startEditingCell(b2));
    expect(result.current.editingCell?.draft).toBe('saved');
    act(() => result.current.activateSheet('outputs', false));
    expect(result.current.activeCell).toEqual(c3);
    expect(result.current.keyboardFocusRequest).toBeNull();
  });

  it('preserves an active directional range and falls back when remembered identities are removed', () => {
    const sheet = sheetDocument({ id: 'inputs', name: 'Inputs' });
    const commands = { updateCellContent: vi.fn(), writeCells: vi.fn() };
    const { result, rerender } = renderHook(({ workbook }) => useCellEditing({ workbook, commands }), {
      initialProps: { workbook: workbookWithSheets([sheet]) },
    });
    const b2 = cellTargetAt(sheet, 'B2')!;
    const a1 = cellTargetAt(sheet, 'A1')!;
    act(() => result.current.selectCell(b2));
    act(() => result.current.extendSelection(a1));
    act(() => result.current.activateSheet('inputs'));
    expect(result.current.selectionRange).toEqual({ mode: 'cells', anchor: b2, extent: a1 });
    act(() => result.current.selectCell(b2));
    rerender({ workbook: workbookWithSheets([{ ...sheet, content: { ...sheet.content, rows: sheet.content.rows.slice(0, 1), columns: sheet.content.columns.slice(0, 1) } }]) });
    act(() => result.current.activateSheet('inputs'));
    expect(result.current.activeCell).toEqual(a1);
    expect(result.current.keyboardFocusRequest?.target).toEqual(a1);
  });
});
