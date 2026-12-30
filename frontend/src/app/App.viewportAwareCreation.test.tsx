import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@test-support/testApp';
import * as sheetDialogs from './SheetDialogs';
import { autosaveClient, deferred } from '@test-support/apiClients';
import { openCellEditor, workspaceSurface } from '@test-support/appScreen';
import { workspaceRect } from '@test-support/domGeometry';
import { creationReceipt, positionedSheet, sheetDocument, smallSheetDocument, workbookWithLegacyFormulaFixtures } from '@test-support/workbookFactories';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { persistedWorkbookClient } from '@test-support/apiClients';
import userEvent from '@testing-library/user-event';
import { panWorkspace, zoomWorkspace, setSheetScale } from '@test-support/workspaceActions';
import { navigateFirstReference } from '@test-support/referenceNavigation';

afterEach(() => vi.restoreAllMocks());

describe('viewport-aware sheet creation', () => {
  it('opens each empty-workspace creation route and persists the toolbar creation at the visible center', async () => {
    const createDialog = vi.spyOn(sheetDialogs, 'CreateSheetDialog');
    const apiClient = persistedWorkbookClient();
    render(<App apiClient={apiClient} initialWorkbook={workbookWithLegacyFormulaFixtures([])} />);
    const surface = workspaceSurface();
    surface.getBoundingClientRect = workspaceRect;
    panWorkspace(-120, 60);
    zoomWorkspace('in');
    const placement = { position: { x: 520, y: 273.33333333333337 }, viewportScale: 1.2 };

    expect(fireEvent.keyDown(document.body, { key: 'N', shiftKey: true })).toBe(false);
    const keyboardDialog = expectViewportCreationDialog();
    expect(createDialog.mock.lastCall?.[0].pendingCreation).toMatchObject(placement);
    fireEvent.click(within(keyboardDialog).getByRole('button', { name: 'Cancel' }));
    expect(keyboardDialog).not.toBeInTheDocument();
    expect(apiClient.createSheet).not.toHaveBeenCalled();

    createDialog.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Create your first sheet' }));
    const emptyWorkspaceDialog = expectViewportCreationDialog();
    expect(createDialog.mock.lastCall?.[0].pendingCreation).toMatchObject(placement);
    fireEvent.click(within(emptyWorkspaceDialog).getByRole('button', { name: 'Cancel' }));
    expect(emptyWorkspaceDialog).not.toBeInTheDocument();
    expect(apiClient.createSheet).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'New sheet' }));
    expectViewportCreationDialog();
    expect(apiClient.createSheet).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Sheet name'), { target: { value: 'Centered' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledOnce());
    expect(apiClient.createSheet).toHaveBeenCalledWith(expect.objectContaining({
      position: placement.position, visualScale: 1 / placement.viewportScale,
    }));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('retains the toolbar viewport scale through the dialog and replaces an equal pending frame without a scale save', async () => {
    const create = deferred<ReturnType<typeof creationReceipt>>();
    const updateSheetVisualScale = vi.fn();
    const apiClient = autosaveClient({
      createSheet: vi.fn().mockReturnValue(create.promise),
      updateSheetVisualScale,
    });
    render(<App apiClient={apiClient} initialWorkbook={workbookWithLegacyFormulaFixtures([
      { ...positionedSheet('existing', 'Existing', { x: 0, y: 0 }), frame: { ...positionedSheet('existing', 'Existing', { x: 0, y: 0 }).frame, zIndex: 9 } },
    ])} />);
    workspaceSurface().getBoundingClientRect = workspaceRect;
    const existing = screen.getByRole('article', { name: 'Sheet Existing' });
    fireEvent.click(cellAt(existing, 'A1'));
    expect(existing).toHaveClass('sheet-frame-active');

    zoomWorkspace('in');
    fireEvent.click(screen.getByRole('button', { name: /new sheet/i }));
    // The dialog owns the scale captured at the create intent, not the scale at submit time.
    zoomWorkspace('in');
    fireEvent.change(screen.getByLabelText(/sheet name/i), { target: { value: 'Inputs' } });
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));

    const expectedScale = 1 / 1.2;
    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Inputs', visualScale: expectedScale, zIndex: 10,
    })));
    const pending = screen.getByTestId('creating-sheet-frame');
    expect(pending).toHaveStyle({ transform: `scale(${expectedScale})`, zIndex: '10' });

    await act(async () => {
      create.resolve(creationReceipt(sheetDocument({
        id: 'inputs', ...vi.mocked(apiClient.createSheet).mock.calls[0][0],
      }), workbookWithLegacyFormulaFixtures([{ ...positionedSheet('existing', 'Existing', { x: 0, y: 0 }), frame: { ...positionedSheet('existing', 'Existing', { x: 0, y: 0 }).frame, zIndex: 9 } }])));
      await create.promise;
    });

    const saved = await screen.findByRole('article', { name: 'Sheet Inputs' });
    expect(saved).toHaveAttribute('data-visual-scale', String(expectedScale));
    expect(saved).toHaveAttribute('data-z-index', '10');
    expect(saved).toHaveClass('sheet-frame-active');
    expect(existing).not.toHaveClass('sheet-frame-active');
    expect(updateSheetVisualScale).not.toHaveBeenCalled();
  });

  it('preserves a later selection and edit when a pending creation resolves', async () => {
    const create = deferred<ReturnType<typeof creationReceipt>>();
    const apiClient = autosaveClient({ createSheet: vi.fn().mockReturnValue(create.promise) });
    render(<App apiClient={apiClient} initialWorkbook={workbookWithLegacyFormulaFixtures([
      positionedSheet('existing', 'Existing', { x: 0, y: 0 }),
    ])} />);
    workspaceSurface().getBoundingClientRect = workspaceRect;
    fireEvent.click(screen.getByRole('button', { name: /new sheet/i }));
    fireEvent.change(screen.getByLabelText(/sheet name/i), { target: { value: 'Inputs' } });
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));

    const existing = screen.getByRole('article', { name: 'Sheet Existing' });
    const user = userEvent.setup();
    const editor = await openCellEditor(user, cellAt(existing, 'A1'));
    await user.type(editor, 'draft');
    await act(async () => {
      create.resolve(creationReceipt(sheetDocument({ id: 'inputs', ...vi.mocked(apiClient.createSheet).mock.calls[0][0] }), workbookWithLegacyFormulaFixtures([positionedSheet('existing', 'Existing', { x: 0, y: 0 })])));
      await create.promise;
    });

    expect(existing).toHaveClass('sheet-frame-active');
    expect(screen.getByRole('article', { name: 'Sheet Inputs' })).not.toHaveClass('sheet-frame-active');
    expect(editor).toHaveValue('draft');
  });

  it('uses the empty-workspace action zoom captured before the dialog and removes a rejected pending frame', async () => {
    const updateSheetVisualScale = vi.fn();
    const apiClient = autosaveClient({
      createSheet: vi.fn().mockRejectedValue(new WorkbookApiError('create failed', 400, 'sheet-name-duplicate')),
      updateSheetVisualScale,
    });
    render(<App apiClient={apiClient} initialWorkbook={workbookWithLegacyFormulaFixtures([])} />);
    workspaceSurface().getBoundingClientRect = workspaceRect;

    zoomWorkspace('out');
    fireEvent.click(screen.getByRole('button', { name: 'Create your first sheet' }));
    zoomWorkspace('in');
    fireEvent.change(screen.getByLabelText(/sheet name/i), { target: { value: 'Outputs' } });
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() => expect(apiClient.createSheet).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Outputs', position: { x: 356, y: 304.00000000000006 }, visualScale: 1.2, zIndex: 1,
    }))); 
    await waitFor(() => expect(screen.queryByTestId('creating-sheet-frame')).not.toBeInTheDocument());
    expect(screen.queryByRole('article', { name: 'Sheet Outputs' })).not.toBeInTheDocument();
    expect(updateSheetVisualScale).not.toHaveBeenCalled();
  });

  it('keeps independently created scales while editing, arranging, navigating, and reloading a multiscale workbook', async () => {
    const user = userEvent.setup();
    const initialWorkbook = workbookWithLegacyFormulaFixtures([
      smallSheetDocument({
        id: 'inputs', name: 'Inputs', position: { x: 500, y: 400 }, visualScale: 1 / 1.2, zIndex: 1,
        cells: { B1: '10' },
      }),
      smallSheetDocument({
        id: 'outputs', name: 'Outputs', position: { x: 356, y: 304.00000000000006 }, visualScale: 1.2, zIndex: 2,
        cells: { A1: '=@Inputs!B[1]' },
      }),
    ]);
    const apiClient = persistedWorkbookClient(initialWorkbook);
    render(<App apiClient={apiClient} initialWorkbook={initialWorkbook} />);
    workspaceSurface().getBoundingClientRect = workspaceRect;

    let inputs = await screen.findByRole('article', { name: 'Sheet Inputs' });
    const outputs = screen.getByRole('article', { name: 'Sheet Outputs' });
    expect(inputs).toHaveAttribute('data-visual-scale', String(1 / 1.2));
    expect(outputs).toHaveAttribute('data-visual-scale', '1.2');

    let editor = await openCellEditor(user, cellAt(inputs, 'B1'));
    await user.clear(editor);
    await user.type(editor, '10');
    fireEvent.keyDown(editor, { key: 'Enter' });
    editor = await openCellEditor(user, cellAt(outputs, 'A1'));
    await user.clear(editor);
    await user.type(editor, '=@Inputs!B[[1]');
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(cellAt(outputs, 'A1')).toHaveTextContent('10'));

    fireEvent.click(cellAt(inputs, 'A1'));
    setSheetScale(inputs, 50);
    await waitFor(() => expect(apiClient.updateSheetVisualScale).toHaveBeenCalled());
    inputs = screen.getByRole('article', { name: 'Sheet Inputs' });
    const header = inputs.querySelector<HTMLElement>('[data-testid="sheet-frame-header"]')!;
    fireEvent(header, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 120 }));
    fireEvent(header, new MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 180 }));
    fireEvent(header, new MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 180 }));
    fireEvent.click(cellAt(outputs, 'A1'));
    navigateFirstReference(cellAt(outputs, 'A1'), 'Outputs A1 editor');
    expect(inputs).toHaveAttribute('data-active-sheet', 'true');
    expect(inputs).toHaveAttribute('data-navigation-reveal', 'true');
    // Navigation raises the effective scale to the shared detailed-entry
    // threshold so the destination grid is immediately available.
    expect(inputs).toHaveAttribute('data-rendering-mode', 'detailed');

    zoomWorkspace('in');
    await waitFor(() => expect(cellAt(inputs, 'B1')).toHaveFocus());
    cleanupAndReload(apiClient);

    const reloadedInputs = await screen.findByRole('article', { name: 'Sheet Inputs' });
    const reloadedOutputs = screen.getByRole('article', { name: 'Sheet Outputs' });
    expect(reloadedInputs).toHaveAttribute('data-visual-scale', '0.5');
    expect(reloadedInputs).toHaveAttribute('data-frame-width', '240');
    expect(reloadedOutputs).toHaveAttribute('data-visual-scale', '1.2');
    expect(cellAt(reloadedInputs, 'B1')).toHaveTextContent('10');
    expect(cellAt(reloadedOutputs, 'A1')).toHaveTextContent('10');
  });
});

function expectViewportCreationDialog() {
  const dialog = screen.getByRole('form', { name: 'Create sheet' });
  expect(within(dialog).getByRole('heading', { name: 'Create sheet at viewport center' })).toBeInTheDocument();
  expect(within(dialog).getByRole('textbox', { name: 'Sheet name' })).toHaveFocus();
  return dialog;
}

function cellAt(frame: HTMLElement, cellKey: string) {
  const cell = frame.querySelector<HTMLElement>(`[data-cell-key="${cellKey}"]`);
  if (!cell) throw new Error(`Missing cell ${cellKey}`);
  return cell;
}

function cleanupAndReload(apiClient: ReturnType<typeof persistedWorkbookClient>) {
  // Render through the startup boundary so this assertion exercises persisted, not local, frame state.
  cleanup();
  render(<App apiClient={apiClient} />);
}
