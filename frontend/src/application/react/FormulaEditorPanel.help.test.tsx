import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FormulaEditorPanel } from './FormulaEditorPanel';
import type { CustomFunction } from '@workbook/core/model';

const resolver = { currentSheetId: 'sheet', sheetByQualifier: () => undefined, coordinateAt: () => undefined, addressOf: () => undefined };
const functions: CustomFunction[] = [{ name: 'DoubleIt', parameters: [{ name: 'amount', type: 'int' }], body: '=@amount*2' }];

function setup(initial: string) {
  const cancel = vi.fn();
  const commit = vi.fn();
  function Editor() {
    const [raw, setRaw] = useState(initial);
    return <FormulaEditorPanel ariaLabel="Formula" autoFocus cellMode="light" raw={raw} resolver={resolver} sheetNames={[]} customFunctions={functions} onApply={vi.fn()} onCancel={cancel} onCommitAndNavigate={commit} onRawChange={setRaw} />;
  }
  render(<Editor />);
  return { input: screen.getByLabelText('Formula') as HTMLTextAreaElement, cancel, commit };
}

describe('contextual function help', () => {
  it.each(['call', 'suggestion'])('scrolls %s help with the keyboard without changing the editor', (kind) => {
    const { input, cancel, commit } = setup(kind === 'call' ? '=COUNTIF(' : '=COUNTIF');
    input.setSelectionRange(input.value.length, input.value.length);
    fireEvent.select(input);
    if (kind === 'suggestion') {
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
    }
    const popover = document.querySelector<HTMLDivElement>(kind === 'call' ? '.formula-editor-help-popover' : '.formula-editor-completion-popover')!;
    Object.defineProperty(popover, 'clientHeight', { value: 100 });
    const value = input.value;
    const caret = input.selectionStart;
    expect(screen.getByText(/Alt\+PageUp \/ Alt\+PageDown scroll help/)).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'PageDown', altKey: true });
    expect(popover.scrollTop).toBe(80);
    fireEvent.keyDown(input, { key: 'PageUp', altKey: true });
    expect(popover.scrollTop).toBe(0);
    expect(input).toHaveValue(value);
    expect(input.selectionStart).toBe(caret);
    expect(input).toHaveFocus();
    expect(cancel).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('browses custom completions without mutation and accepts only the name', () => {
    const { input } = setup('=Do');
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    const option = screen.getByRole('option', { name: 'DoubleIt' });
    fireEvent.mouseEnter(option);
    expect(option).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('No description available.')).toBeInTheDocument();
    expect(input).toHaveValue('=Do');
    expect(input).toHaveFocus();
    fireEvent.mouseDown(option);
    expect(input).toHaveValue('=DoubleIt');
  });

  it('tracks arguments and nested calls, dismisses and reopens without losing focus', () => {
    const { input, cancel, commit } = setup('=IF(TRUE, SUM(1, 2), 3)');
    input.setSelectionRange(16, 16);
    fireEvent.select(input);
    expect(document.querySelector('.formula-function-help')).toHaveTextContent('SUM');
    expect(document.querySelector('[aria-current="true"]')).toHaveTextContent('value');
    input.setSelectionRange(22, 22);
    fireEvent.select(input);
    expect(screen.getByRole('status')).toHaveTextContent('IF');
    expect(document.querySelector('[aria-current="true"]')).toHaveTextContent('if_false');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.querySelector('.formula-function-help')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'F1', shiftKey: true });
    expect(screen.getByRole('status')).toHaveTextContent('IF');
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(22);
    expect(cancel).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('returns to call help after closing completions', () => {
    const { input } = setup('=IF(TRUE, SU');
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(screen.getByRole('listbox')).getByRole('option', { name: 'SUM' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByText('IF')).toBeInTheDocument();
  });

  it('transitions from name-only keyboard acceptance to custom call help', () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return 1; });
    const { input, commit } = setup('=Do');
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => { for (const frame of frames.splice(0)) frame(0); });
    expect(input).toHaveValue('=DoubleIt');
    expect(input).toHaveFocus();
    expect(commit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '=DoubleIt(' } });
    expect(screen.getByRole('status')).toHaveTextContent('amount');
    raf.mockRestore();
  });

  it.each(['light', 'heavy'] as const)('dismisses help before cancellation in %s mode', (mode) => {
    const cancel = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Formula" autoFocus cellMode={mode} raw="=SUM(" resolver={resolver} sheetNames={[]} onApply={vi.fn()} onCancel={cancel} onCommitAndNavigate={vi.fn()} onRawChange={vi.fn()} />);
    const input = screen.getByLabelText('Formula') as HTMLTextAreaElement;
    input.setSelectionRange(5, 5);
    fireEvent.select(input);
    expect(screen.getByRole('status')).toHaveTextContent('SUM');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(cancel).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
  });

  it.each([['=@Bu', 'Budget'], ['=@Re', 'Revenue']])('clears function help when browsing %s references', (draft, label) => {
    function Editor() {
      const [raw, setRaw] = useState('=SU');
      return <FormulaEditorPanel ariaLabel="Formula" autoFocus raw={raw} resolver={resolver} sheetNames={['Budget']} propertyNames={['Revenue']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<Editor />);
    const input = screen.getByLabelText('Formula');
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(document.querySelector('.formula-function-help')).toHaveTextContent('SUM');
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent(label);
    expect(document.querySelector('.formula-function-help')).not.toBeInTheDocument();
  });

  it('updates call help after programmatic indentation changes the caret', () => {
    function Editor() {
      const [raw, setRaw] = useState('=SUM(\n1, 2)');
      return <FormulaEditorPanel ariaLabel="Formula" autoFocus cellMode="heavy" raw={raw} resolver={resolver} sheetNames={[]} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<Editor />);
    const input = screen.getByLabelText('Formula') as HTMLTextAreaElement;
    input.setSelectionRange(9, 9);
    fireEvent.select(input);
    expect(screen.getByRole('status')).toHaveTextContent('SUM');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input).toHaveValue('=SUM(\n  1, 2)');
    expect(input).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('SUM');
    expect(document.querySelector('[aria-current="true"]')).toHaveTextContent('value');
  });

  it('preserves light navigation while call help is visible', () => {
    const { input, commit, cancel } = setup('=SUM(1)');
    input.setSelectionRange(6, 6);
    fireEvent.select(input);
    expect(screen.getByRole('status')).toHaveTextContent('SUM');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(commit).toHaveBeenCalledWith({ key: 'Enter', shift: false });
    expect(cancel).not.toHaveBeenCalled();
  });
});
