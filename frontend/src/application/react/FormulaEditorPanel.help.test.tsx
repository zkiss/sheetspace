import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
    expect(screen.getByRole('status')).toHaveTextContent('SUM');
    expect(document.querySelector('[aria-current="true"]')).toHaveTextContent('value');
    input.setSelectionRange(22, 22);
    fireEvent.select(input);
    expect(screen.getByRole('status')).toHaveTextContent('IF');
    expect(document.querySelector('[aria-current="true"]')).toHaveTextContent('if_false');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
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
});
