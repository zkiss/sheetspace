import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { App } from '@test-support/testApp';
import type { Workbook } from '@workbook/core/model';
import { cellIdentityAt, cellIdentityKey } from '@workbook/core/cellIdentity';

const originalSheet = () => screen.getByRole('article', { name: 'Sheet Original work' });
const demoSheet = () => screen.getByRole('article', { name: 'Sheet Project Profitability' });
const commandButton = () => screen.getByRole('button', { name: 'Command palette' });

function openCommand(label: string) {
  fireEvent.click(commandButton());
  fireEvent.change(screen.getByRole('combobox', { name: 'Command search' }), { target: { value: label } });
}

function openDemoDialog() {
  openCommand('Load demo workbook');
  expect(screen.getByRole('button', { name: 'Load demo workbook: UK Self Assessment…' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Load demo workbook: Studio profitability…' }));
  return screen.getByRole('dialog', { name: 'Load studio demo workbook?' });
}

function confirmLoad() {
  fireEvent.click(within(openDemoDialog()).getByRole('button', { name: 'Load demo workbook' }));
}

function setup() {
  const original = workbookWithSheets([sheetDocument({ id: 'original', name: 'Original work', cells: { A1: '42' } })]);
  const client = persistedWorkbookClient(original);
  render(<App initialWorkbook={original} apiClient={client} />);
  return { client, original };
}

it('requires a deliberate confirmation and leaves the workbook untouched on cancel', async () => {
  const { client } = setup();
  const dialog = openDemoDialog();
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
  expect(cancel).toHaveFocus();
  expect(dialog).toHaveTextContent('replaces all current sheets and data models');
  fireEvent.click(cancel);
  expect(dialog).not.toBeInTheDocument();
  expect(originalSheet()).toBeInTheDocument();
  expect(client.admitModelLifecycle).not.toHaveBeenCalled();
  await waitFor(() => expect(commandButton()).toHaveFocus());
});

it('keeps the original published while waiting, and reports a rejected replacement', async () => {
  const { client } = setup();
  const pending = deferred<never>();
  client.admitModelLifecycle.mockReturnValueOnce(pending.promise);
  confirmLoad();
  const dialog = screen.getByRole('dialog', { name: 'Load studio demo workbook?' });
  expect(within(dialog).getByRole('status')).toHaveTextContent('Loading demo workbook');
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(originalSheet()).toBeInTheDocument();
  pending.reject(new WorkbookApiError('conflict', 409));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Your previous workbook is still shown');
  expect(originalSheet()).toBeInTheDocument();
  expect(screen.queryByRole('article', { name: 'Sheet Project Profitability' })).not.toBeInTheDocument();
});

it('replaces all sheets in one save, undoes and redoes, then reloads a fresh copy', async () => {
  const { client, original } = setup();
  confirmLoad();
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  expect(screen.queryByRole('article', { name: 'Sheet Original work' })).not.toBeInTheDocument();
  expect(client.admitModelLifecycle).toHaveBeenCalledTimes(1);
  const first: Workbook = await client.loadWorkbook();
  expect(first.manifest.sheetIds).not.toContain('original');
  expect(first.functions?.map(({ name }) => name)).toEqual(['BUDGET_STATUS']);
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  await waitFor(() => expect(originalSheet()).toBeInTheDocument());
  const restored: Workbook = await client.loadWorkbook();
  expect(restored.manifest.sheetIds).toEqual(original.manifest.sheetIds);
  expect(restored.functions ?? []).toEqual([]);
  openCommand('Redo');
  fireEvent.click(screen.getByRole('button', { name: /^Redo(?: |$)/ }));
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  expect(client.admitModelLifecycle).toHaveBeenCalledTimes(3);
  confirmLoad();
  await waitFor(() => expect(client.admitModelLifecycle).toHaveBeenCalledTimes(4));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Load studio demo workbook?' })).not.toBeInTheDocument());
  const second: Workbook = await client.loadWorkbook();
  expect(second.manifest.sheetIds).toHaveLength(first.manifest.sheetIds.length);
  expect(second.functions?.map(({ name, body }) => ({ name, body })))
    .toEqual(first.functions?.map(({ name, body }) => ({ name, body })));
  expect(second.manifest.sheetIds.some((id: string) => first.manifest.sheetIds.includes(id))).toBe(false);
});

it('undoes and redoes formatting across demo replacement without losing saved changes', async () => {
  const { client } = setup();
  const toggleBold = (sheet: HTMLElement, address: string) => {
    fireEvent.click(within(sheet).getByRole('cell', { name: new RegExp(`${address} cell$`) }));
    openCommand('Toggle bold');
    fireEvent.click(screen.getByRole('button', { name: /^Toggle bold/ }));
  };
  const history = (direction: 'Undo' | 'Redo') => {
    openCommand(direction);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${direction}(?: |$)`) }));
  };
  const weight = async (name: string, address: 'A1' | 'A5') => {
    const workbook: Workbook = await client.loadWorkbook();
    const sheet = Object.values(workbook.documents).find((document) => document.name === name)!;
    return sheet.presentation.formatOverrides?.cells[cellIdentityKey(cellIdentityAt(sheet.content, address)!)]?.fontWeight;
  };
  toggleBold(originalSheet(), 'A1');
  await waitFor(async () => expect(await weight('Original work', 'A1')).toBe('bold'));
  confirmLoad();
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  toggleBold(demoSheet(), 'A5');
  await waitFor(async () => expect(await weight('Project Profitability', 'A5')).toBe('bold'));
  history('Undo');
  await waitFor(async () => expect(await weight('Project Profitability', 'A5')).toBeUndefined());
  history('Undo');
  await waitFor(() => expect(originalSheet()).toBeInTheDocument());
  expect(await weight('Original work', 'A1')).toBe('bold');
  history('Undo');
  await waitFor(async () => expect(await weight('Original work', 'A1')).toBeUndefined());
  history('Redo');
  await waitFor(async () => expect(await weight('Original work', 'A1')).toBe('bold'));
  history('Redo');
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  expect(await weight('Project Profitability', 'A5')).toBeUndefined();
  history('Redo');
  await waitFor(async () => expect(await weight('Project Profitability', 'A5')).toBe('bold'));
  expect(client.admitModelLifecycle).toHaveBeenCalledTimes(3);
});

it('undoes a demo sheet rename before undoing the demo replacement', async () => {
  const { client } = setup();
  confirmLoad();
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  fireEvent.click(within(demoSheet()).getByRole('cell', { name: /A5 cell$/ }));
  openCommand('Rename sheet');
  fireEvent.click(screen.getByRole('button', { name: /^Rename sheet/ }));
  fireEvent.change(screen.getByLabelText('Sheet name'), { target: { value: 'Renamed demo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByRole('article', { name: 'Sheet Renamed demo' })).toBeInTheDocument());
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  await waitFor(() => expect(originalSheet()).toBeInTheDocument());
  expect(client.admitModelLifecycle).toHaveBeenCalledTimes(2);
});

it('offers the zero-input UK tax template separately and restores the studio demo on undo', async () => {
  const { client } = setup();
  confirmLoad();
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  openCommand('UK Self Assessment');
  fireEvent.click(screen.getByRole('button', { name: 'Load demo workbook: UK Self Assessment…' }));
  const dialog = screen.getByRole('dialog', { name: 'Load UK Self Assessment demo workbook?' });
  expect(dialog).toHaveTextContent('zero in every personal amount');
  expect(demoSheet()).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Load demo workbook' }));
  await screen.findByRole('article', { name: 'Sheet UK Self Assessment 2026/27' });
  expect(screen.queryByRole('article', { name: 'Sheet Project Profitability' })).not.toBeInTheDocument();
  const saved: Workbook = await client.loadWorkbook();
  expect(saved.functions?.map(({ name }) => name)).toEqual(['BUDGET_STATUS']);
  expect(Object.keys(saved.dataModels ?? {})).toEqual([]);
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
});

it('keeps an unrelated function and its revision through demo undo and redo', async () => {
  const original = { ...workbookWithSheets([sheetDocument({ id: 'original', name: 'Original work', cells: { A1: '42' } })]),
    functions: [{ name: 'MY_RATE', parameters: [], body: '=1' }],
    functionRevisions: { MY_RATE: { id: crypto.randomUUID(), revision: 3 } } };
  const client = persistedWorkbookClient(original);
  render(<App initialWorkbook={original} apiClient={client} />);
  confirmLoad();
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  const loaded: Workbook = await client.loadWorkbook();
  expect(loaded.functionRevisions?.MY_RATE).toEqual(original.functionRevisions.MY_RATE);
  expect(loaded.functions?.map(({ name }) => name)).toEqual(['BUDGET_STATUS', 'MY_RATE']);
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  await waitFor(() => expect(originalSheet()).toBeInTheDocument());
  const undone: Workbook = await client.loadWorkbook();
  expect(undone.functionRevisions?.MY_RATE).toEqual(original.functionRevisions.MY_RATE);
  expect(undone.functions?.map(({ name }) => name)).toEqual(['MY_RATE']);
  openCommand('Redo');
  fireEvent.click(screen.getByRole('button', { name: /^Redo(?: |$)/ }));
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  const redone: Workbook = await client.loadWorkbook();
  expect(redone.functionRevisions?.MY_RATE).toEqual(original.functionRevisions.MY_RATE);
  expect(redone.functions?.map(({ name }) => name)).toEqual(['BUDGET_STATUS', 'MY_RATE']);
});
