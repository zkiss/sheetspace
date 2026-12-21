import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { setup } from '@test-support/workspaceActionCommands';
import { validateFormattingSelection } from '@workbook/read/formattingSelection';
import { summarizeFormatting } from '@workbook/read/formattingSummary';

function rowFormat() {
  const { command, hook, props, sheet, cell } = setup();
  const [row] = sheet.content.rows;
  const selection = { mode: 'rows' as const, anchor: cell, extent: cell };
  const descriptor = validateFormattingSelection(sheet, selection);
  if (!descriptor.valid) throw new Error('The fixture must select an existing row.');
  const summary = summarizeFormatting(descriptor, { rows: { [row!]: { numberFormat: { kind: 'percent', precision: 2 }, fillColor: '#aaaaaa' } }, columns: {}, cells: {} });
  props.selection = selection;
  props.formatting = { descriptor, summary, customColours: [] };
  const write = vi.fn();
  props.commands.writeNumberFormats = write;
  hook.rerender();
  return { command, hook, props, sheet, row, write };
}

it('clears an explicit row fill without overwriting any other formatting', () => {
  const { command, sheet, row, write } = rowFormat();
  act(() => command('reset-fillColor').run());
  expect(write).toHaveBeenCalledExactlyOnceWith(sheet.id, [{ scope: 'row', targetId: row, properties: { fillColor: null } }]);
});

it('shows the current percentage precision and saves a validated new value', () => {
  const { command, hook, props, sheet, row, write } = rowFormat();
  act(() => command('precision').run());
  render(<>{hook.result.current.panel?.content}</>);
  const precision = screen.getByRole('spinbutton', { name: 'Decimal places' });
  expect(precision).toHaveValue(2);
  fireEvent.change(precision, { target: { value: '3' } });
  fireEvent.submit(precision.closest('form')!);
  expect(write).toHaveBeenCalledExactlyOnceWith(sheet.id, [{ scope: 'row', targetId: row, properties: { numberFormat: { kind: 'percent', precision: 3 } } }]);
  expect(props.closePalette).toHaveBeenCalledOnce();
});

it.each([
  ['text-colour', 'textColor', 'automatic'],
  ['fill-colour', 'fillColor', 'none'],
] as const)('uses the property-specific default for %s', (action, property, value) => {
  const { command, hook, sheet, row, write } = rowFormat();
  act(() => command(action).run());
  render(<>{hook.result.current.panel?.content}</>);
  fireEvent.click(screen.getByRole('button', { name: 'No colour' }));
  expect(write).toHaveBeenCalledExactlyOnceWith(sheet.id, [{ scope: 'row', targetId: row, properties: { [property]: value } }]);
});

it('keeps the precision panel open and explains rejected non-integer input', () => {
  const { command, hook, props, write } = rowFormat();
  act(() => command('precision').run());
  render(<>{hook.result.current.panel?.content}</>);
  const precision = screen.getByRole('spinbutton', { name: 'Decimal places' });
  fireEvent.change(precision, { target: { value: '2.5' } });
  fireEvent.submit(precision.closest('form')!);
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid whole number for Decimal places');
  expect(write).not.toHaveBeenCalled();
  expect(props.closePalette).not.toHaveBeenCalled();
});
