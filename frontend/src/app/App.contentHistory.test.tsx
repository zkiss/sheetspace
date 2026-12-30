import { activateCellEditor } from '@test-support/appScreen';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@test-support/testApp';
import { smallSheetDocument, workbookWithLegacyFormulaFixtures } from '@test-support/workbookFactories';

afterEach(() => {
  vi.useRealTimers();
});

describe('content history application integration', () => {
  it('routes workbook history around editor-local undo and preserves selection while showing formula displays', () => {
    const sheet = smallSheetDocument({
      id: 'inputs',
      name: 'Inputs',
      cells: { A1: '=1+1' },
    });
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const a1 = within(frame).getByRole('cell', { name: 'Inputs A1 cell' });
    fireEvent.keyDown(a1, { key: 'z', ctrlKey: true });
    expect(a1).toHaveTextContent('2');

    activateCellEditor(a1);
    const editor = screen.getByRole('textbox', { name: 'Inputs A1 editor' });
    fireEvent.change(editor, { target: { value: '=3+4' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    const a2 = within(frame).getByRole('cell', { name: 'Inputs A2 empty cell' });
    expect(a1).toHaveTextContent('7');
    expect(a2).toHaveAttribute('data-active-cell', 'true');
    fireEvent.keyDown(a2, { key: 'z', ctrlKey: true });
    expect(a1).toHaveTextContent('2');
    expect(a1).toHaveAttribute('data-history-feedback', 'true');
    expect(a1).toHaveAttribute('data-history-before', '7');
    expect(a1).toHaveClass('sheet-grid-cell-history', 'sheet-grid-history-top', 'sheet-grid-history-bottom', 'sheet-grid-history-left', 'sheet-grid-history-right');
    const pulse = a1.querySelector('.sheet-grid-history-highlight');
    expect(a1).not.toHaveAttribute('data-navigation-highlight');
    expect(a1).not.toHaveAttribute('aria-selected');
    expect(a2).toHaveAttribute('data-active-cell', 'true');
    fireEvent.keyDown(a2, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(a1).toHaveTextContent('7');
    expect(a1.querySelector('.sheet-grid-history-highlight')).not.toBe(pulse);
    expect(a1).toHaveClass('sheet-grid-cell-history', 'sheet-grid-history-top', 'sheet-grid-history-bottom', 'sheet-grid-history-left', 'sheet-grid-history-right');
    activateCellEditor(a2);
    const draft = screen.getByRole('textbox', { name: 'Inputs A2 editor' });
    fireEvent.change(draft, { target: { value: 'draft' } });
    fireEvent.keyDown(draft, { key: 'z', ctrlKey: true });
    expect(draft).toHaveValue('draft');
    expect(a1).toHaveTextContent('7');

    fireEvent.keyDown(draft, { key: 'Escape' });
    fireEvent.keyDown(a2, { key: 'z', ctrlKey: true });
    expect(a1).toHaveTextContent('2');
    expect(a2).toHaveAttribute('data-active-cell', 'true');
  });

  it('expires feedback and clears it immediately when a new edit supersedes the transition', () => {
    vi.useFakeTimers();
    const base = smallSheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '0.25' } });
    const sheet = { ...base, presentation: { ...base.presentation, formatOverrides: { rows: {}, cells: {}, columns: { [base.content.columns[0]!]: { numberFormat: { kind: 'percent' as const, precision: 0 } } } } } };
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const a1 = within(frame).getByRole('cell', { name: 'Inputs A1 cell' });
    const b1 = within(frame).getByRole('cell', { name: 'Inputs B1 empty cell' });

    replaceCell(a1, '0.75');
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(a1).toHaveAttribute('data-history-feedback', 'true');
    expect(a1).toHaveAttribute('data-history-before', '75%');
    replaceCell(b1, 'next');
    expect(a1).not.toHaveAttribute('data-history-feedback');

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(b1).toHaveAttribute('data-history-feedback', 'true');
    act(() => vi.advanceTimersByTime(1_200));
    expect(b1).not.toHaveAttribute('data-history-feedback');
  });
});

function replaceCell(cell: HTMLElement, value: string) {
  activateCellEditor(cell);
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value } });
  fireEvent.keyDown(editor, { key: 'Enter' });
}

it('previews a formula draft without changing saved values or history, then commits normally', () => {
  const sheet = smallSheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '2', B1: '=@A[1]*3', C1: '=@B[1]+1' } });
  render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} />);
  const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
  const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
  expect(cell('B1')).toHaveTextContent('6');
  expect(cell('C1')).toHaveTextContent('7');
  activateCellEditor(cell('B1'));
  let editor = screen.getByRole('textbox', { name: 'Inputs B1 editor' });
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('6');
  fireEvent.change(editor, { target: { value: '=@A[1]*5' } });
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('10');
  expect(cell('C1')).toHaveTextContent('7');
  fireEvent.change(editor, { target: { value: '=@A[1]*' } });
  expect(screen.getByRole('textbox', { name: 'Value' })).not.toHaveValue('10');
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(cell('B1')).toHaveTextContent('6');
  expect(cell('C1')).toHaveTextContent('7');
  fireEvent.keyDown(cell('B1'), { key: 'z', ctrlKey: true });
  expect(cell('B1')).toHaveTextContent('6');
  activateCellEditor(cell('B1'));
  editor = screen.getByRole('textbox', { name: 'Inputs B1 editor' });
  expect(editor).toHaveValue('=@A[1]*3');
  fireEvent.change(editor, { target: { value: '=@A[1]*5' } });
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(cell('B1')).toHaveTextContent('10');
  expect(cell('C1')).toHaveTextContent('11');
  fireEvent.keyDown(cell('B1'), { key: 'z', ctrlKey: true });
  expect(cell('B1')).toHaveTextContent('6');
  expect(cell('C1')).toHaveTextContent('7');
});
