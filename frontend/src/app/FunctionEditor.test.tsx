import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { prepareFunctionBody } from '@workbook/formula/formulaPreparation';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { FunctionEditor } from './FunctionEditor';

describe('FunctionEditor', () => {
  it('offers workbook function help in the body editor', () => {
    render(<FunctionEditor functions={[{ name: 'DoubleIt', parameters: [{ name: 'amount', type: 'int' }], body: '=@amount*2' }]} onCancel={vi.fn()} onSave={vi.fn()} />);
    const body = screen.getByLabelText('Formula body');
    fireEvent.focus(body);
    fireEvent.change(body, { target: { value: '=DoubleIt(' } });
    expect(screen.getByRole('status')).toHaveTextContent('amount');
    expect(screen.getByRole('status')).toHaveTextContent('int');
  });
  it('edits and reorders typed parameters and saves malformed body text', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, value: {} });
    render(<FunctionEditor functions={[]} onCancel={vi.fn()} onSave={save} />);
    fireEvent.change(screen.getByLabelText('Function name'), { target: { value: 'fibonacci' } });
    fireEvent.click(screen.getByText('+ Add parameter'));
    fireEvent.change(screen.getByLabelText('Parameter 1 name'), { target: { value: 'a' } });
    fireEvent.click(screen.getByText('+ Add parameter'));
    fireEvent.change(screen.getByLabelText('Parameter 2 name'), { target: { value: 'b' } });
    fireEvent.change(screen.getByLabelText('Parameter 2 type'), { target: { value: 'float' } });
    fireEvent.click(screen.getByLabelText('Move parameter 2 up'));
    fireEvent.change(screen.getByLabelText('Formula body'), { target: { value: '=SUM(' } });
    expect(screen.getByText(/malformed/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ name: 'fibonacci', parameters: [{ name: 'b', type: 'float' }, { name: 'a', type: 'int' }], body: '=SUM(' }, undefined));
  });

  it('retains rejected drafts and reports metadata and save failures', async () => {
    const save = vi.fn().mockResolvedValue({ ok: false, reason: 'persistence-failed' });
    render(<FunctionEditor functions={[]} onCancel={vi.fn()} onSave={save} />);
    fireEvent.change(screen.getByLabelText('Function name'), { target: { value: 'SUM' } });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.getByRole('alert')).toHaveTextContent('built-in');
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Function name'), { target: { value: 'total' } });
    fireEvent.click(screen.getByText('+ Add parameter'));
    fireEvent.click(screen.getByLabelText('Remove parameter 1'));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not be saved'));
    expect(screen.getByLabelText('Function name')).toHaveValue('total');
  });

  it.each([
    { name: '1invalid', parameters: [] as string[], message: 'valid function name' },
    { name: 'EXISTING', parameters: [] as string[], message: 'already exists' },
    { name: 'valid', parameters: ['1invalid'], message: 'valid parameter name' },
    { name: 'valid', parameters: ['arg', 'ARG'], message: 'Parameter names must be unique' },
  ])('reports invalid metadata and retains the draft: $message', ({ name, parameters, message }) => {
    const save = vi.fn();
    render(<FunctionEditor functions={[{ name: 'existing', parameters: [], body: '=1' }]} onCancel={vi.fn()} onSave={save} />);
    fireEvent.change(screen.getByLabelText('Function name'), { target: { value: name } });
    parameters.forEach((parameter, index) => {
      fireEvent.click(screen.getByText('+ Add parameter'));
      fireEvent.change(screen.getByLabelText(`Parameter ${index + 1} name`), { target: { value: parameter } });
    });
    fireEvent.change(screen.getByLabelText('Formula body'), { target: { value: '=42' } });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('Function name')).toHaveValue(name);
    expect(screen.getByLabelText('Formula body')).toHaveValue('=42');
    parameters.forEach((parameter, index) => expect(screen.getByLabelText(`Parameter ${index + 1} name`)).toHaveValue(parameter));
    expect(save).not.toHaveBeenCalled();
  });

  it('submits the draft with the keyboard shortcut', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, value: {} });
    render(<FunctionEditor functions={[]} onCancel={vi.fn()} onSave={save} />);
    fireEvent.change(screen.getByLabelText('Function name'), { target: { value: 'value' } });
    fireEvent.change(screen.getByLabelText('Formula body'), { target: { value: '=42' } });
    fireEvent.keyDown(screen.getByLabelText('Formula body'), { key: 'Enter', ctrlKey: true });
    expect(save).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Function name'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(save).toHaveBeenCalledWith({ name: 'value', parameters: [], body: '=42' }, undefined));
  });
});

it('moves focus from a light formula editor without saving the function', () => {
  const save = vi.fn();
  render(<FunctionEditor functions={[]} onCancel={vi.fn()} onSave={save} />);
  const body = screen.getByLabelText('Formula body');
  fireEvent.change(body, { target: { value: '=42' } });
  body.focus();
  expect(fireEvent.keyDown(body, { key: 'Tab', shiftKey: true })).toBe(false);
  expect(screen.getByRole('button', { name: 'Expand editor' })).toHaveFocus();
  body.focus();
  expect(fireEvent.keyDown(body, { key: 'Enter' })).toBe(false);
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(body).toHaveValue('=42');
  expect(save).not.toHaveBeenCalled();
});

it('edits the projected function body rather than exposing stable IDs to the user', async () => {
  const sheet = sheetDocument({ id: 'target', name: 'Before', rowCount: 1, columnCount: 1 });
  const source = workbookWithSheets([sheet]);
  const fn = { name: 'value', parameters: [], body: prepareFunctionBody('=@Before!A[1]', source, []) };
  const workbook = { ...source, documents: { target: { ...sheet, name: 'After' } } };
  const save = vi.fn().mockResolvedValue({ ok: true, value: {} });
  render(<FunctionEditor initial={fn} functions={[fn]} workbook={workbook} onCancel={vi.fn()} onSave={save} />);
  expect(screen.getByLabelText('Formula body')).toHaveValue('=@After!A[1]');
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ name: 'value', parameters: [], body: '=@After!A[1]' }, 'value'));
});
