import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithLegacyFormulaFixtures } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';
import { applyCustomColour } from '@test-support/workspaceActions';
import { cellIdentityKey } from '@workbook/core/cellIdentity';

afterEach(cleanup);

function selectColumn(element: Element, clientX: number, clientY: number) {
  const pointerEvent = (type: 'pointerdown' | 'pointerup') => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
    Object.defineProperty(event, 'pointerId', { value: 17 });
    fireEvent(element, event);
  };
  pointerEvent('pointerdown');
  pointerEvent('pointerup');
}

describe('App number formatting workflow', () => {
  it('formats a whole column including blanks, restores grid focus, and persists reset and inheritance', async () => {
    const user = userEvent.setup();
    const sheet = sheetDocument({ id: 'inputs', name: 'Inputs', rowCount: 2, columnCount: 2, cells: { A1: '1.23', B1: '=@A[1]*2' } });
    const apiClient = persistedWorkbookClient(workbookWithLegacyFormulaFixtures([sheet]));
    const view = render(<App initialWorkbook={await apiClient.loadWorkbook()} apiClient={apiClient} />);

    selectColumn(screen.getByRole('columnheader', { name: /^A / }), 50, 10);
    await user.click(screen.getByRole('button', { name: 'Number format' }));
    await waitFor(() => expect(apiClient.writeNumberFormats).toHaveBeenCalledTimes(1));
    const a1 = screen.getByRole('cell', { name: 'Inputs A1 cell' });
    expect(a1).toHaveTextContent('1.23');
    await waitFor(() => expect(a1).toHaveFocus());
    expect(screen.getByRole('cell', { name: 'Inputs A2 empty cell' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('cell', { name: 'Inputs B1 cell' })).not.toHaveAttribute('aria-selected', 'true');

    const persisted = await apiClient.loadWorkbook();
    expect(persisted.documents.inputs.presentation.formatOverrides?.columns[sheet.content.columns[0]!]?.numberFormat)
      .toEqual({ kind: 'number', precision: 2 });
    expect(persisted.documents.inputs.presentation.formatOverrides?.cells).toEqual({});
    const a2 = screen.getByRole('cell', { name: 'Inputs A2 empty cell' });
    const b1 = screen.getByRole('cell', { name: 'Inputs B1 cell' });
    fireEvent.keyDown(a1, { key: 'z', ctrlKey: true });
    const pulse = a1.querySelector('.sheet-grid-history-highlight');
    expect(pulse).not.toBeNull();
    expect(a2).toHaveAttribute('data-history-feedback', 'true');
    expect(a1).toHaveClass('sheet-grid-history-top', 'sheet-grid-history-left', 'sheet-grid-history-right');
    expect(a2).toHaveClass('sheet-grid-history-bottom', 'sheet-grid-history-left', 'sheet-grid-history-right');
    expect(b1).not.toHaveAttribute('data-history-feedback');
    fireEvent.keyDown(a1, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(a1.querySelector('.sheet-grid-history-highlight')).not.toBe(pulse);
    expect(a2).toHaveAttribute('data-history-feedback', 'true');
    await waitFor(() => expect(apiClient.writeNumberFormats).toHaveBeenCalledTimes(3));

    await user.click(screen.getByRole('button', { name: 'Reset number format' }));
    await waitFor(() => expect(apiClient.writeNumberFormats).toHaveBeenCalledTimes(4));
    await user.click(screen.getByRole('button', { name: 'General number format' }));
    await waitFor(() => expect(apiClient.writeNumberFormats).toHaveBeenCalledTimes(5));
    expect((await apiClient.loadWorkbook()).documents.inputs.presentation.formatOverrides?.columns[sheet.content.columns[0]!]?.numberFormat)
      .toEqual({ kind: 'general' });

    view.unmount();
    render(<App initialWorkbook={await apiClient.loadWorkbook()} apiClient={apiClient} />);
    expect(screen.getByRole('cell', { name: 'Inputs A1 cell' })).toHaveTextContent('1.23');
    expect(screen.getByRole('cell', { name: 'Inputs B1 cell' })).toHaveTextContent('2.46');
  });

  it('persists column appearance controls, renders their effective styles, and restores them after reload', async () => {
    const user = userEvent.setup();
    const baseSheet = sheetDocument({ id: 'appearance-inputs', name: 'Appearance inputs', rowCount: 2, columnCount: 2, cells: { A1: '1.23' } });
    const blankCellId = cellIdentityKey({ rowId: baseSheet.content.rows[1]!, columnId: baseSheet.content.columns[0]! });
    const cellExceptions = { [blankCellId]: { textColor: '#d84b4b' as const, fillColor: '#c99c00' as const } };
    const sheet = { ...baseSheet, presentation: { ...baseSheet.presentation, formatOverrides: { rows: {}, columns: {}, cells: cellExceptions } } };
    const apiClient = persistedWorkbookClient(workbookWithLegacyFormulaFixtures([sheet]));
    const view = render(<App initialWorkbook={await apiClient.loadWorkbook()} apiClient={apiClient} />);

    selectColumn(screen.getByRole('columnheader', { name: /^A / }), 50, 10);
    await user.click(screen.getByRole('button', { name: /Bold: one effective value; inherited/ }));
    await user.click(screen.getByRole('button', { name: 'Align right' }));
    applyCustomColour('Text colour', '#112233');
    applyCustomColour('Fill colour', '#445566');
    await waitFor(() => expect(apiClient.writeNumberFormats).toHaveBeenCalledTimes(4));
    expect(screen.getByRole('button', { name: 'Text colour: #112233' })).toHaveAttribute('data-colour-mode', 'colour');
    expect(screen.getByRole('button', { name: 'Fill colour: #445566' })).toHaveAttribute('data-colour-mode', 'colour');
    expect(screen.getByRole('cell', { name: 'Appearance inputs A2 empty cell' })).toHaveStyle({ color: '#d84b4b', 'background-color': '#c99c00' });

    const a1 = screen.getByRole('cell', { name: 'Appearance inputs A1 cell' });
    expect(a1).toHaveFocus();
    expect(a1).toHaveStyle({ 'background-color': '#445566', color: '#112233', 'font-weight': '700', 'text-align': 'right' });
    const persisted = await apiClient.loadWorkbook();
    expect(persisted.documents[sheet.id]!.presentation.formatOverrides).toEqual({
      rows: {},
      columns: {
        [sheet.content.columns[0]!]: {
          fontWeight: 'bold', horizontalAlignment: 'right', textColor: '#112233', fillColor: '#445566',
        },
      },
      cells: cellExceptions,
    });

    view.unmount();
    render(<App initialWorkbook={persisted} apiClient={apiClient} />);
    expect(screen.getByRole('cell', { name: 'Appearance inputs A1 cell' }))
      .toHaveStyle({ 'background-color': '#445566', color: '#112233', 'font-weight': '700', 'text-align': 'right' });
  });
});
