import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { smallSheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';
import { deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { controlledAxisAnimations } from '@test-support/controlledAxisAnimations';

it('animates the new row order after sorting saves and keeps sheet settings independent', async () => {
  const first = smallSheetDocument({ id: 'first', name: 'First', cells: { A1: '2', A2: '1' } });
  const second = smallSheetDocument({ id: 'second', name: 'Second', cells: { A1: '3', A2: '4' } });
  const workbook = workbookWithSheets([first, second]);
  const apiClient = persistedWorkbookClient(workbook);
  const save = deferred<void>();
  const admit = apiClient.admitModelLifecycle.getMockImplementation()!;
  apiClient.admitModelLifecycle.mockImplementationOnce(async (...args: Parameters<typeof admit>) => {
    await save.promise;
    return admit(...args);
  });
  const animation = controlledAxisAnimations();
  try {
    render(<App apiClient={apiClient} initialWorkbook={workbook} />);
    fireEvent.contextMenu(screen.getByRole('article', { name: 'Sheet First' }));
    const menu = screen.getByRole('menu', { name: 'First sheet menu' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sort…' }));
    const dialog = screen.getByRole('dialog', { name: 'Sort First' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(apiClient.admitModelLifecycle).toHaveBeenCalledOnce());
    expect(dialog).toBeInTheDocument();
    expect(animation.effects).toHaveLength(0);
    await act(async () => save.resolve());
    expect(dialog).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'First A1 cell' })).toHaveTextContent('1');
    expect(animation.effects.map(({ element, frames }) => [
      (element as HTMLElement).dataset.motionRow, frames[0]?.transform,
    ])).toEqual([[first.content.rows[1], 'translateY(26.4px)'], [first.content.rows[0], 'translateY(-26.4px)']]);

    fireEvent.contextMenu(screen.getByRole('article', { name: 'Sheet Second' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Second sheet menu' })).getByRole('menuitem', { name: 'Sort…' }));
    expect(within(screen.getByRole('dialog', { name: 'Sort Second' })).getByLabelText('Column 1')).toHaveValue(second.content.columns[0]);
    expect(screen.getByRole('cell', { name: 'Second A1 cell' })).toHaveTextContent('3');
  } finally { animation.restore(); }
});

it('uses separate cell, row, column and frame menus and sorts from the clicked header', async () => {
  const sheet = smallSheetDocument({ id: 'sheet', name: 'Budget', cells: { A1: '1', A2: '2', B1: '2', B2: '1' } });
  render(<App initialWorkbook={workbookWithSheets([sheet])} />);
  const frame = screen.getByRole('article', { name: 'Sheet Budget' });
  fireEvent.contextMenu(within(frame).getByRole('cell', { name: 'Budget A1 cell' }));
  expect(within(screen.getByRole('menu', { name: 'Budget cell menu' })).getByRole('menuitem', { name: 'Edit or inspect cell formula' })).toBeEnabled();
  expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: 'Bring forward' })).not.toBeInTheDocument();
  fireEvent.contextMenu(within(frame).getByRole('rowheader', { name: /^1 Resize/ }));
  expect(within(screen.getByRole('menu', { name: 'Budget row menu' })).getByRole('menuitem', { name: 'Row height…' })).toBeEnabled();
  fireEvent.contextMenu(within(frame).getByRole('columnheader', { name: /^B Resize/ }));
  expect(within(screen.getByRole('menu', { name: 'Budget column menu' })).getByRole('menuitem', { name: 'Rename column…' })).toBeEnabled();
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Sort by this column…' }));
  const dialog = screen.getByRole('dialog', { name: 'Sort Budget' });
  expect(within(dialog).getByLabelText('Column 1')).toHaveValue(sheet.content.columns[1]);
  expect(within(dialog).getByLabelText('Sort order 1')).toHaveValue('ascending');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sort Budget' })).not.toBeInTheDocument());
  expect(screen.getByRole('cell', { name: 'Budget A1 cell' })).toHaveTextContent('2');
  expect(screen.getByRole('cell', { name: 'Budget B1 cell' })).toHaveTextContent('1');
  fireEvent.contextMenu(within(frame).getByRole('heading', { name: 'Budget' }));
  expect(within(screen.getByRole('menu', { name: 'Budget sheet menu' })).getByRole('menuitem', { name: 'Bring forward' })).toBeEnabled();
});

it('assigns cross-sheet grid context actions to the clicked cell and axes', () => {
  const first = smallSheetDocument({ id: 'first', name: 'First', cells: { A1: 'keep' } });
  const second = smallSheetDocument({ id: 'second', name: 'Second', cells: { B1: 'cell value', B2: 'row value' } });
  const b1 = cellIdentityKey({ rowId: second.content.rows[0]!, columnId: second.content.columns[1]! });
  const firstStyled = { ...first, presentation: { ...first.presentation,
    formatOverrides: { columns: {}, cells: {}, rows: { [first.content.rows[0]!]: { fontWeight: 'bold' as const } } },
  } };
  const secondStyled = { ...second, presentation: { ...second.presentation,
    formatOverrides: { columns: {}, cells: { [b1]: { fontWeight: 'bold' as const } }, rows: { [second.content.rows[1]!]: { fontWeight: 'bold' as const } } },
  } };
  render(<App initialWorkbook={workbookWithSheets([firstStyled, secondStyled])} />);
  const firstCell = screen.getByRole('cell', { name: 'First A1 cell' });
  const secondCell = screen.getByRole('cell', { name: 'Second B1 cell' });
  fireEvent.click(firstCell);
  fireEvent.contextMenu(secondCell);
  fireEvent.click(within(screen.getByRole('menu', { name: 'Second cell menu' })).getByRole('menuitem', { name: 'Reset bold' }));
  expect(firstCell).toHaveStyle({ 'font-weight': '700' });
  expect(secondCell).not.toHaveStyle({ 'font-weight': '700' });
  const frame = screen.getByRole('article', { name: 'Sheet Second' });
  const rowCell = screen.getByRole('cell', { name: 'Second B2 cell' });
  expect(rowCell).toHaveStyle({ 'font-weight': '700' });
  fireEvent.contextMenu(within(frame).getByRole('rowheader', { name: /^2 Resize/ }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Second row menu' })).getByRole('menuitem', { name: 'Reset bold' }));
  expect(rowCell).not.toHaveStyle({ 'font-weight': '700' });
  expect(firstCell).toHaveStyle({ 'font-weight': '700' });
  fireEvent.contextMenu(within(frame).getByRole('columnheader', { name: /^B Resize/ }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Second column menu' })).getByRole('menuitem', { name: 'Sort by this column…' }));
  expect(within(screen.getByRole('dialog', { name: 'Sort Second' })).getByLabelText('Column 1')).toHaveValue(second.content.columns[1]);
});

it('resetting a cell reveals its row formatting without removing its other overrides', () => {
  const sheet = smallSheetDocument({ id: 'fallback', name: 'Fallback', cells: { A1: 'value' } });
  const cellId = cellIdentityKey({ rowId: sheet.content.rows[0]!, columnId: sheet.content.columns[0]! });
  const styled = { ...sheet, presentation: { ...sheet.presentation, formatOverrides: {
    rows: { [sheet.content.rows[0]!]: { fontWeight: 'bold' as const } }, columns: {},
    cells: { [cellId]: { fontWeight: 'normal' as const, textColor: '#ff0000' as const } },
  } } };
  render(<App initialWorkbook={workbookWithSheets([styled])} />);
  const cell = screen.getByRole('cell', { name: 'Fallback A1 cell' });
  expect(cell).not.toHaveStyle({ 'font-weight': '700' });
  fireEvent.contextMenu(cell);
  fireEvent.click(within(screen.getByRole('menu', { name: 'Fallback cell menu' })).getByRole('menuitem', { name: 'Reset bold' }));
  expect(cell).toHaveStyle({ 'font-weight': '700', color: '#ff0000' });
  expect(cell).toHaveTextContent('value');
});
