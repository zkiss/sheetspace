import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { App } from '@test-support/testApp';
import { smallSheetDocument, workbookWithSheets } from '@test-support/workbookFactories';

it('restores deliberate mouse destinations and treats consecutive arrows as one stroke', async () => {
  const user = userEvent.setup();
  render(<App initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet', columnCount: 6 })])} />);
  const cell = (address: string) => screen.getByRole('cell', { name: `Sheet ${address} empty cell` });
  const back = screen.getByRole('button', { name: 'Back' });
  const forward = screen.getByRole('button', { name: 'Forward' });
  await user.click(cell('A1'));
  await user.click(cell('B2'));
  await user.click(cell('C1'));
  await user.click(back);
  await waitFor(() => expect(cell('B2')).toHaveFocus());
  await user.click(forward);
  await waitFor(() => expect(cell('C1')).toHaveFocus());
  await user.keyboard('{ArrowRight}{ArrowRight}');
  expect(cell('E1')).toHaveAttribute('data-active-cell', 'true');
  await user.click(back);
  await waitFor(() => expect(cell('C1')).toHaveFocus());
  await user.click(back);
  await waitFor(() => expect(cell('B2')).toHaveFocus());
});
