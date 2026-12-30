import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { smallSheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';

it('keeps a selected range through a real frame drag and formatting command', () => {
  render(<App initialWorkbook={workbookWithSheets([smallSheetDocument({ id: 'inputs', name: 'Inputs',
    rowCount: 2, columnCount: 2, cells: { A1: '1.234', B1: '2.345', A2: '3.456', B2: '4.567' },
  })])} />);
  fireEvent.click(screen.getByRole('cell', { name: 'Inputs A1 cell' }));
  fireEvent.click(screen.getByRole('cell', { name: 'Inputs B2 cell' }), { shiftKey: true });
  const header = screen.getByTestId('sheet-frame-header');
  const pointer = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX });
    Object.assign(event, { pointerId: 17 });
    fireEvent(header, event);
  };
  pointer('pointerdown', 0);
  for (let frame = 1; frame <= 5; frame++) pointer('pointermove', frame * 10);
  pointer('pointerup', 50);
  expect(screen.getByTestId('sheet-frame')).toHaveAttribute('data-position-x', '50');
  for (const cell of screen.getAllByRole('cell')) expect(cell).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Number format' }));
  for (const [key, value] of [['A1', '1.23'], ['B1', '2.35'], ['A2', '3.46'], ['B2', '4.57']]) {
    expect(screen.getByRole('cell', { name: `Inputs ${key} cell` })).toHaveTextContent(value!);
  }
});
