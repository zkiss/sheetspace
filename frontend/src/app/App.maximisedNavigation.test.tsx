import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { measuredElementGeometry, virtualGridGeometry } from '@test-support/domGeometry';
import { sheetDocument, workbookWithLegacyFormulaFixtures } from '@test-support/workbookFactories';
import { App } from '@test-support/testApp';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup(empty = false, reducedMotion = true) {
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion, addEventListener: () => {}, removeEventListener: () => {} }));
  const inputs = sheetDocument({ id: 'inputs', name: 'Inputs', rowCount: empty ? 0 : 5, columnCount: empty ? 0 : 3,
    position: { x: 500, y: 100 }, visualScale: 0.8, zIndex: 7 });
  const outputs = sheetDocument({ id: 'outputs', name: 'Outputs', rowCount: 2, columnCount: 1, cells: { A1: '=SUM(@inputs!B[3]:C[5])' } });
  render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([inputs, outputs])} />);
  measuredElementGeometry(screen.getByTestId('workspace-surface'), { width: 800, height: 600 });
  const source = screen.getByRole('article', { name: 'Sheet Outputs' });
  const destination = screen.getByRole('article', { name: 'Sheet Inputs' });
  act(() => {
    virtualGridGeometry(within(source).getByTestId('sheet-frame-body'), { width: 800, height: 600 });
    virtualGridGeometry(within(destination).getByTestId('sheet-frame-body'), { width: 800, height: 600 });
  });
  fireEvent.click(within(source).getByRole('cell', { name: 'Outputs A1 cell' }));
  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  return { source, destination };
}

function followRange(source: HTMLElement) {
  const cell = within(source).getByRole('cell', { name: 'Outputs A1 cell' });
  fireEvent.keyDown(cell, { key: 'F2' });
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Outputs A1 editor' });
  editor.setSelectionRange(8, 8);
  fireEvent.keyDown(editor, { key: 'F4' });
}

it('transfers the retained grid for a reference range and restores both destinations through history', async () => {
  const { source, destination } = setup();
  const grid = within(destination).getByTestId('sheet-grid');
  followRange(source);
  await waitFor(() => expect(destination).toHaveAttribute('data-presented', 'true'));
  const anchor = within(destination).getByRole('cell', { name: 'Inputs B3 empty cell' });
  await waitFor(() => expect(anchor).toHaveFocus());
  expect(within(destination).getByRole('cell', { name: 'Inputs C5 empty cell' })).toHaveAttribute('data-navigation-highlight', 'true');
  expect(within(destination).getByTestId('sheet-grid')).toBe(grid);
  expect(destination).toHaveAttribute('data-position-x', '500');
  expect(destination).toHaveAttribute('data-visual-scale', '0.8');
  expect(destination).toHaveAttribute('data-z-index', '7');
  fireEvent.keyDown(anchor, { key: 'ArrowLeft', altKey: true });
  await waitFor(() => expect(source).toHaveAttribute('data-presented', 'true'));
  await waitFor(() => expect(within(source).getByRole('cell', { name: 'Outputs A1 cell' })).toHaveFocus());
  fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true });
  await waitFor(() => expect(destination).toHaveAttribute('data-presented', 'true'));
  await waitFor(() => expect(within(destination).getByRole('cell', { name: 'Inputs C5 empty cell' })).toHaveFocus());
  expect(anchor).toHaveAttribute('data-reference-selected', 'true');
});

it.each([false, true])('transfers sheet search including an empty destination (empty=%s)', async (empty) => {
  const { source, destination } = setup(empty);
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  fireEvent.click(screen.getByRole('button', { name: /Go to sheet…/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Inputs' }));
  await waitFor(() => expect(destination).toHaveAttribute('data-presented', 'true'));
  expect(source).not.toHaveAttribute('data-presented');
  if (!empty) await waitFor(() => expect(within(destination).getByRole('cell', { name: 'Inputs A1 empty cell' })).toHaveFocus());
  fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
  await waitFor(() => expect(source).toHaveAttribute('data-presented', 'true'));
});

it('reveals content undo on another maximised sheet without adding an explicit navigation destination', async () => {
  const { source, destination } = setup();
  const cell = within(source).getByRole('cell', { name: 'Outputs A1 cell' });
  fireEvent.keyDown(cell, { key: 'F2' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Outputs A1 editor' }), { target: { value: 'changed' } });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Outputs A1 editor' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  fireEvent.click(screen.getByRole('button', { name: /Go to sheet…/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Inputs' }));
  await waitFor(() => expect(destination).toHaveAttribute('data-presented', 'true'));
  await waitFor(() => expect(within(destination).getByRole('cell', { name: 'Inputs A1 empty cell' })).toHaveFocus());
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
  await waitFor(() => expect(source).toHaveAttribute('data-presented', 'true'));
  expect(cell).not.toHaveTextContent('changed');
  expect(source).toHaveAttribute('data-position-x', '0');
  await waitFor(() => expect(cell).toHaveFocus());
  expect(cell).toHaveAttribute('data-active-cell', 'true');
  expect(destination.querySelector('[data-active-cell="true"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Bold: one effective value; inherited/ }));
  await waitFor(() => expect(cell).toHaveStyle({ 'font-weight': '700' }));
  expect(within(destination).getByRole('cell', { name: 'Inputs A1 empty cell' })).toHaveStyle({ 'font-weight': '400' });
  fireEvent.keyDown(cell, { key: 'ArrowDown' });
  const next = within(source).getByRole('cell', { name: 'Outputs A2 empty cell' });
  await waitFor(() => expect(next).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  fireEvent.click(screen.getByRole('button', { name: /Sheet display scale…/ }));
  expect(screen.getByRole('spinbutton', { name: 'Display scale (%)' })).toHaveValue(100);
  fireEvent.keyDown(screen.getByRole('spinbutton', { name: 'Display scale (%)' }), { key: 'Escape' });
  fireEvent.keyDown(next, { key: 'F2' });
  expect(screen.getByRole('textbox', { name: 'Outputs A2 editor' })).toHaveFocus();
});

it.each([
  ['source restoration', 'direct'], ['target entry', 'direct'],
  ['source restoration', 'focused'], ['target entry', 'focused'],
  ['source restoration', 'delayed'], ['target entry', 'delayed'],
] as const)('adopts displayed geometry when Restore interrupts %s (%s activation)', async (stage, activation) => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  await act(async () => { vi.advanceTimersByTime(8); });
  followRange(source);
  if (stage === 'target entry') {
    for (let frame = 0; frame < 100 && !destination.hasAttribute('data-presented'); frame++) {
      await act(async () => { vi.advanceTimersByTime(16); });
    }
  }
  await act(async () => { vi.advanceTimersByTime(32); });
  const presented = stage === 'source restoration' ? source : destination;
  const body = within(presented).getByTestId('sheet-frame-body');
  expect(presented).toHaveAttribute('data-presented', 'true');
  const geometry = [presented.style.cssText, body.style.cssText];
  const restore = screen.getByRole('button', { name: 'Restore to workspace' });
  if (activation !== 'direct') {
    act(() => restore.focus());
    expect(presented).toHaveAttribute('data-presented', 'true');
    expect([presented.style.cssText, body.style.cssText]).toEqual(geometry);
  }
  if (activation === 'delayed') await finishTransfer();
  const activationGeometry = [presented.style.width, presented.style.height, body.style.cssText];
  expect(restore).toHaveAccessibleName('Restore to workspace');
  // Explicit focus plus click models keyboard-generated activation; keyDown alone has no native default in jsdom.
  fireEvent.click(restore);
  expect([presented.style.width, presented.style.height, body.style.cssText]).toEqual(activationGeometry);
  await finishTransfer();
  expect(source).not.toHaveAttribute('data-presented');
  expect(destination).not.toHaveAttribute('data-presented');
  const surface = screen.getByTestId('workspace-surface');
  const scale = 1 / Number(presented.dataset.visualScale);
  expect(Number(surface.dataset.viewportScale)).toBeCloseTo(scale);
  expect(Number(surface.dataset.viewportX) + Number(presented.dataset.positionX) * scale).toBeCloseTo((800 - Number(presented.dataset.frameWidth)) / 2);
  expect(Number(surface.dataset.viewportY) + Number(presented.dataset.positionY) * scale).toBeCloseTo((600 - Number(presented.dataset.frameHeight)) / 2);
  expect(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!).toBeInTheDocument();
  expect(destination.querySelector('[data-navigation-highlight="true"]')).toBeNull();
  expect(destination.contains(document.activeElement)).toBe(false);

  fireEvent.click(within(source).getByRole('cell', { name: 'Outputs A1 cell' }));
  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  await finishTransfer();
  followRange(source);
  await finishTransfer();
  expect(destination).toHaveAttribute('data-presented', 'true');
  expect(within(destination).getByRole('cell', { name: 'Inputs B3 empty cell' })).toHaveFocus();
});

it('ignores a stale maximised pinch after Back admits a new presentation transfer', async () => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  followRange(source);
  await finishTransfer();
  const grid = within(destination).getByTestId('sheet-grid');
  const body = within(destination).getByTestId('sheet-frame-body');
  const pinch = (type: string, scale: number) =>
    fireEvent(grid, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 40, clientY: 80 }));
  pinch('gesturestart', 1);
  pinch('gesturechange', 1.2);
  const firstZoom = body.style.transform;
  pinch('gesturechange', 1.4);
  expect(body.style.transform).not.toBe(firstZoom);
  fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
  await act(async () => { vi.advanceTimersByTime(32); });
  expect(destination).toHaveAttribute('data-presented', 'true');
  pinch('gesturechange', 1.6);
  pinch('gestureend', 1.6);
  await finishTransfer();
  expect(source).toHaveAttribute('data-presented', 'true');
  expect(destination).not.toHaveAttribute('data-presented');
  expect(within(source).getByRole('cell', { name: 'Outputs A1 cell' })).toHaveFocus();
});

function useAnimationClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
}

it('does not let an interrupted content undo replace newer visible selection or focus', async () => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  const cell = within(source).getByRole('cell', { name: 'Outputs A1 cell' });
  fireEvent.keyDown(cell, { key: 'F2' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Outputs A1 editor' }), { target: { value: 'changed' } });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Outputs A1 editor' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  fireEvent.click(screen.getByRole('button', { name: /Go to sheet…/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Inputs' }));
  await finishTransfer();
  const current = within(destination).getByRole('cell', { name: 'Inputs A1 empty cell' });
  expect(current).toHaveFocus();
  fireEvent.keyDown(current, { key: 'z', ctrlKey: true });
  await act(async () => { vi.advanceTimersByTime(32); });
  fireEvent.keyDown(current, { key: 'ArrowDown' });
  await finishTransfer();
  const newer = within(destination).getByRole('cell', { name: 'Inputs A2 empty cell' });
  expect(newer).toHaveAttribute('data-active-cell', 'true');
  expect(newer).toHaveFocus();
  expect(source).not.toHaveAttribute('data-presented');
  expect(source.querySelector('[data-active-cell="true"]')).toBeNull();
});

it.each(['blur', 'new zoom'] as const)('focus alone preserves target entry and yields to %s', async (next) => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  followRange(source);
  for (let frame = 0; frame < 100 && !destination.hasAttribute('data-presented'); frame++) {
    await act(async () => { vi.advanceTimersByTime(16); });
  }
  const restore = screen.getByRole('button', { name: 'Restore to workspace' });
  act(() => restore.focus());
  if (next === 'blur') act(() => restore.blur());
  else {
    fireEvent.wheel(within(destination).getByTestId('sheet-frame-body'), { deltaY: 100, ctrlKey: true });
    fireEvent.click(restore);
  }
  await finishTransfer();
  if (next === 'blur') {
    expect(destination).toHaveAttribute('data-presented', 'true');
    expect(destination.querySelector('[data-navigation-highlight="true"]')).toBeNull();
    expect(destination.contains(document.activeElement)).toBe(false);
  } else {
    expect(destination).toHaveAttribute('data-presented', 'true');
    expect(restore).toHaveFocus();
  }
});

async function finishTransfer() {
  for (let stage = 0; stage < 5; stage++) {
    await act(async () => { vi.advanceTimersByTime(1000); });
  }
}

it('does not let a delayed Restore cancel newer canvas history after adopted restoration finishes', async () => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  followRange(source);
  await finishTransfer();
  fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
  await act(async () => { vi.advanceTimersByTime(32); });
  const restore = screen.getByRole('button', { name: 'Restore to workspace' });
  act(() => restore.focus());
  await finishTransfer();
  expect(source).not.toHaveAttribute('data-presented');
  fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true });
  fireEvent.click(restore);
  await finishTransfer();
  expect(destination).not.toHaveAttribute('data-presented');
  expect(within(destination).getByRole('cell', { name: 'Inputs C5 empty cell' })).toHaveFocus();
});

it('completes an animated reference transfer when no newer grid input claims ownership', async () => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  followRange(source);
  await finishTransfer();
  expect(destination).toHaveAttribute('data-presented', 'true');
  expect(within(destination).getByRole('cell', { name: 'Inputs B3 empty cell' })).toHaveFocus();
});

it.each(['click', 'keyboard', 'extend', 'pointer'] as const)('retires an animated reference transfer before accepting newer %s selection', async (input) => {
  useAnimationClock();
  const { source, destination } = setup(false, false);
  await finishTransfer();
  followRange(source);
  await act(async () => { vi.advanceTimersByTime(32); });
  const next = within(source).getByRole('cell', { name: 'Outputs A2 empty cell' });
  if (input === 'keyboard') fireEvent.keyDown(within(source).getByRole('cell', { name: 'Outputs A1 cell' }), { key: 'ArrowDown' });
  else if (input === 'pointer') {
    fireEvent(next, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 60, clientY: 70 }));
    fireEvent(next, new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 60, clientY: 70 }));
  } else fireEvent.click(next, { shiftKey: input === 'extend' });
  expect(next).toHaveAttribute('data-active-cell', 'true');

  await finishTransfer();
  expect(destination).not.toHaveAttribute('data-presented');
  expect(next).toHaveAttribute('data-active-cell', 'true');
  expect(destination.contains(document.activeElement)).toBe(false);
  expect(destination.querySelector('[data-navigation-highlight="true"]')).toBeNull();

  fireEvent.click(within(source).getByRole('cell', { name: 'Outputs A1 cell' }));
  fireEvent.click(document.querySelector<HTMLButtonElement>('.sheet-frame-active .sheet-frame-maximise')!, { detail: 1 });
  await finishTransfer();
  followRange(source);
  await finishTransfer();
  expect(destination).toHaveAttribute('data-presented', 'true');
  expect(within(destination).getByRole('cell', { name: 'Inputs B3 empty cell' })).toHaveFocus();
});

it('keeps Show all sheets equally unavailable from the toolbar and palette while maximised', async () => {
  const { source } = setup();
  await waitFor(() => expect(source).toHaveAttribute('data-presented', 'true'));
  expect(screen.getByRole('button', { name: 'Show all sheets' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
  const palette = screen.getByRole('dialog', { name: 'Command palette' });
  expect(within(palette).queryByRole('button', { name: 'Show all sheets' })).not.toBeInTheDocument();
  fireEvent.change(within(palette).getByRole('combobox'), { target: { value: 'show all sheets' } });
  expect(within(palette).getByRole('button', { name: /Show all sheets/ })).toBeDisabled();
  expect(within(palette).getByText('Restore to workspace first')).toBeInTheDocument();
});
