import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { measuredElementGeometry } from '@test-support/domGeometry';
import { formattingSelection } from '@test-support/formattingProjection';
import { formattingWorkspaceProps } from '@test-support/formattingWorkspace';
import { smallSheetDocument } from '@test-support/workbookFactories';
import { Workspace } from './Workspace';

afterEach(() => vi.unstubAllGlobals());

function setup(maximise = true) {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const sheet = smallSheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2 });
  const props = formattingWorkspaceProps(sheet, formattingSelection(sheet, 'cells'));
  render(<><Workspace {...props} /><textarea aria-label="Sheet editor" data-workspace-sheet-editor="sheet" />
    <textarea aria-label="Foreign editor" data-workspace-sheet-editor="other" /></>);
  const surface = screen.getByTestId('workspace-surface');
  measuredElementGeometry(surface, { width: 800, height: 600 });
  const frame = screen.getByRole('article', { name: 'Sheet Sheet' });
  if (maximise) {
    fireEvent.click(within(frame).getByRole('button', { name: 'Maximise Sheet' }), { detail: 1 });
    expect(frame).toHaveAttribute('data-presented', 'true');
  }
  return {
    frame, surface, body: within(frame).getByTestId('sheet-frame-body'), grid: within(frame).getByTestId('sheet-grid'),
    editor: screen.getByRole('textbox', { name: 'Sheet editor' }),
    foreign: screen.getByRole('textbox', { name: 'Foreign editor' }),
  };
}

function pinch(target: HTMLElement, type: string, scale: number) {
  return fireEvent(target, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 40, clientY: 80 }));
}

it('reserves ordinary scroll and foreign pinch for their owners while zooming an owned maximised editor', () => {
  const { surface, body, grid, editor, foreign } = setup();
  const viewportScale = surface.dataset.viewportScale;
  const frameTransform = body.style.transform;

  expect(fireEvent.wheel(grid, { deltaY: 5 })).toBe(true);
  expect(fireEvent.wheel(foreign, { deltaY: 5, ctrlKey: true })).toBe(true);
  expect(pinch(foreign, 'gesturestart', 1)).toBe(true);
  expect(pinch(foreign, 'gesturechange', 1.5)).toBe(true);
  expect(body.style.transform).toBe(frameTransform);

  editor.focus();
  expect(fireEvent.wheel(editor, { deltaY: 5, ctrlKey: true })).toBe(false);
  expect(body.style.transform).not.toBe(frameTransform);
  const afterWheel = body.style.transform;
  expect(pinch(editor, 'gesturechange', 1.5)).toBe(true);
  expect(pinch(editor, 'gesturestart', 1)).toBe(false);
  expect(pinch(editor, 'gesturechange', Number.NaN)).toBe(true);
  expect(pinch(editor, 'gesturechange', 0)).toBe(true);
  expect(body.style.transform).toBe(afterWheel);
  expect(pinch(editor, 'gesturechange', 1.5)).toBe(false);
  expect(body.style.transform).not.toBe(afterWheel);
  expect(pinch(editor, 'gestureend', 1.5)).toBe(false);
  expect(pinch(editor, 'gestureend', 1.5)).toBe(true);
  expect(editor).toHaveFocus();
  expect(surface.dataset.viewportScale).toBe(viewportScale);
});

it.each(['Escape', 'blur', 'hidden'] as const)('retires maximised pinch ownership on %s, matching canvas gestures', (ending) => {
  const { body, grid } = setup();
  pinch(grid, 'gesturestart', 1);
  pinch(grid, 'gesturechange', 1.5);
  const zoom = body.style.transform;
  if (ending === 'Escape') fireEvent.keyDown(grid, { key: 'Escape' });
  else if (ending === 'blur') fireEvent(window, new Event('blur'));
  else {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    hidden.mockRestore();
  }
  expect(pinch(grid, 'gesturechange', 2)).toBe(true);
  expect(body.style.transform).toBe(zoom);
  pinch(grid, 'gesturestart', 1);
  pinch(grid, 'gesturechange', 1.2);
  expect(body.style.transform).not.toBe(zoom);
});

it('enters and leaves maximisation from the palette using the selected sheet', () => {
  const { frame } = setup(false);
  const launcher = screen.getByRole('button', { name: 'Command palette' });
  fireEvent.click(launcher);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Command palette' })).getByRole('button', { name: /Maximise sheet/ }));
  expect(frame).toHaveAttribute('data-presented', 'true');
  expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();

  fireEvent.click(launcher);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Command palette' })).getByRole('button', { name: /^Restore to workspace(?:\s|$)/ }));
  expect(frame).not.toHaveAttribute('data-presented');
  expect(within(frame).getByRole('button', { name: 'Maximise Sheet' })).toBeVisible();
});
