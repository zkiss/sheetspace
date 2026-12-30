import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { measuredElementGeometry, virtualGridGeometry } from '@test-support/domGeometry';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { axis: 'row', maximised: false },
  { axis: 'column', maximised: true },
] as const)('preserves a scattered $axis selection in the shared menu and retargets an outside click', async ({ axis, maximised }) => {
  const user = userEvent.setup();
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  const sheet = sheetDocument({ id: 's', name: 'Inputs', rowCount: 4, columnCount: 4 });
  const [first, second, third, fourth] = sheet.content[axis === 'row' ? 'rows' : 'columns'];
  render(<App initialWorkbook={workbookWithSheets([sheet])} />);
  measuredElementGeometry(screen.getByTestId('workspace-surface'), { width: 800, height: 600 });
  const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
  if (maximised) fireEvent.click(within(frame).getByRole('button', { name: 'Maximise Inputs' }));
  act(() => { virtualGridGeometry(within(frame).getByTestId('sheet-frame-body'), { width: 800, height: 600 }); });
  const headers = () => within(frame).getAllByRole(`${axis}header`).filter((header) => header.hasAttribute('data-axis-id'));
  const header = (id: string) => headers().find((item) => item.dataset.axisId === id)!;
  const selected = () => headers().filter((item) => item.classList.contains('sheet-grid-axis-selected')).map((item) => item.dataset.axisId);
  const open = (id: string) => fireEvent.contextMenu(header(id));
  const remove = (label: string) => fireEvent.click(within(screen.getByRole('menu', { name: `Inputs ${axis} menu` })).getByRole('menuitem', { name: label }));

  await user.click(header(first!));
  await user.keyboard('{Control>}');
  await user.click(header(third!));
  await user.keyboard('{/Control}');
  open(second!);
  expect(selected()).toEqual([second]);
  remove(`Delete ${axis}`);
  await waitFor(() => expect(headers().map((item) => item.dataset.axisId)).toEqual([first, third, fourth]));

  await user.click(header(first!));
  await user.keyboard('{Control>}');
  await user.click(header(fourth!));
  await user.keyboard('{/Control}');
  open(first!);
  expect(selected()).toEqual([first, fourth]);
  remove(`Delete 2 ${axis}s`);
  await waitFor(() => expect(headers().map((item) => item.dataset.axisId)).toEqual([third]));
  if (maximised) expect(frame).toHaveAttribute('data-presented', 'true');
});
