import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { workbookWithSheets, smallSheetDocument } from '@test-support/workbookFactories';
import { measuredElementGeometry } from '@test-support/domGeometry';
import { App } from './App';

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
