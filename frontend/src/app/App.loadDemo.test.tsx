import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { deferred, persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { WorkbookApiError } from '@infrastructure/persistence/workbookApi';
import { App } from './App';
import type { Workbook } from '@workbook/core/model';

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
  expect(restored.functions?.map(({ name }) => name)).toEqual(['BUDGET_STATUS']);
  openCommand('Redo');
  fireEvent.click(screen.getByRole('button', { name: /^Redo(?: |$)/ }));
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  expect(client.replayModelLifecycle).toHaveBeenCalledTimes(2);
  confirmLoad();
  await waitFor(() => expect(client.admitModelLifecycle).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Load studio demo workbook?' })).not.toBeInTheDocument());
  const second: Workbook = await client.loadWorkbook();
  expect(second.manifest.sheetIds).toHaveLength(first.manifest.sheetIds.length);
  expect(second.functions?.map(({ name, identity }) => ({ name, identity })))
    .toEqual(first.functions?.map(({ name, identity }) => ({ name, identity })));
  expect(second.manifest.sheetIds.some((id: string) => first.manifest.sheetIds.includes(id))).toBe(false);
});

it('reports a stale undo rather than dropping an untracked edit to the demo', async () => {
  const { client } = setup();
  confirmLoad();
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  const a5 = within(demoSheet()).getByRole('cell', { name: /A5 cell$/ });
  fireEvent.click(a5);
  openCommand('Toggle bold');
  fireEvent.click(screen.getByRole('button', { name: /^Toggle bold/ }));
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Undo or redo would overwrite those changes');
  expect(demoSheet()).toBeInTheDocument();
  expect(client.replayModelLifecycle).not.toHaveBeenCalled();
});

it('retries a lost response with the original operation and records its undo once confirmed', async () => {
  const { client } = setup();
  const admit = client.admitModelLifecycle.getMockImplementation()!;
  client.admitModelLifecycle.mockImplementationOnce(async (...args) => {
    await admit(...args);
    throw new Error('Connection lost after saving');
  });
  confirmLoad();
  const dialog = screen.getByRole('dialog', { name: 'Load studio demo workbook?' });
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('could not be confirmed');
  expect(originalSheet()).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  openCommand('Retry failed saves');
  fireEvent.click(screen.getByRole('button', { name: 'Retry failed saves' }));
  await waitFor(() => expect(demoSheet()).toBeInTheDocument());
  expect(client.admitModelLifecycle.mock.calls[1]?.[0]).toBe(client.admitModelLifecycle.mock.calls[0]?.[0]);
  openCommand('Undo');
  fireEvent.click(screen.getByRole('button', { name: /^Undo(?: |$)/ }));
  await waitFor(() => expect(originalSheet()).toBeInTheDocument());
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
