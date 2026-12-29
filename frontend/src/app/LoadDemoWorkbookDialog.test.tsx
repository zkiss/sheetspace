import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { DemoWorkbookSubmission } from '@application/react/workbookControllerTypes';
import { deferred } from '@test-support/apiClients';
import { LoadDemoWorkbookDialog } from './LoadDemoWorkbookDialog';

it('keeps focus in the confirmation and allows cancellation with Escape', () => {
  const onCancel = vi.fn();
  const load = vi.fn();
  render(<LoadDemoWorkbookDialog kind="uk-tax" load={load} onLoaded={vi.fn()} onCancel={onCancel} />);
  const dialog = screen.getByRole('dialog');
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  const confirm = screen.getByRole('button', { name: 'Load demo workbook' });
  expect(screen.getByText(/2026\/27 tax template/)).toBeInTheDocument();
  cancel.focus();
  fireEvent.keyDown(dialog, { key: 'Tab' });
  expect(confirm).toHaveFocus();
  fireEvent.keyDown(dialog, { key: 'Tab' });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
});

it('guards a pending load and explains why a failed save requires reload', async () => {
  const pending = deferred<Awaited<DemoWorkbookSubmission['completion']>>();
  const load = vi.fn(() => ({ completion: pending.promise }));
  const onCancel = vi.fn();
  const onLoaded = vi.fn();
  render(<LoadDemoWorkbookDialog kind="studio" load={load} onLoaded={onLoaded} onCancel={onCancel} />);
  const dialog = screen.getByRole('dialog');
  const confirm = screen.getByRole('button', { name: 'Load demo workbook' });
  expect(screen.getByText(/studio example adds a budget status function/)).toBeInTheDocument();
  fireEvent.click(confirm);
  expect(confirm).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  fireEvent.keyDown(dialog, { key: 'Tab' });
  expect(dialog).toHaveFocus();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(onCancel).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('Loading demo workbook');
  await act(async () => pending.resolve({ ok: false, reason: 'blocked-persistence-prerequisite' }));
  expect(screen.getByRole('alert')).toHaveTextContent('reload the workbook');
  expect(confirm).toBeEnabled();
  expect(load).toHaveBeenCalledOnce();
  expect(onLoaded).not.toHaveBeenCalled();
});

it('reports a thrown load error without automatically resending', async () => {
  const load = vi.fn(() => ({ completion: Promise.reject(new Error('offline')) }));
  render(<LoadDemoWorkbookDialog kind="studio" load={load} onLoaded={vi.fn()} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Load demo workbook' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the demo workbook.');
  expect(load).toHaveBeenCalledOnce();
});
