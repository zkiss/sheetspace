import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FormulaReferenceResolver } from '@workbook/formula/reference';
import { FormulaEditorPanel } from './FormulaEditorPanel';

const resolver: FormulaReferenceResolver = {
  currentSheetId: 'sheet',
  sheetByQualifier: () => undefined,
  coordinateAt: () => undefined,
  addressOf: () => undefined,
};

function Editor({ onApply = vi.fn(), onCancel = vi.fn(), onParentKeyDown = vi.fn() }: {
  onApply?: () => void; onCancel?: () => void; onParentKeyDown?: () => void;
}) {
  const [raw, setRaw] = useState('=1');
  return <div onKeyDown={onParentKeyDown}><FormulaEditorPanel ariaLabel="Test formula" onApply={onApply} onCancel={onCancel} onRawChange={setRaw} propertyNames={[]} raw={raw} resolver={resolver} sheetNames={[]} /></div>;
}

describe('FormulaEditorPanel', () => {
  it('keeps formula mode free of pickers and disables temporal controls when read only', () => {
    const change = vi.fn();
    const { rerender } = render(<FormulaEditorPanel ariaLabel="Cell" raw="=1" resolver={resolver} sheetNames={[]} cellMode="light" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={change} />);
    expect(screen.queryByLabelText('Choose date')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Choose date and time')).not.toBeInTheDocument();
    rerender(<FormulaEditorPanel ariaLabel="Cell" raw="2024-02-29" resolver={resolver} sheetNames={[]} cellMode="light" readOnly onApply={vi.fn()} onCancel={vi.fn()} onRawChange={change} />);
    expect(screen.queryByRole('combobox', { name: 'Input type' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Choose date')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Clear value' })).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it('shows a read-only preview for formulas in both cell editor modes', () => {
    const onRawChange = vi.fn();
    const onApply = vi.fn();
    const props = { ariaLabel: 'Cell', resolver, sheetNames: [], onApply, onCancel: vi.fn(), onRawChange };
    const { rerender } = render(<FormulaEditorPanel {...props} raw="=1" cellMode="light" formulaPreview="1" autoFocus />);
    const input = screen.getByRole('textbox', { name: 'Cell' });
    const preview = screen.getByRole('textbox', { name: 'Value' });
    expect(input).toHaveFocus();
    expect(preview).toHaveValue('1');
    expect(preview).toHaveAttribute('readonly');
    fireEvent.keyDown(preview, { key: 'Enter' });
    expect(onApply).not.toHaveBeenCalled();
    rerender(<FormulaEditorPanel {...props} raw="=SUM(" cellMode="light" formulaPreview="#PARSE!" />);
    expect(preview).toHaveValue('#PARSE!');
    rerender(<FormulaEditorPanel {...props} raw="12" cellMode="light" formulaPreview="stale" />);
    expect(screen.queryByRole('textbox', { name: 'Value' })).not.toBeInTheDocument();
    rerender(<FormulaEditorPanel {...props} raw="=1" cellMode="heavy" formulaPreview="1" />);
    expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('1');
  });

  it.each([
    ['2024-02-29', 'Choose date', 'date', '2024-03-01', '2024-03-01'],
    ['2024-02-29 12:34', 'Choose date and time', 'datetime-local', '2024-03-01T13:45', '2024-03-01 13:45'],
  ])('keeps the %s picker off the full editor layout and changes only the draft', (raw, label, type, selection, expected) => {
    const change = vi.fn();
    const apply = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Cell" raw={raw} resolver={resolver} sheetNames={[]} cellMode="heavy" onApply={apply} onCancel={vi.fn()} onRawChange={change} />);
    const picker = screen.getByLabelText(label);
    expect(picker).toHaveAttribute('type', type);
    expect(picker).toHaveAttribute('tabindex', '-1');
    expect(picker).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByText(label)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear value' })).not.toBeInTheDocument();
    fireEvent.change(picker, { target: { value: selection } });
    expect(change).toHaveBeenCalledWith(expected);
    expect(apply).not.toHaveBeenCalled();
  });

  it('preserves precise datetime text when the full-editor picker is emptied', () => {
    const change = vi.fn();
    const raw = '2024-02-29 12:34:00.123456789';
    render(<FormulaEditorPanel ariaLabel="Cell" raw={raw} resolver={resolver} sheetNames={[]} cellMode="heavy" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={change} />);
    expect(screen.queryByText('Exact value is in the text above.')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Choose date and time'), { target: { value: '' } });
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Cell' })).toHaveValue(raw);
    fireEvent.change(screen.getByRole('textbox', { name: 'Cell' }), { target: { value: '' } });
    expect(change).toHaveBeenCalledExactlyOnceWith('');
  });

  it.each(['readOnly', 'disabled'] as const)('prevents the full-editor picker opening when %s', (restriction) => {
    const change = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Cell" raw="2024-02-29" resolver={resolver} sheetNames={[]} cellMode="heavy" {...{ [restriction]: true }} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={change} />);
    const picker = screen.getByLabelText('Choose date');
    expect(picker).toBeDisabled();
    const showPicker = vi.fn();
    Object.defineProperty(picker, 'showPicker', { value: showPicker });
    const highlight = screen.getByText('2024-02-29', { selector: 'span' });
    vi.spyOn(highlight, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 20)] as unknown as DOMRectList);
    fireEvent.click(screen.getByRole('textbox', { name: 'Cell' }), { clientX: 10, clientY: 10 });
    expect(showPicker).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it('returns focus from formula preview on Escape without applying or losing the draft', () => {
    const apply = vi.fn();
    const change = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Cell" raw="=1+2" resolver={resolver} sheetNames={[]} cellMode="heavy" formulaPreview="3" onApply={apply} onCancel={vi.fn()} onRawChange={change} />);
    const preview = screen.getByRole('textbox', { name: 'Value' });
    preview.focus();
    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(screen.getByRole('textbox', { name: 'Cell' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Cell' })).toHaveValue('=1+2');
    expect(apply).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it.each(['light', 'heavy'] as const)('opens the %s editor picker from the highlighted date, not from empty input space', (cellMode) => {
    render(<FormulaEditorPanel ariaLabel="Cell" raw="2024-02-29" resolver={resolver} sheetNames={[]} cellMode={cellMode} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Cell' });
    const highlight = screen.getByText('2024-02-29', { selector: 'span' });
    const picker = screen.getByLabelText('Choose date') as HTMLInputElement;
    expect(picker).toHaveAttribute('tabindex', '-1');
    expect(picker).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button', { name: 'Clear value' })).not.toBeInTheDocument();
    const showPicker = vi.fn();
    Object.defineProperty(picker, 'showPicker', { value: showPicker });
    vi.spyOn(highlight, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 20)] as unknown as DOMRectList);
    fireEvent.click(input, { clientX: 105, clientY: 10 });
    expect(showPicker).not.toHaveBeenCalled();
    fireEvent.click(input, { clientX: 10, clientY: 10 });
    expect(showPicker).toHaveBeenCalledOnce();
  });

  it('ignores incomplete native picker changes and allows clearing by typing', () => {
    const change = vi.fn();
    const exact = '2024-02-29 12:34:00.123456789';
    render(<FormulaEditorPanel ariaLabel="Cell" raw={exact} resolver={resolver} sheetNames={[]} cellMode="light" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={change} />);
    const picker = screen.getByLabelText('Choose date and time');
    fireEvent.change(picker, { target: { value: '2024-02-29T12:' } });
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Cell' })).toHaveValue(exact);
    fireEvent.change(screen.getByRole('textbox', { name: 'Cell' }), { target: { value: '' } });
    expect(change).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledWith('');
  });

  it('does not treat an emptied native segment as an intentional clear', () => {
    const change = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Cell" raw="2024-02-29" resolver={resolver} sheetNames={[]} cellMode="light" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={change} />);
    fireEvent.change(screen.getByLabelText('Choose date'), { target: { value: '' } });
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Cell' })).toHaveValue('2024-02-29');
  });

  it.each(['=@Revenue[1]', '=123'])('does not open completion before an existing operand in %s', (raw) => {
    const onRawChange = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Occupied formula" raw={raw} resolver={resolver} sheetNames={[]} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={onRawChange} />);
    const input = screen.getByRole('textbox', { name: 'Occupied formula' }) as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(1, 1);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue(raw);
    expect(input.selectionStart).toBe(1);
    expect(onRawChange).not.toHaveBeenCalled();
  });

  it.each(['=', '=@Budget!Revenue'])('does not complete before the formula marker in %s', (raw) => {
    const onRawChange = vi.fn();
    render(<FormulaEditorPanel ariaLabel="Marker formula" raw={raw} resolver={resolver} sheetNames={['Budget']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={onRawChange} />);
    const input = screen.getByRole('textbox', { name: 'Marker formula' }) as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(0, 0);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue(raw);
    expect(onRawChange).not.toHaveBeenCalled();
    expect(input.selectionStart).toBe(0);
  });
  it('keeps rich-editor commands inside the panel while preserving multiline indentation', () => {
    const parent = vi.fn();
    const apply = vi.fn();
    render(<Editor onApply={apply} onParentKeyDown={parent} />);
    const input = screen.getByLabelText('Test formula');

    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input).toHaveValue('  =1');
    expect(parent).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(input).toHaveValue('=1');
    expect(parent).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(apply).toHaveBeenCalledOnce();
    expect(parent).not.toHaveBeenCalled();
  });

  it('uses Escape for the panel command without leaking to a containing dialog', () => {
    const parent = vi.fn();
    const cancel = vi.fn();
    render(<Editor onCancel={cancel} onParentKeyDown={parent} />);

    fireEvent.keyDown(screen.getByLabelText('Test formula'), { key: 'Escape', ctrlKey: true });
    expect(cancel).toHaveBeenCalledOnce();
    expect(parent).not.toHaveBeenCalled();
  });

  it('cancels on Escape after input with no visible completion', () => {
    const cancel = vi.fn();
    render(<Editor onCancel={cancel} />);
    const input = screen.getByLabelText('Test formula');

    fireEvent.change(input, { target: { value: '=1' } });
    fireEvent.keyDown(input, { key: 'Escape', ctrlKey: true });

    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(['plain', 'ctrl', 'meta'])('heavy Escape with completion open handles %s modifier', (modifier) => {
    const cancel = vi.fn();
    render(<Editor onCancel={cancel} />);
    const input = screen.getByLabelText('Test formula');
    fireEvent.change(input, { target: { value: '=SU' } });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape', ctrlKey: modifier === 'ctrl', metaKey: modifier === 'meta' });
    if (modifier === 'plain') {
      expect(cancel).not.toHaveBeenCalled();
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    } else if (modifier === 'ctrl') {
      expect(cancel).toHaveBeenCalledOnce();
    } else {
      expect(cancel).not.toHaveBeenCalled();
    }
  });

  it('focuses an explicitly opened editor without showing a reference value tooltip', () => {
    const valueResolver: FormulaReferenceResolver = { ...resolver, coordinateAt: () => ({ columnId: 'column', rowId: 'row' }) };
    render(<FormulaEditorPanel ariaLabel="Hover formula" autoFocus onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} raw="=@A[1]" referenceValues={() => ({ kind: 'number', value: 42 })} resolver={valueResolver} sheetNames={[]} />);

    expect(screen.getByLabelText('Hover formula')).toHaveFocus();
    fireEvent.mouseEnter(screen.getByText('@A[1]'));
    expect(screen.queryByText('42')).not.toBeInTheDocument();
  });

  it('renders distinct token classes for functions, literals, operators, and references', () => {
    const tokenResolver: FormulaReferenceResolver = { ...resolver, coordinateAt: () => ({ columnId: 'column', rowId: 'row' }) };
    render(<FormulaEditorPanel ariaLabel="Syntax formula" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} raw="=SUM(@A[1], 2) + 3" resolver={tokenResolver} sheetNames={[]} />);

    expect(document.querySelector('.formula-syntax-token-function')).toHaveTextContent('SUM');
    expect(document.querySelector('.formula-syntax-token-literal')).toHaveTextContent('2');
    expect(document.querySelector('.formula-syntax-token-operator')).toHaveTextContent('+');
    expect(document.querySelector('.formula-syntax-token-reference')).toHaveTextContent('@A[1]');
  });

  it('uses deterministic distinct colours for resolved reference targets', () => {
    const tokenResolver: FormulaReferenceResolver = { ...resolver, coordinateAt: (_sheet, address) => ({ columnId: `column-${address.columnIndex}`, rowId: `row-${address.rowIndex}` }) };
    render(<FormulaEditorPanel ariaLabel="Reference colours" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} raw="=@A[1] + @B[1]" resolver={tokenResolver} sheetNames={[]} />);

    const references = document.querySelectorAll<HTMLElement>('.formula-syntax-token-reference');
    expect(references).toHaveLength(2);
    expect(references[0]!.style.color).not.toBe('');
    expect(references[0]!.style.color).not.toBe(references[1]!.style.color);
  });

  it('renders repeated cells and opposite range diagonals in matching colours', () => {
    const tokenResolver: FormulaReferenceResolver = { ...resolver, coordinateAt: (_sheet, address) => ({ columnId: `column-${address.columnIndex}`, rowId: `row-${address.rowIndex}` }) };
    render(<FormulaEditorPanel ariaLabel="Repeated references" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} raw="=@A[1]+@A[1]+@A[1]:B[2]+@B[1]:A[2]" resolver={tokenResolver} sheetNames={[]} />);

    const references = document.querySelectorAll<HTMLElement>('.formula-syntax-token-reference');
    expect(references).toHaveLength(4);
    expect(references[0]!.style.color).not.toBe('');
    expect(references[0]!.style.color).toBe(references[1]!.style.color);
    expect(references[2]!.style.color).toBe(references[3]!.style.color);
    expect(references[0]!.style.color).not.toBe(references[2]!.style.color);
  });

  it('disables formatting for an incomplete formula draft', () => {
    render(<FormulaEditorPanel ariaLabel="Incomplete formula" onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} raw="=SUM(" resolver={resolver} sheetNames={[]} />);

    expect(screen.getByRole('button', { name: 'Format' })).toBeDisabled();
  });

  it('offers the selected sheet’s columns after completing its name', async () => {
    const sheetResolver: FormulaReferenceResolver = { ...resolver, sheetByQualifier: (name) => name === 'Budget@2026!' ? 'budget' : undefined, namedColumnNames: (id) => id === 'budget' ? ['Revenue', 'Cost'] : [] };
    function SheetEditor() {
      const [raw, setRaw] = useState('=@Bu');
      return <FormulaEditorPanel ariaLabel="Sheet formula" raw={raw} resolver={sheetResolver} sheetNames={['Budget@2026!']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<SheetEditor />);
    const input = screen.getByRole('textbox', { name: 'Sheet formula' });
    if (!(input instanceof HTMLTextAreaElement)) throw new Error('Expected a formula textarea');
    input.focus();
    input.setSelectionRange(4, 4);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Budget@2026!' }));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Revenue' })).toBeInTheDocument());
    expect(input).toHaveValue("=@'Budget@2026!'!");
    expect(screen.getByRole('option', { name: 'Cost' })).toBeInTheDocument();
  });

  it.each(['!', ' ! ', ' ! $'])('chains sheet completion across an existing %s separator', async (separator) => {
    const sheetResolver: FormulaReferenceResolver = { ...resolver, sheetByQualifier: (name) => name === 'Budget' ? 'target' : undefined, namedColumnNames: (id) => id === 'target' ? ['Revenue', 'Cost'] : ['Decoy'] };
    function SheetEditor() {
      const [raw, setRaw] = useState(`=@Bu${separator}Revenue[1]`);
      return <FormulaEditorPanel ariaLabel="Chained formula" raw={raw} resolver={sheetResolver} sheetNames={['Budget']} propertyNames={['Decoy']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<SheetEditor />);
    const input = screen.getByRole('textbox', { name: 'Chained formula' }) as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(4, 4);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Budget' }));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Cost' })).toBeInTheDocument());
    expect(screen.queryByRole('option', { name: 'Decoy' })).not.toBeInTheDocument();
    expect(input).toHaveValue(`=@Budget${separator}Revenue[1]`);
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(`=@Budget${separator}`.length);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Cost' }));
    await waitFor(() => expect(input).toHaveValue(`=@Budget${separator}Cost[1]`));
    expect(input).toHaveFocus();
    await waitFor(() => expect(input.selectionStart).toBe(`=@Budget${separator}Cost`.length));
  });

  it('inserts a qualified quoted column over the full partial name', () => {
    const sheetResolver: FormulaReferenceResolver = { ...resolver, sheetByQualifier: (name) => name === 'Sales@2026' ? 'budget' : undefined, namedColumnNames: (id) => id === 'budget' ? ['Sales@total'] : ['Sales@decoy'] };
    function SheetEditor() {
      const [raw, setRaw] = useState("=@'Sales@2026'!'Sales@t");
      return <FormulaEditorPanel ariaLabel="Sheet formula" raw={raw} resolver={sheetResolver} propertyNames={['Sales@decoy']} sheetNames={['Sales@2026']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<SheetEditor />);
    const input = screen.getByRole('textbox', { name: 'Sheet formula' });
    if (!(input instanceof HTMLTextAreaElement)) throw new Error('Expected a formula textarea');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.queryByRole('option', { name: 'Sales@decoy' })).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Sales@total' }));

    expect(input).toHaveValue("=@'Sales@2026'!'Sales@total'");
    expect(input).toHaveFocus();
  });

  it.each([
    { initial: `=@'Sales"2026'!'Sales"t`, label: 'Sales"total', expected: `=@'Sales"2026'!'Sales"total'` },
    { initial: '=@Revenue-SU', label: 'SUM', expected: '=@Revenue-SUM' },
  ])('completes quoted names and subtraction in the editor', async ({ initial, label, expected }) => {
    const sheetResolver: FormulaReferenceResolver = { ...resolver, sheetByQualifier: (name) => name === 'Sales"2026' ? 'target' : undefined, namedColumnNames: (id) => id === 'target' ? ['Sales"total'] : ['Decoy'] };
    function SheetEditor() {
      const [raw, setRaw] = useState(initial);
      return <FormulaEditorPanel ariaLabel="Completion formula" raw={raw} resolver={sheetResolver} sheetNames={[]} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<SheetEditor />);
    const input = screen.getByRole('textbox', { name: 'Completion formula' }) as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(initial.length, initial.length);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.mouseDown(screen.getByRole('option', { name: label }));
    await waitFor(() => expect(input).toHaveValue(expected));
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(expected.length);
  });

  it('does not open completion inside a row selector', () => {
    render(<FormulaEditorPanel ariaLabel="Row formula" raw="=@Revenue[1]" resolver={resolver} sheetNames={['Revenue']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Row formula' }) as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(10, 10);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue('=@Revenue[1]');
  });

  it('inserts an anchored property instead of a colliding sheet', async () => {
    function AnchoredEditor() {
      const [raw, setRaw] = useState('=@$Bu');
      return <FormulaEditorPanel ariaLabel="Anchored formula" raw={raw} resolver={resolver} sheetNames={['Budget']} propertyNames={['Budget']} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={setRaw} />;
    }
    render(<AnchoredEditor />);
    const input = screen.getByRole('textbox', { name: 'Anchored formula' }) as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(5, 5);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.getAllByRole('option', { name: 'Budget' })).toHaveLength(1);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Budget' }));
    await waitFor(() => expect(input).toHaveValue('=@$Budget'));
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(9);
  });
});

it('formats the current draft without applying it and retains the editor focus', () => {
  const onApply = vi.fn();
  render(<Editor onApply={onApply} />);
  const input = screen.getByRole('textbox', { name: 'Test formula' });
  input.focus();
  fireEvent.change(input, { target: { value: '=1+2*3' } });
  const format = screen.getByRole('button', { name: 'Format' });

  expect(format).toBeEnabled();
  expect(fireEvent.mouseDown(format)).toBe(false);
  fireEvent.click(format);
  expect(input).toHaveValue('=1 + 2 * 3');
  expect(input).toHaveFocus();
  expect(onApply).not.toHaveBeenCalled();
});
