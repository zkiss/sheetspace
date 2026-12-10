import { StrictMode, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { measuredElementGeometry } from '@test-support/domGeometry';
import { WorkspaceSurface } from './WorkspaceSurface';
import { useWorkspaceController } from './useWorkspaceController';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup(transform = 'matrix(1.25, 0, 0, 1.25, -500, -200)', shouldRenderPanViewport?: () => boolean) {
  let controller: ReturnType<typeof useWorkspaceController>;
  let reveal: () => void;
  let restore: () => void;
  let finishMotion: () => void;
  function Harness() {
    controller = useWorkspaceController({ onCreateSheet: vi.fn(), onClearSelection: vi.fn(), shouldRenderPanViewport });
    const [moving, setMoving] = useState(false);
    reveal = () => {
      setMoving(true);
      controller.navigateToTarget({ left: 2000, top: 1000, right: 2200, bottom: 1100 });
    };
    restore = () => controller.restoreViewport({ x: -300, y: -100, scale: 1.1 });
    finishMotion = () => setMoving(false);
    return <WorkspaceSurface
      hasSheets
      isPanningWorkspace={controller.isPanningWorkspace}
      navigationMotion={(moving || controller.navigationMotion) && !controller.navigationInterrupted && !controller.isPanningWorkspace}
      onContextMenu={controller.handleWorkspaceContextMenu}
      viewport={controller.viewport}
      workspacePlaneRef={controller.workspacePlaneRef}
      workspaceSurfaceRef={controller.workspaceSurfaceRef}
    ><div data-sheet-id="sheet" data-workspace-sheet-frame><div role="cell" tabIndex={0}>Cell</div></div></WorkspaceSurface>;
  }
  render(<StrictMode><Harness /></StrictMode>);
  const surface = screen.getByTestId('workspace-surface');
  const plane = screen.getByTestId('workspace-plane');
  act(() => { measuredElementGeometry(surface, { width: 800, height: 600 }); });
  act(() => reveal());
  expect(plane).toHaveAttribute('data-navigation-motion', 'smooth');
  expect(controller!.viewport).not.toEqual({ x: -500, y: -200, scale: 1.25 });
  const computedStyle = window.getComputedStyle;
  const sample = vi.fn(() => transform);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = computedStyle(element);
    if (element === plane) Object.defineProperty(style, 'transform', { get: sample, configurable: true });
    return style;
  });
  return { surface, plane, sample, restore: () => restore(), reveal: () => reveal(), finishMotion: () => finishMotion(), state: () => controller! };
}

function pointer(target: Element, type: string, button: number, clientX = 100, clientY = 80) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button,
    buttons: button === 1 ? 4 : 1, clientX, clientY });
  Object.defineProperty(event, 'pointerId', { value: 7 });
  fireEvent(target, event);
}

function gesture(type: string, scale: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { scale, clientX: 100, clientY: 80 });
  fireEvent(screen.getByRole('cell'), event);
}

describe('interrupting displayed reference navigation motion', () => {
  it.each(['pan', 'zoom'] as const)('freezes the painted %s preview before cancelling its pending publications', (kind) => {
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const callbacks: FrameRequestCallback[] = [];
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callbacks.push(callback); return callbacks.length; });
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const { surface, plane, state, sample } = setup();
    if (kind === 'pan') {
      pointer(surface, 'pointerdown', 1);
      pointer(surface, 'pointermove', 1, 130, 60);
    } else {
      act(() => state().zoomWorkspaceBy(1.5, { x: 100, y: 80 }));
    }
    act(() => callbacks[callbacks.length - 1](1));
    const expected = kind === 'pan'
      ? { x: -470, y: -220, scale: 1.25 }
      : { x: -800, y: -340, scale: 1.875 };
    expect(plane.style.transform).toBe(`translate(${expected.x}px, ${expected.y}px) scale(${expected.scale})`);
    expect(state().viewport).not.toEqual(expected);
    sample.mockImplementation(() => `matrix(${expected.scale}, 0, 0, ${expected.scale}, ${expected.x}, ${expected.y})`);
    if (kind === 'pan') pointer(surface, 'pointermove', 1, 140, 60);
    else act(() => state().zoomWorkspaceBy(1.1, { x: 100, y: 80 }));
    const stale = callbacks[callbacks.length - 1];
    const cancellationsBeforeFreeze = cancel.mock.calls.length;
    let frozen = state().viewport;
    act(() => { frozen = state().freezeDisplayedViewport(); });
    expect(frozen).toEqual(expected);
    expect(state().viewport).toEqual(expected);
    expect(cancel.mock.calls.length).toBeGreaterThan(cancellationsBeforeFreeze);
    expect(sample.mock.invocationCallOrder[sample.mock.invocationCallOrder.length - 1]).toBeLessThan(cancel.mock.invocationCallOrder[cancel.mock.invocationCallOrder.length - 1]);
    act(() => { stale(1000); vi.runAllTimers(); });
    expect(state().viewport).toEqual(expected);
    expect(plane.style.transform).toBe(`translate(${expected.x}px, ${expected.y}px) scale(${expected.scale})`);
  });

  it('rejects queued pan and zoom preview publications after freezing the displayed viewport', () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callbacks.push(callback); return callbacks.length; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const { surface, state } = setup();
    pointer(surface, 'pointerdown', 1);
    pointer(surface, 'pointermove', 1, 130, 60);
    act(() => state().zoomWorkspaceBy(1.5, { x: 100, y: 80 }));
    const pending = [...callbacks];
    expect(pending.length).toBeGreaterThanOrEqual(2);
    let frozen = state().viewport;
    act(() => { frozen = state().freezeDisplayedViewport(); });
    act(() => pending.forEach((callback) => callback(performance.now() + 1000)));
    expect(state().viewport).toEqual(frozen);
  });

  it('animates restored history viewports and lets a user pan interrupt them', () => {
    const { plane, surface, restore } = setup();
    act(() => restore());
    expect(plane).toHaveAttribute('data-navigation-motion', 'smooth');
    pointer(surface, 'pointerdown', 1);
    expect(plane).toHaveAttribute('data-navigation-motion', 'instant');
  });

  it('restores history viewports instantly when reduced motion is preferred', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const { finishMotion, plane, restore } = setup();
    act(() => finishMotion());
    act(() => restore());
    expect(plane).toHaveAttribute('data-navigation-motion', 'instant');
  });

  it.each([0, 1])('freezes the visible position on pan button %s without movement, then drags from it', (button) => {
    const { surface, plane, state, sample } = setup();
    const cell = screen.getByRole('cell');
    if (button === 0) fireEvent.keyDown(cell, { code: 'Space' });
    pointer(cell, 'pointerdown', button);
    expect(state().viewport).toEqual({ x: -500, y: -200, scale: 1.25 });
    expect(plane).toHaveAttribute('data-navigation-motion', 'instant');
    expect(plane.style.transform).toBe('translate(-500px, -200px) scale(1.25)');
    pointer(surface, 'pointermove', button, 130, 60);
    pointer(surface, 'pointerup', button, 130, 60);
    expect(state().viewport).toEqual({ x: -470, y: -220, scale: 1.25 });
    expect(state().isPanningWorkspace).toBe(false);
    expect(sample).toHaveBeenCalledOnce();
  });

  it('preserves displayed reference motion through batched ordinary scrolling', () => {
    const { surface, plane, state, sample, reveal } = setup();
    const destination = state().viewport;
    act(() => {
      fireEvent.wheel(surface, { deltaX: 10, deltaY: 20 });
      fireEvent.wheel(surface, { deltaX: 30, deltaY: -5 });
    });
    expect(state().viewport).toEqual(destination);
    expect(plane).toHaveAttribute('data-navigation-motion', 'smooth');
    expect(sample).not.toHaveBeenCalled();
    act(() => reveal());
    const retargetedDestination = state().viewport;
    const samplesAfterRetarget = sample.mock.calls.length;
    fireEvent.wheel(surface, { deltaX: 5, deltaY: 10 });
    expect(state().viewport).toEqual(retargetedDestination);
    expect(plane).toHaveAttribute('data-navigation-motion', 'smooth');
    expect(sample).toHaveBeenCalledTimes(samplesAfterRetarget);
  });

  it('composes explicit pan moves from the visible position and resamples on a new reveal', () => {
    const { surface, state, sample, reveal } = setup();
    pointer(surface, 'pointerdown', 1);
    act(() => {
      pointer(surface, 'pointermove', 1, 90, 60);
      pointer(surface, 'pointermove', 1, 60, 65);
    });
    pointer(surface, 'pointerup', 1);
    expect(state().viewport).toEqual({ x: -540, y: -215, scale: 1.25 });
    expect(sample).toHaveBeenCalledOnce();
    act(() => reveal());
    const samplesAfterRetarget = sample.mock.calls.length;
    pointer(surface, 'pointerdown', 1);
    pointer(surface, 'pointermove', 1, 95, 70);
    pointer(surface, 'pointerup', 1);
    expect(state().viewport).toEqual({ x: -505, y: -210, scale: 1.25 });
    expect(sample).toHaveBeenCalledTimes(samplesAfterRetarget + 1);
  });

  it.each(['ctrlKey', 'metaKey', 'pinch', 'toolbar'] as const)('anchors %s zoom to the visible workspace point across rapid inputs', (input) => {
    vi.useFakeTimers();
    const { plane, state, sample } = setup();
    if (input === 'toolbar') act(() => state().zoomWorkspace(1.875, { x: 100, y: 80 }));
    act(() => {
      if (input === 'pinch') {
        gesture('gesturestart', 1);
        gesture('gesturechange', 1.5);
        gesture('gesturechange', 2);
      } else if (input === 'toolbar') {
        state().zoomWorkspaceBy(4 / 3, { x: 100, y: 80 });
      } else {
        fireEvent.wheel(screen.getByRole('cell'), { [input]: true, deltaY: -100, clientX: 100, clientY: 80 });
        fireEvent.wheel(screen.getByRole('cell'), { [input]: true, deltaY: -100, clientX: 100, clientY: 80 });
      }
    });
    act(() => vi.advanceTimersByTime(150));
    const { x, y, scale } = state().viewport;
    expect(scale).toBeGreaterThan(1.25);
    expect((100 - x) / scale).toBeCloseTo((100 + 500) / 1.25);
    expect((80 - y) / scale).toBeCloseTo((80 + 200) / 1.25);
    if (input === 'pinch' || input === 'toolbar') expect(scale).toBeCloseTo(2.5);
    expect(plane).toHaveAttribute('data-navigation-motion', 'instant');
    expect(sample).toHaveBeenCalledOnce();
  });

  it('freezes at native pinch start before its first scale change', () => {
    const { plane, state } = setup();
    gesture('gesturestart', 1);
    expect(state().viewport).toEqual({ x: -500, y: -200, scale: 1.25 });
    expect(plane).toHaveAttribute('data-navigation-motion', 'instant');
  });

  it('accepts browser matrix3d serialization of translation and scale', () => {
    const { surface, state } = setup('matrix3d(1.25, 0, 0, 0, 0, 1.25, 0, 0, 0, 0, 1, 0, -500, -200, 0, 1)');
    pointer(surface, 'pointerdown', 1);
    pointer(surface, 'pointermove', 1, 90, 60);
    pointer(surface, 'pointerup', 1, 90, 60);
    expect(state().viewport).toEqual({ x: -510, y: -220, scale: 1.25 });
  });

  it('keeps the destination when motion has already ended', () => {
    const { surface, state, sample, finishMotion } = setup();
    const destination = state().viewport;
    act(() => finishMotion());
    pointer(surface, 'pointerdown', 1);
    pointer(surface, 'pointermove', 1, 90, 60);
    pointer(surface, 'pointerup', 1, 90, 60);
    expect(state().viewport).toEqual({ ...destination, x: destination.x - 10, y: destination.y - 20 });
    expect(sample).not.toHaveBeenCalled();
  });

  it.each(['none', 'matrix(NaN, 0, 0, 1, 0, 0)', 'matrix(0, 0, 0, 0, 0, 0)', 'matrix(1, 0)'])(
    'keeps finite logical geometry when no usable displayed transform is available: %s', (transform) => {
      const { surface, state } = setup(transform);
      const destination = state().viewport;
      pointer(surface, 'pointerdown', 1);
      pointer(surface, 'pointermove', 1, 90, 60);
      pointer(surface, 'pointerup', 1, 90, 60);
      expect(state().viewport).toEqual({ ...destination, x: destination.x - 10, y: destination.y - 20 });
    },
  );
});

it.each([true, false])('paints a large pan independently of preview publication (%s)', (renderPreview) => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ResizeObserver', undefined);
  const { surface, plane, state } = setup(undefined, () => renderPreview);
  pointer(surface, 'pointerdown', 1);
  pointer(surface, 'pointermove', 1, 300, 80);
  act(() => frames[frames.length - 1]!(performance.now() + 110));
  expect(plane.style.transform).toBe('translate(-300px, -200px) scale(1.25)');
  expect(state().viewport).toEqual({ x: renderPreview ? -300 : -500, y: -200, scale: 1.25 });
  pointer(surface, 'pointerup', 1, 300, 80);
  expect(state().viewport).toEqual({ x: -300, y: -200, scale: 1.25 });
});
