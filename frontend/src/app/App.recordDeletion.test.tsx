import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { workbookWithSheets } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';
const deletion = vi.hoisted(() => ({ pending: false, error: undefined as string | undefined }));
vi.mock('@application/react/useWorkbookController', async (importOriginal) => {
  const original = await importOriginal<typeof import('@application/react/useWorkbookController')>();
  return { useWorkbookController: (...args: Parameters<typeof original.useWorkbookController>) => ({
    ...original.useWorkbookController(...args), recordDeletion: deletion,
  }) };
});

it('shows a deletion failure without offering a hidden confirmation operation', () => {
  deletion.error = 'Conflict';
  render(<App initialWorkbook={workbookWithSheets([])} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Deletion could not be completed: Conflict');
  expect(screen.queryByRole('button', { name: /confirm previous deletion/i })).not.toBeInTheDocument();
});

it('shows pending deletion', () => {
  deletion.pending = true; deletion.error = undefined;
  render(<App initialWorkbook={workbookWithSheets([])} />);
  expect(screen.getByText('Saving deletion.')).toHaveAttribute('role', 'status');
  deletion.pending = false;
});
