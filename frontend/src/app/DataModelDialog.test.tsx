import { FormulaEditorPanel } from '@application/react/FormulaEditorPanel';
import { testRect } from '@test-support/domGeometry';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DataModel } from '@workbook/core/model';
import type { LifecycleReceipt } from '@infrastructure/persistence/workbookApi';
import { autosaveClient, deferred } from '@test-support/apiClients';
import { DataModelDialog } from './DataModelDialog';
import { App } from './App';
import { SheetGridCellEditor } from '@grid/SheetGridCellEditor';
import { smallSheetDocument, workbookWithSheets } from '@test-support/workbookFactories';

const savedModel: DataModel = {
  id: 'invoice', name: 'Invoice', columns: [
    { id: 'amount', name: 'Amount', kind: 'manual', type: 'float' },
    { id: 'tax', name: 'Tax', kind: 'calculated', type: 'float', formula: '=@Amount[1]*0.2' },
  ],
};

function setup(models: readonly DataModel[] = [], onSave = vi.fn().mockReturnValue({ ok: true, value: {} })) {
  const onCancel = vi.fn();
  render(<DataModelDialog models={models} onCancel={onCancel} onSave={onSave} />);
  return { onCancel, onSave };
}

describe('DataModelDialog', () => {
  it('passes workbook functions to calculated property help', () => {
    const workbook = { ...workbookWithSheets([smallSheetDocument({ id: 'inputs', name: 'Inputs' })]), functions: [{ name: 'DoubleIt', parameters: [{ name: 'amount', type: 'int' as const }], body: '=@amount*2' }] };
    render(<DataModelDialog models={[savedModel]} workbook={workbook} onCancel={vi.fn()} onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: /@Amount/ }));
    const formula = screen.getByLabelText('Property 2 formula');
    fireEvent.focus(formula);
    fireEvent.change(formula, { target: { value: '=DoubleIt(' } });
    expect(screen.getByRole('status')).toHaveTextContent('amount');
    expect(screen.getByRole('status')).toHaveTextContent('int');
  });
  it('shows its empty state and creates ordered manual and calculated properties with inferred types', async () => {
    const { onSave } = setup();
    expect(screen.getByText('No data models yet. Create one to define reusable sheet properties.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Order' } });
    fireEvent.change(within(form).getByLabelText('Property 1 name'), { target: { value: 'Total' } });
    fireEvent.change(within(form).getByLabelText('Property 1 type'), { target: { value: 'function' } });
    fireEvent.change(within(form).getByLabelText('Property 1 formula'), { target: { value: '=1+2' } });
    fireEvent.keyDown(within(form).getByLabelText('Property 1 formula'), { key: 'Enter' });
    fireEvent.click(within(form).getByRole('button', { name: 'Add property' }));
    fireEvent.change(within(form).getByLabelText('Property 2 name'), { target: { value: 'Paid' } });
    fireEvent.change(within(form).getByLabelText('Property 2 type'), { target: { value: 'boolean' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ name: 'Order', columns: [
      { name: 'Total', kind: 'calculated', type: 'int', formula: '=1+2' },
      { name: 'Paid', kind: 'manual', type: 'boolean' },
    ] });
  });

  it('toggles the inline formula editor without replacing its input or hiding the dialog', () => {
    setup([savedModel]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit data model' });
    fireEvent.click(within(form).getByRole('button', { name: /@Amount/ }));
    const input = within(form).getByLabelText('Property 2 formula') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '=123' } });
    input.setSelectionRange(2, 2);
    fireEvent.keyDown(input, { key: 'F2' });
    expect(within(form).getByLabelText('Property 2 formula')).toBe(input);
    expect(input).toHaveValue('=123');
    expect(input.selectionStart).toBe(2);
    expect(screen.getByRole('dialog', { name: 'Data models' })).toBeVisible();
  });

  it('keeps IDs on rename and reorder but allocates a fresh ID after removal and addition', async () => {
    const { onSave } = setup([savedModel]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit data model' });
    fireEvent.change(within(form).getByLabelText('Property 2 name'), { target: { value: 'VAT' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Move property 2 up' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].columns.map((column: DataModel['columns'][number]) => column.id)).toEqual(['tax', 'amount']);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const edit = screen.getByRole('form', { name: 'Edit data model' });
    fireEvent.click(within(edit).getByRole('button', { name: 'Remove property 1' }));
    fireEvent.click(within(edit).getByRole('button', { name: 'Add property' }));
    fireEvent.change(within(edit).getByLabelText('Property 2 name'), { target: { value: 'Tax' } });
    expect(screen.getByText(/New replacement properties start empty/)).toBeInTheDocument();
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1][0].columns[1].id).not.toBe('tax');
  });

  it('keeps a calculated-property formula local until Apply and restores its accepted model draft on Cancel', () => {
    setup([savedModel]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit data model' });
    fireEvent.click(within(form).getByRole('button', { name: /@Amount/ }));
    let formula = within(form).getByLabelText('Property 2 formula');

    fireEvent.change(formula, { target: { value: '=9' } });
    fireEvent.keyDown(formula, { key: 'Escape', ctrlKey: true });
    expect(within(form).getByRole('button', { name: /@Amount/ })).toBeInTheDocument();

    fireEvent.click(within(form).getByRole('button', { name: /@Amount/ }));
    formula = within(form).getByLabelText('Property 2 formula');
    fireEvent.change(formula, { target: { value: '=9' } });
    fireEvent.keyDown(formula, { key: 'Enter' });
    expect(within(form).getByRole('button', { name: /=9/ })).toBeInTheDocument();
  });

  it('highlights qualified workbook references without a hover tooltip in model editing', () => {
    const inputs = smallSheetDocument({ id: 'inputs', name: 'Inputs' });
    const workbook = workbookWithSheets([inputs]);
    const model: DataModel = { ...savedModel, columns: [
      savedModel.columns[0]!,
      { id: 'tax', name: 'Tax', kind: 'calculated', type: 'float', formula: '=@Inputs!A[1]' },
    ] };
    render(<DataModelDialog formulaResults={{ inputs: { A1: { kind: 'number', value: 42, display: '42' } } }} models={[model]} onCancel={vi.fn()} onSave={vi.fn()} workbook={workbook} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: /@Inputs!A/ }));
    fireEvent.mouseEnter(screen.getByText('@Inputs!A[1]'));
    expect(screen.queryByText('42')).not.toBeInTheDocument();
    expect(screen.queryByText('Reference error: #REF!')).not.toBeInTheDocument();
  });

  it('retains an asynchronous failed-save draft and reports the failure for retry', async () => {
    const pending = deferred<{ ok: false; reason: 'persistence-failed' }>();
    const { onSave } = setup([], vi.fn().mockReturnValue(pending.promise));
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Retry me' } });
    fireEvent.change(within(form).getByLabelText('Property 1 name'), { target: { value: 'Input' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByRole('status')).toHaveTextContent('Saving model…');
    await pending.resolve({ ok: false, reason: 'persistence-failed' });
    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('Review the draft and try again'));
    expect(within(form).getByLabelText('Model name')).toHaveValue('Retry me');
    expect(within(form).getByLabelText('Property 1 name')).toHaveValue('Input');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('freezes a submitting draft until failure permits an intentional retry or cancellation', async () => {
    const failedSave = deferred<{ ok: false; reason: 'persistence-failed' }>();
    const successfulSave = deferred<{ ok: true; value: object }>();
    const { onCancel, onSave } = setup([], vi.fn()
      .mockReturnValueOnce(failedSave.promise)
      .mockReturnValueOnce(successfulSave.promise));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    await user.type(within(form).getByLabelText('Model name'), 'Frozen');
    await user.type(within(form).getByLabelText('Property 1 name'), 'Input');
    await user.click(within(form).getByRole('button', { name: 'Add property' }));
    await user.type(within(form).getByLabelText('Property 2 name'), 'Later input');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    expect(within(form).getByLabelText('Model name')).toBeDisabled();
    expect(within(form).getByRole('button', { name: 'Add property' })).toBeDisabled();
    expect(within(form).getByRole('button', { name: 'Remove property 1' })).toBeDisabled();
    expect(within(form).getByRole('button', { name: 'Move property 1 down' })).toBeDisabled();
    await user.keyboard('{Escape}{Escape}');
    await user.type(within(form).getByLabelText('Model name'), ' changed');
    await user.click(within(form).getByRole('button', { name: 'Add property' }));
    await user.click(within(form).getByRole('button', { name: 'Remove property 1' }));
    await user.click(within(form).getByRole('button', { name: 'Move property 1 down' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(onCancel).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledOnce();
    expect(within(form).getByLabelText('Model name')).toHaveValue('Frozen');
    expect(within(form).getByLabelText('Property 1 name')).toHaveValue('Input');
    expect(within(form).getByLabelText('Property 2 name')).toHaveValue('Later input');

    await failedSave.resolve({ ok: false, reason: 'persistence-failed' });
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(within(form).getByLabelText('Model name')).toHaveValue('Frozen');
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Create model' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create model' }));
    const successfulForm = screen.getByRole('form', { name: 'Create data model' });
    await user.type(within(successfulForm).getByLabelText('Model name'), 'Saved');
    await user.type(within(successfulForm).getByLabelText('Property 1 name'), 'Input');
    await user.click(within(successfulForm).getByRole('button', { name: 'Save' }));
    await successfulSave.resolve({ ok: true, value: {} });
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Create data model' })).not.toBeInTheDocument());
  });

  it('keeps Tab and Shift+Tab in the pending dialog when mutation controls are disabled', async () => {
    const pending = deferred<{ ok: false; reason: 'persistence-failed' }>();
    const onSave = vi.fn().mockReturnValue(pending.promise);
    const onBackgroundActivate = vi.fn();
    const user = userEvent.setup();
    render(<><button onClick={onBackgroundActivate} type="button">New sheet</button><DataModelDialog models={[]} onCancel={vi.fn()} onSave={onSave} /></>);
    await user.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    await user.type(within(form).getByLabelText('Model name'), 'Pending');
    await user.type(within(form).getByLabelText('Property 1 name'), 'Input');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    const status = within(form).getByRole('status');
    await waitFor(() => expect(status).toHaveFocus());
    await user.tab();
    expect(status).toHaveFocus();
    await user.tab({ shift: true });
    expect(status).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onBackgroundActivate).not.toHaveBeenCalled();

    await pending.resolve({ ok: false, reason: 'persistence-failed' });
  });

  it('closes the App modal after a deferred model submission succeeds', async () => {
    const persisted = deferred<LifecycleReceipt>();
    const apiClient = autosaveClient({ admitModelLifecycle: vi.fn().mockImplementation(() => persisted.promise) });
    render(<App apiClient={apiClient} initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Data models' }));
    await user.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    await user.type(within(form).getByLabelText('Model name'), 'Deferred success');
    await user.type(within(form).getByLabelText('Property 1 name'), 'Input');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiClient.admitModelLifecycle).toHaveBeenCalledOnce());

    const [operationId, , workbook] = vi.mocked(apiClient.admitModelLifecycle!).mock.calls[0]!;
    persisted.resolve({ operationId, transitionId: 'dd36b1da-89af-4d7d-b81e-17a9c426f6e4', alreadyCommitted: false, workbook });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Data models' })).not.toBeInTheDocument());
  });

  it('shows immediate validation and command failures without discarding the draft', async () => {
    setup([], vi.fn()
      .mockReturnValueOnce({ ok: false, reason: 'invalid-model' })
      .mockReturnValueOnce({ ok: false, reason: 'duplicate-model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('Enter a model name'));
    expect(within(form).getByLabelText('Model name')).toHaveValue('');
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Duplicate' } });
    fireEvent.change(within(form).getByLabelText('Property 1 name'), { target: { value: 'Value' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('This model already exists.'));
    expect(within(form).getByLabelText('Model name')).toHaveValue('Duplicate');
    expect(within(form).getByLabelText('Property 1 name')).toHaveValue('Value');
  });

  it('offers an in-dialog retry for a failed ordinary-save prerequisite without discarding the draft', async () => {
    const retry = vi.fn();
    const onSave = vi.fn().mockReturnValue({ ok: false, reason: 'blocked-persistence-prerequisite' });
    render(<DataModelDialog models={[]} onCancel={vi.fn()} onRetryFailedSaves={retry} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Retry me' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('Earlier workbook changes need to be retried'));
    fireEvent.click(within(form).getByRole('button', { name: 'Retry earlier changes' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(within(form).getByLabelText('Model name')).toHaveValue('Retry me');
  });

  it('offers in-dialog prerequisite recovery after a queued model save is blocked', async () => {
    const retry = vi.fn();
    const pending = deferred<{ ok: false; reason: 'blocked-persistence-prerequisite' }>();
    const onSave = vi.fn().mockReturnValue(pending.promise);
    render(<DataModelDialog models={[]} onCancel={vi.fn()} onRetryFailedSaves={retry} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Queued retry' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByRole('status')).toHaveTextContent('Saving model…');

    await pending.resolve({ ok: false, reason: 'blocked-persistence-prerequisite' });

    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('Earlier workbook changes need to be retried'));
    fireEvent.click(within(form).getByRole('button', { name: 'Retry earlier changes' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(within(form).getByLabelText('Model name')).toHaveValue('Queued retry');
  });

  it('cancels drafts with Escape and exposes labeled controls', () => {
    const { onCancel } = setup([savedModel]);
    expect(screen.getByRole('button', { name: 'Create model' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit data model' });
    expect(within(form).getByLabelText('Model name')).toHaveFocus();
    expect(within(form).getByLabelText('Property 1 type')).toBeInTheDocument();
    fireEvent.keyDown(within(form).getByLabelText('Model name'), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Data models' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Data models' }), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('opens from the workspace and restores focus to its toolbar entry after close', () => {
    render(<App initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })])} />);
    const trigger = screen.getByRole('button', { name: 'Data models' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Data models' });
    expect(within(dialog).getByRole('button', { name: 'Create model' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Data models' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('keeps keyboard traversal and shortcuts inside the modal', async () => {
    render(<App initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })])} />);
    const newSheet = screen.getByRole('button', { name: 'New sheet' });
    fireEvent.click(screen.getByRole('button', { name: 'Data models' }));
    const dialog = screen.getByRole('dialog', { name: 'Data models' });
    const create = within(dialog).getByRole('button', { name: 'Create model' });
    expect(create).toHaveFocus();
    fireEvent.keyDown(create, { key: 'Tab', shiftKey: true });
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(create).toHaveFocus();
    fireEvent.keyDown(create, { key: 'N', shiftKey: true });
    expect(screen.queryByRole('form', { name: 'Create sheet' })).not.toBeInTheDocument();
    await userEvent.setup().keyboard('{Enter}');
    expect(screen.getByRole('form', { name: 'Create data model' })).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Create sheet' })).not.toBeInTheDocument();
    expect(newSheet).not.toHaveFocus();
  });

  it('keeps focus in the dialog after removing focused properties, including the last one', async () => {
    const onNewSheet = vi.fn();
    const onDataModels = vi.fn();
    render(<>
      <button onClick={onNewSheet} type="button">New sheet</button>
      <button onClick={onDataModels} type="button">Data models</button>
      <DataModelDialog models={[savedModel]} onCancel={vi.fn()} onSave={vi.fn().mockReturnValue({ ok: false, reason: 'invalid-model' })} />
    </>);
    const backgroundNewSheet = screen.getByRole('button', { name: 'New sheet' });
    const backgroundDataModels = screen.getByRole('button', { name: 'Data models' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Data models' });

    await user.click(within(dialog).getByRole('button', { name: 'Remove property 1' }));
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard('{Shift>}{Tab}{/Shift}{Tab}');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(backgroundNewSheet).not.toHaveFocus();
    expect(backgroundDataModels).not.toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onNewSheet).not.toHaveBeenCalled();
    expect(onDataModels).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Remove property 1' }));
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard('{Tab}');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(backgroundNewSheet).not.toHaveFocus();
    expect(backgroundDataModels).not.toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onNewSheet).not.toHaveBeenCalled();
    expect(onDataModels).not.toHaveBeenCalled();
  });

  it('uses the controlled raw formula input in both model and cell editors', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Property 1 type'), { target: { value: 'function' } });
    expect(within(form).getByLabelText('Property 1 formula')).toHaveAttribute('data-raw-formula-input', 'true');
    const anchor = { current: document.createElement('div') };
    render(<SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs"
      editingCell={{ target: { sheetId: 'inputs', cell: { rowId: 'row', columnId: 'column' } }, draft: '=1', sessionId: 1 }}
      interaction={{ FormulaEditor: FormulaEditorPanel, cancel: vi.fn(), commit: vi.fn(), commitAndNavigate: vi.fn(), updateValue: vi.fn() }} />);
    expect(screen.getByLabelText('Inputs A1 editor')).toHaveAttribute('data-raw-formula-input', 'true');
  });

  it('retains the ordered draft after the App controller reports persistence failure', async () => {
    const apiClient = autosaveClient({ admitModelLifecycle: vi.fn().mockRejectedValue(new Error('offline')) });
    render(<App apiClient={apiClient} initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Data models' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Retry' } });
    fireEvent.change(within(form).getByLabelText('Property 1 name'), { target: { value: 'First' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add property' }));
    fireEvent.change(within(form).getByLabelText('Property 2 name'), { target: { value: 'Second' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent('Review the draft and try again'));
    expect(within(form).getByLabelText('Property 1 name')).toHaveValue('First');
    expect(within(form).getByLabelText('Property 2 name')).toHaveValue('Second');
  });

  it('removes a rejected create from the list when its retained draft is cancelled', async () => {
    const apiClient = autosaveClient({ admitModelLifecycle: vi.fn().mockRejectedValue(new Error('offline')) });
    render(<App apiClient={apiClient} initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Data models' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
    const form = screen.getByRole('form', { name: 'Create data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Rejected' } });
    fireEvent.change(within(form).getByLabelText('Property 1 name'), { target: { value: 'Input' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('alert')).toBeInTheDocument());
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Data models' }));
    expect(screen.getByText('No data models yet. Create one to define reusable sheet properties.')).toBeInTheDocument();
    expect(screen.queryByText('Rejected')).not.toBeInTheDocument();
  });

  it('restores a rejected edit when its retained draft is cancelled', async () => {
    const apiClient = autosaveClient({ admitModelLifecycle: vi.fn().mockRejectedValue(new Error('offline')) });
    const workbook = { ...workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })]), dataModels: { invoice: savedModel } };
    render(<App apiClient={apiClient} initialWorkbook={workbook} />);
    fireEvent.click(screen.getByRole('button', { name: 'Data models' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit data model' });
    fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Rejected edit' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('alert')).toBeInTheDocument());
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Data models' }));
    expect(screen.getByText('Invoice')).toBeInTheDocument();
    expect(screen.queryByText('Rejected edit')).not.toBeInTheDocument();
  });
});

it('does not send a second model mutation while saving and retries the unchanged draft after a rejection', async () => {
  const save = deferred<{ ok: false; reason: 'persistence-failed' }>();
  const onSave = vi.fn().mockReturnValueOnce(save.promise).mockReturnValueOnce({ ok: true, value: {} });
  setup([savedModel], onSave);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const form = screen.getByRole('form', { name: 'Edit data model' });
  const name = within(form).getByLabelText('Model name');
  fireEvent.change(name, { target: { value: 'Revised Invoice' } });
  fireEvent.submit(form);
  const saving = within(form).getByRole('status');
  expect(saving).toHaveFocus();
  expect(fireEvent.keyDown(saving, { key: 'Enter', ctrlKey: true })).toBe(false);
  fireEvent.submit(form);
  expect(onSave).toHaveBeenCalledOnce();

  save.resolve({ ok: false, reason: 'persistence-failed' });
  expect(await within(form).findByRole('alert')).toHaveTextContent(/could not be saved/i);
  expect(name).toHaveValue('Revised Invoice');
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit data model' })).not.toBeInTheDocument());
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave.mock.calls[1]).toEqual(onSave.mock.calls[0]);
});

it('applies an expanded formula and preserves its property identity on save', async () => {
  const { onSave } = setup([savedModel]);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const form = screen.getByRole('form', { name: 'Edit data model' });
  fireEvent.click(within(form).getByRole('button', { name: /@Amount/ }));
  const input = within(form).getByLabelText('Property 2 formula');
  fireEvent.keyDown(input, { key: 'F2' });
  fireEvent.change(within(form).getByLabelText('Property 2 formula'), { target: { value: '=@Amount[1]*0.25' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Apply' }));
  expect(within(form).getByRole('button', { name: /0\.25/ })).toBeVisible();
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(onSave.mock.calls[0][0].columns[1]).toMatchObject({ id: 'tax', formula: '=@Amount[1]*0.25' });
});

it('changes a calculated property to manual without changing its identity or saving the obsolete formula', async () => {
  const { onSave } = setup([savedModel]);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const form = screen.getByRole('form', { name: 'Edit data model' });
  fireEvent.click(within(form).getByRole('button', { name: /@Amount/ }));
  fireEvent.keyDown(within(form).getByLabelText('Property 2 formula'), { key: 'Enter' });
  expect(within(form).getByRole('button', { name: /@Amount/ })).toBeVisible();
  fireEvent.change(within(form).getByLabelText('Property 2 type'), { target: { value: 'int' } });
  expect(within(form).queryByLabelText('Property 2 formula')).not.toBeInTheDocument();
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...savedModel, columns: [
    savedModel.columns[0],
    { id: 'tax', name: 'Tax', kind: 'manual', type: 'int' },
  ] }, false));
});

it('previews a qualified named reference against its actual sheet without lending that value to a model template', () => {
  const document = smallSheetDocument({ id: 'inputs', name: 'Inputs' });
  const source = { ...document, columnNames: { [document.content.columns[0]]: 'Delivered units' } };
  const workbook = workbookWithSheets([source]);
  const formula = "=@Inputs!'Delivered units'[1]+@Amount[1]";
  const model: DataModel = { ...savedModel, columns: [savedModel.columns[0], { id: 'tax', name: 'Tax', kind: 'calculated', type: 'float', formula }] };
  render(<DataModelDialog formulaResults={{ inputs: { A1: { kind: 'number', value: 42, display: '42' } } }} models={[model]} onCancel={vi.fn()} onSave={vi.fn()} workbook={workbook} />);

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.click(screen.getByRole('button', { name: /Delivered units/ }));
  const input = screen.getByRole('textbox', { name: 'Property 2 formula' });
  for (const [index, [reference, expected]] of [["@Inputs!'Delivered units'[1]", '42'], ['@Amount[1]', 'Value requires a bound-row context.']].entries()) {
    const token = screen.getByText(reference);
    const rect = testRect({ left: 20 + index * 100, top: 20, width: 90, height: 22 });
    token.getClientRects = () => [rect] as unknown as DOMRectList;
    token.getBoundingClientRect = () => rect;
    fireEvent.mouseMove(input, { clientX: rect.left + 10, clientY: rect.top + 10 });
    expect(screen.getByText(expected)).toBeVisible();
    fireEvent.mouseLeave(input);
    expect(screen.queryByText(expected)).not.toBeInTheDocument();
  }
});


it('creates distinct Date and DateTime model properties', async () => {
  const { onSave } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Create model' }));
  const form = screen.getByRole('form', { name: 'Create data model' });
  fireEvent.change(within(form).getByLabelText('Model name'), { target: { value: 'Events' } });
  fireEvent.change(within(form).getByLabelText('Property 1 name'), { target: { value: 'Day' } });
  fireEvent.change(within(form).getByLabelText('Property 1 type'), { target: { value: 'date' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Add property' }));
  fireEvent.change(within(form).getByLabelText('Property 2 name'), { target: { value: 'Time' } });
  fireEvent.change(within(form).getByLabelText('Property 2 type'), { target: { value: 'datetime' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ columns: [
    expect.objectContaining({ name: 'Day', type: 'date' }), expect.objectContaining({ name: 'Time', type: 'datetime' }),
  ] }), true));
});
