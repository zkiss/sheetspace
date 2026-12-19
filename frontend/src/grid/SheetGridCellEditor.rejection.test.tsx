import { FormulaEditorPanel } from '@application/react/FormulaEditorPanel';
import { StrictMode, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellTargetAt } from './cellInteraction';
import { SheetGridCellEditor } from './SheetGridCellEditor';
import { useCellEditing } from './useCellEditing';
import { useWorkbookController } from '@application/react/useWorkbookController';
import { cellRawContent } from '@workbook/read/queries';

it('retains and retries a shared cell draft rejected during a model transition', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs' });
  const workbook = workbookWithSheets([sheet]);
  const updateCellContent = vi.fn().mockReturnValueOnce({ ok: false, reason: 'pending-model-transition' }).mockReturnValueOnce({ ok: true, changed: true });
  const commands = { updateCellContent, writeCells: vi.fn() };
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const editing = useCellEditing({ commands, workbook });
    return <><button ref={anchor} onClick={() => editing.startEditingCell(cellTargetAt(sheet, 'A1')!)}>Edit</button>
      {editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
      }} />}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText('Edit'));
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: '=draft' } });
  fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  expect(updateCellContent).toHaveBeenCalledWith('inputs', 'A1', '=draft');
  expect(screen.getByRole('textbox')).toHaveValue('=draft');
  fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  expect(updateCellContent).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('retains invalid date input and commits the corrected draft', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs' });
  const workbook = workbookWithSheets([sheet]);
  const updateCellContent = vi.fn().mockReturnValueOnce({ ok: false, reason: 'invalid-input', message: 'Enter a valid date as YYYY-MM-DD.' }).mockReturnValueOnce({ ok: true, changed: true });
  const commands = { updateCellContent, writeCells: vi.fn() };
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const editing = useCellEditing({ commands, workbook });
    return <><button ref={anchor} onClick={() => editing.startEditingCell(cellTargetAt(sheet, 'A1')!)}>Edit</button>
      {editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
      }} />}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText('Edit'));
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: '2026-02-30' } });
  expect(editor).toHaveValue('2026-02-30');
  expect(updateCellContent).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(updateCellContent).toHaveBeenCalledWith('inputs', 'A1', '2026-02-30');
  expect(editor).toHaveAttribute('aria-invalid', 'true');
  expect(editor).toHaveAccessibleDescription('Enter a valid date as YYYY-MM-DD.');
  fireEvent.change(editor, { target: { value: '2026-02-28' } });
  expect(editor).not.toHaveAttribute('aria-invalid');
  fireEvent.keyDown(editor, { key: 'Tab' });
  expect(updateCellContent).toHaveBeenLastCalledWith('inputs', 'A1', '2026-02-28');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('infers a date after removing quotes and accepts changes from the picker', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '"2024-02-29"' } });
  const workbook = workbookWithSheets([sheet]);
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const controller = useWorkbookController({ initialWorkbook: workbook });
    const editing = useCellEditing({ commands: controller.commands, workbook: controller.workbook });
    const currentSheet = controller.workbook.documents.inputs;
    return <><button ref={anchor} onClick={() => editing.startEditingCell(cellTargetAt(currentSheet, 'A1')!)}>Edit</button>
      <output data-testid="raw">{cellRawContent(currentSheet, 'A1')}</output>
      {editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
      }} />}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText('Edit'));
  expect(screen.queryByRole('combobox', { name: 'Input type' })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox')).toHaveValue('"2024-02-29"');
  expect(screen.queryByLabelText('Choose date')).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '2024-02-29' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(screen.getByTestId('raw')).toHaveTextContent('@date:2024-02-29');
  fireEvent.click(screen.getByText('Edit'));
  expect(screen.getByRole('textbox')).toHaveValue('2024-02-29');
  const picker = screen.getByLabelText('Choose date');
  fireEvent.blur(screen.getByRole('textbox'), { relatedTarget: picker });
  fireEvent.change(picker, { target: { value: '2025-03-01' } });
  expect(screen.getByRole('textbox')).toHaveValue('2025-03-01');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(screen.getByTestId('raw')).toHaveTextContent('@date:2025-03-01');
});

it('preserves a precise datetime through picker mounting, focus, and cancel', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '@datetime:2024-02-29 12:34:00.123456789' } });
  const workbook = workbookWithSheets([sheet]);
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const controller = useWorkbookController({ initialWorkbook: workbook });
    const editing = useCellEditing({ commands: controller.commands, workbook: controller.workbook });
    const currentSheet = controller.workbook.documents.inputs;
    return <><button ref={anchor} onClick={() => editing.startEditingCell(cellTargetAt(currentSheet, 'A1')!)}>Edit</button>
      <output data-testid="raw">{cellRawContent(currentSheet, 'A1')}</output>
      {editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
      }} />}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText('Edit'));
  const editor = screen.getByRole('textbox');
  const picker = screen.getByLabelText('Choose date and time');
  expect(editor).toHaveValue('2024-02-29 12:34:00.123456789');
  expect(picker).toHaveValue('');
  expect(screen.queryByText('Exact value is in the text above.')).not.toBeInTheDocument();
  fireEvent.blur(editor, { relatedTarget: picker });
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(screen.getByTestId('raw')).toHaveTextContent('@datetime:2024-02-29 12:34:00.123456789');
  fireEvent.click(screen.getByText('Edit'));
  expect(screen.getByRole('textbox')).toHaveValue('2024-02-29 12:34:00.123456789');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
  expect(screen.getByRole('textbox')).toHaveValue('');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(screen.getByTestId('raw')).toHaveTextContent('@datetime:2024-02-29 12:34:00.123456789');
});

it('keeps picker keyboard actions from committing a datetime draft', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs' });
  const workbook = workbookWithSheets([sheet]);
  const updateCellContent = vi.fn().mockReturnValue({ ok: true, changed: true });
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const editing = useCellEditing({ commands: { updateCellContent, writeCells: vi.fn() }, workbook });
    return <><button ref={anchor} onClick={() => editing.startEditingCell(cellTargetAt(sheet, 'A1')!)}>Edit</button>
      {editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
      }} />}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText('Edit'));
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: '2024-02-30 12:' } });
  expect(screen.queryByLabelText('Choose date and time')).not.toBeInTheDocument();
  fireEvent.change(editor, { target: { value: '2024-02-29T12:30' } });
  const picker = screen.getByLabelText('Choose date and time');
  fireEvent.blur(editor, { relatedTarget: picker });
  fireEvent.keyDown(picker, { key: 'Enter' });
  fireEvent.keyDown(picker, { key: 'Tab' });
  expect(updateCellContent).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { value: '2024-02-29T13:30' } });
  expect(editor).toHaveValue('2024-02-29 13:30');
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(updateCellContent).toHaveBeenCalledWith('inputs', 'A1', '2024-02-29 13:30');
});

it('survives Strict Mode ref replay and suspends the live draft on real removal', async () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: 'saved' } });
  const workbook = workbookWithSheets([sheet]);
  const suspend = vi.fn();
  const commands = { updateCellContent: vi.fn(), writeCells: vi.fn() };
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const [visible, setVisible] = useState(true);
    const editing = useCellEditing({ commands, workbook });
    return <><button ref={anchor} onClick={() => { setVisible(true); editing.startEditingCell(cellTargetAt(sheet, 'A1')!); }}>Edit</button>
      <button onClick={() => setVisible(false)}>Remove editor</button>
      {visible && editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
        suspend: (session) => { suspend(session); editing.suspendActiveEdit(session); },
      }} />}</>;
  }
  render(<StrictMode><Harness /></StrictMode>);
  fireEvent.click(screen.getByText('Edit'));
  await act(async () => { await Promise.resolve(); });
  const editor = screen.getByRole('textbox');
  expect(editor).toHaveFocus();
  expect(suspend).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: 'unsaved draft' } });
  (editor as HTMLTextAreaElement).setSelectionRange(2, 6);
  fireEvent.click(screen.getByText('Remove editor'));
  await act(async () => { await Promise.resolve(); });
  expect(suspend).toHaveBeenCalledOnce();
  expect(suspend.mock.calls[0][0]).toMatchObject({ draft: 'unsaved draft', selection: { start: 2, end: 6 } });
  fireEvent.click(screen.getByText('Edit'));
  expect(screen.getByRole('textbox')).toHaveValue('unsaved draft');
  expect(screen.getByRole('textbox')).toHaveFocus();
  expect(screen.getByRole('textbox')).toHaveProperty('selectionStart', 2);
  expect(screen.getByRole('textbox')).toHaveProperty('selectionEnd', 6);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  fireEvent.click(screen.getByText('Edit'));
  expect(screen.getByRole('textbox')).toHaveValue('saved');
  expect(commands.updateCellContent).not.toHaveBeenCalled();
});

it('keeps the live formula preview when switching to the full editor without saving', () => {
  const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: '=1' } });
  const workbook = workbookWithSheets([sheet]);
  const updateCellContent = vi.fn().mockReturnValue({ ok: true, changed: true });
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const editing = useCellEditing({ commands: { updateCellContent, writeCells: vi.fn() }, workbook });
    return <><button ref={anchor} onClick={() => editing.startEditingCell(cellTargetAt(sheet, 'A1')!)}>Edit</button>
      {editing.editingCell && <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs" editingCell={editing.editingCell} interaction={{
        FormulaEditor: FormulaEditorPanel, cancel: editing.cancelActiveEdit, commit: editing.commitActiveEdit,
        commitAndNavigate: editing.commitEditAndNavigate, updateValue: editing.updateEditingCellValue,
        formulaContext: { resolver: { currentSheetId: 'inputs', sheetByQualifier: () => undefined, coordinateAt: () => undefined, addressOf: () => undefined }, sheetNames: [], formulaPreview: editing.editingCell.draft === '=2' ? '2' : '1' },
      }} />}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText('Edit'));
  const editor = screen.getByRole('textbox', { name: 'Inputs A1 editor' });
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('1');
  fireEvent.keyDown(editor, { key: 'F2' });
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('1');
  fireEvent.change(editor, { target: { value: '=2' } });
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('2');
  expect(updateCellContent).not.toHaveBeenCalled();
});
