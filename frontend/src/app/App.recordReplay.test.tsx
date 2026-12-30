import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { workbookWithSheets } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';

vi.mock('@application/react/useWorkbookController', async (importOriginal) => {
  const original = await importOriginal<typeof import('@application/react/useWorkbookController')>();
  return { useWorkbookController: (...args: Parameters<typeof original.useWorkbookController>) => ({
    ...original.useWorkbookController(...args), recordReplay: { pending: false, error: 'The workbook changed on sheet Inputs.' },
  }) };
});

it('shows replay failure without offering a hidden confirmation operation', () => {
  render(<App initialWorkbook={workbookWithSheets([])} />);
  expect(screen.getByRole('alert')).toHaveTextContent('The workbook changed on sheet Inputs.');
  expect(screen.queryByRole('button', { name: /confirm previous undo/i })).not.toBeInTheDocument();
});
