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

it('exposes Reset and move commands in the palette without the removed formatting and clear commands', () => {
  const { hook } = rowFormat();
  const items = hook.result.current.commands;
  expect(items.filter(({ label }) => label.startsWith('Reset ')).map(({ label }) => label)).toEqual(expect.arrayContaining([
    'Reset number format', 'Reset bold', 'Reset horizontal alignment', 'Reset text colour', 'Reset fill colour',
  ]));
  expect(items.map(({ id }) => id)).toEqual(expect.arrayContaining(['move-row-up', 'move-row-down', 'move-column-left', 'move-column-right']));
  expect(items.map(({ label }) => label)).not.toEqual(expect.arrayContaining(['Format selection', 'Clear cell contents']));
});

it('routes a grid reset to the clicked sheet rather than the selected sheet, and ignores a deleted sheet', () => {
  const { hook, props, sheet, write } = rowFormat();
  const other = { ...sheet, id: 'other', presentation: { ...sheet.presentation, formatOverrides: { rows: { [sheet.content.rows[0]!]: { fillColor: '#aaaaaa' as const } }, columns: {}, cells: {} } } };
  props.commands.currentWorkbook = () => ({ documents: { [sheet.id]: sheet, [other.id]: other } }) as ReturnType<typeof props.commands.currentWorkbook>;
  hook.rerender();
  const target = { kind: 'row' as const, axisId: other.content.rows[0]! };
  act(() => hook.result.current.gridMenuFormattingReset('reset-fillColor', other, target)!.run());
  expect(write).toHaveBeenCalledExactlyOnceWith(other.id, [{ scope: 'row', targetId: target.axisId, properties: { fillColor: null } }]);
  props.commands.currentWorkbook = () => ({ documents: { [sheet.id]: sheet } }) as ReturnType<typeof props.commands.currentWorkbook>;
  act(() => hook.result.current.gridMenuFormattingReset('reset-fillColor', other, target)!.run());
  expect(write).toHaveBeenCalledOnce();
});

it('offers Reset only for properties with an override at the chosen scope', () => {
  const { command, hook, props, sheet, row } = rowFormat();
  const styled = { ...sheet, presentation: { ...sheet.presentation, formatOverrides: {
    rows: { [row!]: { fillColor: '#aaaaaa' as const } }, columns: {}, cells: {},
  } } };
  const target = { kind: 'row' as const, axisId: row! };
  expect(command('reset-fillColor').unavailable).toBeUndefined();
  expect(command('reset-fontWeight').unavailable).toBe('No local formatting to reset');
  expect(hook.result.current.gridMenuFormattingReset('reset-fillColor', styled, target)?.unavailable).toBeUndefined();
  expect(hook.result.current.gridMenuFormattingReset('reset-fontWeight', styled, target)?.unavailable).toBe('No local formatting to reset');
  const cellTarget = { kind: 'cell' as const, rowId: row!, columnId: sheet.content.columns[0]!, selected: true };
  expect(hook.result.current.gridMenuFormattingReset('reset-fillColor', styled, cellTarget)?.unavailable).toBe('No local formatting to reset');
  props.commands.writeNumberFormats = vi.fn().mockReturnValue({ ok: false, reason: 'invalid-number-format' });
  hook.rerender();
  act(() => command('bold').run());
  expect(props.onFeedback).toHaveBeenLastCalledWith('The command was not applied: invalid-number-format.');
  act(() => hook.result.current.executeAndReport(() => props.commands.writeNumberFormats(sheet.id, [])));
  expect(props.onFeedback).toHaveBeenLastCalledWith('The command was not applied: invalid-number-format.');
});
