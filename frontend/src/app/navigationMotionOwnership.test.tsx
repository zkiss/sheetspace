import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useMemo, useRef } from 'react';
import { measuredElementGeometry } from '@test-support/domGeometry';
import * as motion from '@workspace/navigationViewportMotion';
import { viewportForAllSheets, viewportForTarget } from '@workspace/workspaceGeometry';
import { WorkspaceSurface } from '@workspace/WorkspaceSurface';
import { useWorkspaceController } from '@workspace/useWorkspaceController';
import { createNavigationTransport } from './navigationTransport';
import { useWorkspaceNavigationHistory } from './useWorkspaceNavigationHistory';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (document as unknown as { timeline?: unknown }).timeline;
});

function harness() {
  const setKeyframes = vi.fn();
  const updateTiming = vi.fn();
  class Effect { setKeyframes = setKeyframes; updateTiming = updateTiming; }
  vi.stubGlobal('KeyframeEffect', Effect);
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 1234 } });
  const animation = { effect: new Effect(), currentTime: 80, startTime: 0, playState: 'finished' as AnimationPlayState, onfinish: null as (() => void) | null, cancel: vi.fn() };
  const animate = vi.fn(() => animation);
  const unavailable = vi.fn();
  let rect = { left: 1000, right: 1200, top: 1000, bottom: 1200 };
  let valid = true;
  let controller!: ReturnType<typeof useWorkspaceController>;
  let history!: ReturnType<typeof useWorkspaceNavigationHistory>;
  let transport!: ReturnType<typeof createNavigationTransport>;
  const resolved = () => valid ? { target: rect } : undefined;
  function Harness() {
    controller = useWorkspaceController({ onCreateSheet: vi.fn(), onClearSelection: vi.fn() });
    const latest = useRef(controller);
    latest.current = controller;
    transport = useMemo(() => createNavigationTransport({
      currentState: () => ({ mode: 'canvas' }),
      ensureCanvas: async () => 'settled',
      ensureMaximised: async () => 'settled',
      enter: () => {},
      claimPresentation: () => () => {},
    }, {
      prepareViewportRetarget: () => latest.current.prepareViewportRetarget(),
      navigateToTarget: (target, options) => latest.current.navigateToTarget(target, options),
      restoreViewport: (viewport, settled, cancelled) => latest.current.restoreViewport(viewport, settled, cancelled),
    }, () => true, () => undefined), []);
    history = useWorkspaceNavigationHistory({
      selection: null, viewport: controller.viewport, onRestoreSelection: () => true,
      onUnavailableTarget: unavailable, restoreViewport: controller.restoreViewport,
      prepareViewportRetarget: controller.prepareViewportRetarget,
      stageDestination: transport.stageDestination,
    });
    return <WorkspaceSurface hasSheets isPanningWorkspace={controller.isPanningWorkspace}
      navigationMotion={controller.navigationMotion} viewport={controller.viewport}
      workspacePlaneRef={controller.workspacePlaneRef} workspaceSurfaceRef={controller.workspaceSurfaceRef}>{null}</WorkspaceSurface>;
  }
  const view = render(<Harness />);
  const surface = screen.getByTestId('workspace-surface');
  const plane = screen.getByTestId('workspace-plane');
  let geometry!: ReturnType<typeof measuredElementGeometry>;
  act(() => { geometry = measuredElementGeometry(surface, { width: 800, height: 600 }); });
  Object.defineProperty(plane, 'animate', { configurable: true, value: animate });
  Object.defineProperty(plane, 'getAnimations', { configurable: true, value: () => [animation] });
  const createMotion = vi.spyOn(motion, 'navigationViewportMotion');
  const navigate = (id: string) => history.startExplicitSheetNavigation(id, () => {}, (onSettled, onFailure) =>
    transport.target(id, rect, {}, { onSettled, onFailure }, resolved));
  return {
    animation, animate, createMotion, setKeyframes, unavailable, navigate, resize: geometry.resize, rerender: () => view.rerender(<Harness />),
    controller: () => controller, history: () => history, transport: () => transport,
    change: (next: typeof rect, publish = true) => { rect = next; if (publish) view.rerender(<Harness />); },
    remove: (publish = true) => { valid = false; if (publish) view.rerender(<Harness />); },
  };
}

it('hands an in-flight canvas trajectory to a second explicit navigation through history and transport', () => {
  const h = harness();
  act(() => h.navigate('a'));
  const staleFinish = h.animation.onfinish!;
  const incoming = h.createMotion.mock.results[0].value.sample(80);
  act(() => h.navigate('b'));
  expect(h.animate).toHaveBeenCalledOnce();
  expect(h.setKeyframes).toHaveBeenCalledOnce();
  expect(h.createMotion.mock.calls[1][2]).toEqual(incoming.velocity);
  expect(h.createMotion.mock.calls[1][3]).toEqual(incoming.acceleration);
  act(() => staleFinish());
  expect(h.history().pendingNavigationSheetId).toBe('b');
  act(() => h.animation.onfinish!());
  expect(h.history().pendingNavigationSheetId).toBeUndefined();
  expect(h.unavailable).not.toHaveBeenCalled();
});

it('replans the same destination when its frame changes and retires it if its identity disappears', () => {
  const h = harness();
  act(() => h.navigate('a'));
  const staleFinish = h.animation.onfinish!;
  const original = h.controller().viewport;
  h.change({ left: 2000, right: 2200, top: 1300, bottom: 1500 });
  expect(h.controller().viewport).not.toEqual(original);
  expect(h.animate).toHaveBeenCalledOnce();
  expect(h.setKeyframes).toHaveBeenCalledOnce();
  act(() => staleFinish());
  expect(h.history().pendingNavigationSheetId).toBe('a');
  const newFinish = h.animation.onfinish!;
  h.remove();
  expect(h.unavailable).toHaveBeenCalledOnce();
  expect(h.transport().activeDestination()).toBeUndefined();
  expect(h.history().pendingNavigationSheetId).toBeUndefined();
  expect(h.controller().navigationMotion).toBe(false);
  act(() => newFinish());
  expect(h.unavailable).toHaveBeenCalledOnce();
});

it('retargets Show all sheets to the latest frames and available viewport without restarting the motion', () => {
  const h = harness();
  let frames = [{ id: 'a', name: 'A', position: { x: 2000, y: 1200 }, size: { width: 200, height: 200 }, visualScale: 1, zIndex: 1 }];
  act(() => h.controller().showAllSheets(frames, true, () => frames));
  const staleFinish = h.animation.onfinish!;
  frames = [...frames, { ...frames[0], id: 'b', name: 'B', position: { x: 3000, y: 100 } }];
  h.rerender();
  expect(h.controller().viewport).toEqual(viewportForAllSheets(frames, { width: 800, height: 600 }));
  act(() => h.resize({ width: 500, height: 400 }));
  expect(h.controller().viewport).toEqual(viewportForAllSheets(frames, { width: 500, height: 400 }));
  expect(h.animate).toHaveBeenCalledOnce();
  expect(h.setKeyframes).toHaveBeenCalledTimes(2);
  act(() => staleFinish());
  expect(h.controller().navigationMotion).toBe(true);
  act(() => h.animation.onfinish!());
  expect(h.controller().navigationMotion).toBe(false);
});

it('settles the current owned destination once when reduced motion is enabled during the flyover', () => {
  vi.useFakeTimers();
  let listener = () => {};
  const preference = { matches: false,
    addEventListener: (_name: string, callback: () => void) => { listener = callback; },
    removeEventListener: () => {},
  };
  vi.stubGlobal('matchMedia', () => preference);
  const h = harness();
  act(() => h.navigate('a'));
  const staleFinish = h.animation.onfinish!;
  const destination = h.controller().viewport;
  act(() => { preference.matches = true; listener(); });
  expect(h.controller().navigationMotion).toBe(false);
  expect(h.controller().viewport).toEqual(destination);
  act(() => staleFinish());
  expect(h.history().pendingNavigationSheetId).toBe('a');
  act(() => vi.advanceTimersByTime(0));
  expect(h.history().pendingNavigationSheetId).toBeUndefined();
  expect(h.unavailable).not.toHaveBeenCalled();
});

function toggleMotionPreference() {
  let listener = () => {};
  const preference = { matches: false,
    addEventListener: (_name: string, callback: () => void) => { listener = callback; },
    removeEventListener: () => {},
  };
  vi.stubGlobal('matchMedia', () => preference);
  return (matches: boolean) => { preference.matches = matches; listener(); };
}

it('does not stop an active flight when motion is enabled, and ignores a preference change without active work', () => {
  const changePreference = toggleMotionPreference();
  const h = harness();
  act(() => changePreference(true));
  expect(h.animate).not.toHaveBeenCalled();
  act(() => changePreference(false));
  act(() => h.navigate('a'));
  act(() => changePreference(false));
  expect(h.controller().navigationMotion).toBe(true);
  expect(h.setKeyframes).not.toHaveBeenCalled();
  act(() => h.animation.onfinish!());
  expect(h.history().pendingNavigationSheetId).toBeUndefined();
});

it('settles to a new live target when reduced motion changes before the workbook commits', () => {
  vi.useFakeTimers();
  const changePreference = toggleMotionPreference();
  const h = harness();
  act(() => h.navigate('a'));
  const original = h.controller().viewport;
  const target = { left: 2500, right: 2700, top: 1800, bottom: 2000 };
  h.change(target, false);
  const expected = viewportForTarget({ currentViewport: original, surfaceHeight: 600, surfaceWidth: 800, target }).viewport;
  act(() => changePreference(true));
  expect(h.controller().viewport).toEqual(expected);
  expect(h.controller().navigationMotion).toBe(false);
  act(() => vi.advanceTimersByTime(0));
  expect(h.history().pendingNavigationSheetId).toBeUndefined();
});

it('cancels a removed destination rather than settling it on a concurrent reduced-motion preference change', () => {
  const changePreference = toggleMotionPreference();
  const h = harness();
  act(() => h.navigate('a'));
  const staleFinish = h.animation.onfinish!;
  h.remove(false);
  act(() => changePreference(true));
  expect(h.controller().navigationMotion).toBe(false);
  expect(h.unavailable).toHaveBeenCalledOnce();
  act(() => staleFinish());
  expect(h.history().pendingNavigationSheetId).toBeUndefined();
  expect(h.unavailable).toHaveBeenCalledOnce();
});

it('settles a saved history viewport without a target resolver when reduced motion is enabled', () => {
  vi.useFakeTimers();
  const changePreference = toggleMotionPreference();
  const h = harness();
  const endpoint = { x: -250, y: -320, scale: 1.5 };
  const settled = vi.fn();
  act(() => h.controller().restoreViewport(endpoint, settled));
  act(() => changePreference(true));
  expect(h.controller().viewport).toEqual(endpoint);
  act(() => vi.advanceTimersByTime(0));
  expect(settled).toHaveBeenCalledOnce();
});

it('freezes an orphaned trajectory when a superseding navigation is abandoned', () => {
  const h = harness();
  const cancel = vi.fn();
  let retire = () => {};
  act(() => { retire = h.controller().restoreViewport({ x: -500, y: -600, scale: 1 }, vi.fn(), cancel); });
  expect(h.controller().navigationMotion).toBe(true);
  const finishHandoff = h.controller().prepareViewportRetarget();
  const retireNestedHandoff = h.controller().prepareViewportRetarget();
  act(() => retireNestedHandoff());
  expect(h.controller().navigationMotion).toBe(true);
  const finish = h.animation.onfinish!;
  act(() => retire());
  expect(cancel).toHaveBeenCalledOnce();
  expect(h.controller().navigationMotion).toBe(true);
  act(() => finishHandoff());
  expect(h.controller().navigationMotion).toBe(false);
  act(() => finish());
  expect(cancel).toHaveBeenCalledOnce();
});

it('releasing an unused handoff leaves its current trajectory and settlement intact', () => {
  const h = harness();
  const settled = vi.fn();
  act(() => h.controller().restoreViewport({ x: -500, y: -600, scale: 1 }, settled));
  const finishHandoff = h.controller().prepareViewportRetarget();
  act(() => finishHandoff());
  expect(h.controller().navigationMotion).toBe(true);
  act(() => h.animation.onfinish!());
  expect(settled).toHaveBeenCalledOnce();
});

it('does not fly to an initially invalid destination or an empty workbook', () => {
  const h = harness();
  const cancelled = vi.fn();
  const initial = h.controller().viewport;
  act(() => h.controller().navigateToTarget({ left: 100, right: 200, top: 0, bottom: 50 }, { resolveTarget: () => undefined, onCancelled: cancelled }));
  act(() => h.controller().showAllSheets([]));
  expect(cancelled).toHaveBeenCalledOnce();
  expect(h.animate).not.toHaveBeenCalled();
  expect(h.controller().viewport).toEqual(initial);
});
