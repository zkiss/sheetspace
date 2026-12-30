import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '@test-support/testApp';
import { smallSheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { measuredElementGeometry } from '@test-support/domGeometry';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { command: 'Sheet display scale…', edits: { 'Display scale (%)': 200 }, attribute: 'data-visual-scale', value: '2' },
  { command: 'Resize sheet…', edits: { Width: 500, Height: 350 }, attribute: 'data-frame-width', value: '500' },
  { command: 'Move sheet…', edits: { 'X position': -300, 'Y position': 500 }, attribute: 'data-position-x', value: '-300' },
])('restores the actual saved frame after $command and content undo while maximised', async ({ command, edits, attribute, value }) => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  const sheet = smallSheetDocument({ id: 'inputs', name: 'Inputs', position: { x: 48, y: 96 }, visualScale: 0.8, frameSize: { width: 310, height: 220 } });
  render(<App initialWorkbook={workbookWithSheets([sheet])} />);
  const surface = screen.getByTestId('workspace-surface');
  measuredElementGeometry(surface, { width: 800, height: 600 });
  const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
  fireEvent.click(within(frame).getByRole('cell', { name: 'Inputs A1 empty cell' }));
  const originalValue = frame.getAttribute(attribute);
  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  fireEvent.click(screen.getByRole('button', { name: command }));
  for (const [label, number] of Object.entries(edits)) {
    fireEvent.change(screen.getByRole('spinbutton', { name: label }), { target: { value: number } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(frame).toHaveAttribute(attribute, value));
  expect(frame).toHaveAttribute('data-presented', 'true');
  restoreAndExpectNativeCentredFrame(frame, surface);

  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  const emptyCell = within(frame).getByRole('cell', { name: 'Inputs A1 empty cell' });
  fireEvent.click(emptyCell);
  fireEvent.keyDown(emptyCell, { key: 'F2' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Inputs A1 editor' }), { target: { value: 'changed' } });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Inputs A1 editor' }), { key: 'Enter' });
  await waitFor(() => expect(within(frame).getByRole('cell', { name: 'Inputs A1 cell' })).toHaveTextContent('changed'));
  await waitFor(() => expect(screen.getByRole('status', { name: 'All changes saved' })).toBeInTheDocument());
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
  await waitFor(() => expect(within(frame).getByRole('cell', { name: 'Inputs A1 empty cell' })).not.toHaveTextContent('changed'));
  expect(frame).toHaveAttribute(attribute, value);
  expect(frame).toHaveAttribute('data-presented', 'true');
  restoreAndExpectNativeCentredFrame(frame, surface);

  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
  await waitFor(() => expect(frame.getAttribute(attribute)).toBe(originalValue));
  expect(within(frame).getByRole('cell', { name: 'Inputs A1 empty cell' })).toBeInTheDocument();
  expect(frame).toHaveAttribute('data-presented', 'true');
  restoreAndExpectNativeCentredFrame(frame, surface);

  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true });
  await waitFor(() => expect(frame).toHaveAttribute(attribute, value));
  expect(within(frame).getByRole('cell', { name: 'Inputs A1 empty cell' })).toBeInTheDocument();
  expect(frame).toHaveAttribute('data-presented', 'true');
  restoreAndExpectNativeCentredFrame(frame, surface);
});

function restoreAndExpectNativeCentredFrame(frame: HTMLElement, surface: HTMLElement) {
  fireEvent.click(screen.getByRole('button', { name: 'Restore to workspace' }));
  expect(frame).not.toHaveAttribute('data-presented');
  const scale = Number(surface.dataset.viewportScale);
  expect(scale * Number(frame.dataset.visualScale)).toBeCloseTo(1);
  expect(Number(surface.dataset.viewportX) + Number(frame.dataset.positionX) * scale).toBeCloseTo((800 - Number(frame.dataset.frameWidth)) / 2);
  expect(Number(surface.dataset.viewportY) + Number(frame.dataset.positionY) * scale).toBeCloseTo((600 - Number(frame.dataset.frameHeight)) / 2);
}

it('opens and dismisses grid context menus without leaving the maximised sheet', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  const sheet = smallSheetDocument({ id: 'inputs', name: 'Inputs', cells: { A1: 'keep' } });
  render(<App initialWorkbook={workbookWithSheets([sheet])} />);
  const surface = screen.getByTestId('workspace-surface');
  measuredElementGeometry(surface, { width: 800, height: 600 });
  const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
  fireEvent.click(within(frame).getByRole('button', { name: 'Maximise Inputs' }));

  const cell = within(frame).getByRole('cell', { name: 'Inputs A1 cell' });
  fireEvent.contextMenu(cell);
  expect(within(screen.getByRole('menu', { name: 'Inputs cell menu' })).getByRole('menuitem', { name: 'Edit or inspect cell formula' })).toBeEnabled();
  fireEvent.keyDown(cell, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(frame).toHaveAttribute('data-presented', 'true');

  fireEvent.contextMenu(within(frame).getByRole('rowheader', { name: /^1 Resize/ }));
  expect(within(screen.getByRole('menu', { name: 'Inputs row menu' })).getByRole('menuitem', { name: 'Row height…' })).toBeEnabled();
  fireEvent.pointerDown(cell);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();

  fireEvent.contextMenu(within(frame).getByRole('columnheader', { name: /^A Resize/ }));
  const sort = within(screen.getByRole('menu', { name: 'Inputs column menu' })).getByRole('menuitem', { name: 'Sort by this column…' });
  fireEvent.pointerDown(sort);
  expect(sort).toBeInTheDocument();
  fireEvent.click(sort);
  expect(screen.getByRole('dialog', { name: 'Sort Inputs' })).toBeInTheDocument();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  fireEvent.contextMenu(surface);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.contextMenu(cell);
  fireEvent.click(screen.getByRole('button', { name: 'Restore to workspace' }));
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(frame).not.toHaveAttribute('data-presented');
});
