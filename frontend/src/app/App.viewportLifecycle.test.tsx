import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { workbookWithSheets, smallSheetDocument } from '@test-support/workbookFactories';
import { measuredElementGeometry } from '@test-support/domGeometry';
import { App } from '@test-support/testApp';

describe('workspace viewport reporting', () => {
  it('keeps the grid viewport observer on an App rerender', () => {
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe');
    try {
      const workbook = workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet' })]);
      const app = <App initialWorkbook={workbook} />;
      const { container, rerender, unmount } = render(app);
      const body = container.querySelector<HTMLElement>('.sheet-frame-body');
      expect(body).not.toBeNull();
      expect(screen.getByLabelText('Sheet Sheet')).toBeInTheDocument();
      const observations = () => observe.mock.calls.filter(([element]) => element === body).length;
      const initial = observations();
      expect(initial).toBeGreaterThan(0);

      rerender(<App initialWorkbook={workbook} />);

      expect(observations()).toBe(initial);
      act(() => { measuredElementGeometry(body!, { width: 240, height: 160 }); });
      body!.scrollLeft = 10;
      body!.scrollTop = 20;
      fireEvent.scroll(body!);
      expect(observations()).toBe(initial);
      unmount();
    } finally {
      observe.mockRestore();
    }
  });
});

it('fits once on load and exposes the same action on toolbar and background without refitting on resize', () => {
  const workbook = workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet', position: { x: -500, y: 200 } })]);
  render(<App initialWorkbook={workbook} />);
  const surface = screen.getByTestId('workspace-surface');
  act(() => { measuredElementGeometry(surface, { width: 800, height: 600 }); });
  const initial = [surface.dataset.viewportX, surface.dataset.viewportY, surface.dataset.viewportScale];
  expect(initial).not.toEqual(['0', '0', '1']);
  expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
  act(() => { measuredElementGeometry(surface, { width: 500, height: 400 }); });
  expect([surface.dataset.viewportX, surface.dataset.viewportY, surface.dataset.viewportScale]).toEqual(initial);
  fireEvent.contextMenu(surface, { clientX: 30, clientY: 40 });
  const menu = screen.getByRole('menu', { name: 'Workspace menu' });
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Show all sheets' }));
  const afterMenu = [surface.dataset.viewportX, surface.dataset.viewportY, surface.dataset.viewportScale];
  expect(afterMenu).not.toEqual(initial);
  fireEvent.click(screen.getByRole('button', { name: 'Show all sheets' }));
  expect([surface.dataset.viewportX, surface.dataset.viewportY, surface.dataset.viewportScale]).toEqual(afterMenu);
  fireEvent.contextMenu(screen.getByRole('cell', { name: 'Sheet A1 empty cell' }));
  expect(screen.queryByRole('menu', { name: 'Workspace menu' })).not.toBeInTheDocument();
});

it('keeps a fit flight visible to Workspace until a user pan interrupts it', () => {
  const workbook = workbookWithSheets([smallSheetDocument({ id: 'sheet', name: 'Sheet', position: { x: -500, y: 200 } })]);
  const { unmount } = render(<App initialWorkbook={workbook} />);
  const surface = screen.getByTestId('workspace-surface');
  const plane = screen.getByTestId('workspace-plane');
  act(() => { measuredElementGeometry(surface, { width: 800, height: 600 }); });
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 1000 } });
  const animation = { cancel: vi.fn(), currentTime: 40, effect: null, playState: 'finished' as AnimationPlayState, onfinish: null as (() => void) | null };
  Object.defineProperty(plane, 'animate', { configurable: true, value: () => animation });
  Object.defineProperty(plane, 'getAnimations', { configurable: true, value: () => [animation] });
  const computedStyle = window.getComputedStyle;
  const style = vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const result = computedStyle(element);
    if (element === plane) Object.defineProperty(result, 'transform', { configurable: true, value: 'matrix(1.25, 0, 0, 1.25, -500, -200)' });
    return result;
  });
  try {
    // Change the viewport before fitting so the explicit action has somewhere to fly.
    fireEvent.wheel(surface, { ctrlKey: true, deltaY: -200, clientX: 100, clientY: 80 });
    fireEvent.click(screen.getByRole('button', { name: 'Show all sheets' }));
    expect(plane).toHaveAttribute('data-navigation-motion', 'smooth');
    const staleFinish = animation.onfinish!;
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 1, buttons: 4, clientX: 100, clientY: 80 });
    Object.defineProperty(down, 'pointerId', { value: 7 });
    fireEvent(surface, down);
    expect(plane).toHaveAttribute('data-navigation-motion', 'instant');
    expect([surface.dataset.viewportX, surface.dataset.viewportY, surface.dataset.viewportScale]).toEqual(['-500', '-200', '1.25']);
    act(() => staleFinish());
    expect([surface.dataset.viewportX, surface.dataset.viewportY, surface.dataset.viewportScale]).toEqual(['-500', '-200', '1.25']);
  } finally {
    unmount();
    style.mockRestore();
    delete (document as unknown as { timeline?: unknown }).timeline;
  }
});
