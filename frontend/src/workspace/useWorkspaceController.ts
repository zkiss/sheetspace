import { matchesShortcut } from '@shared/keyboard/keymap';
import { MouseEvent, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { sheetCreationPlacement } from './sheetCreationPlacement';
import { useWorkspaceGestures } from './useWorkspaceGestures';
import { workspacePanHandle } from './workspacePanHandle';
import { isBackgroundTarget, isSheetMenuTarget } from './workspaceEventPolicy';
import { displayedWorkspaceViewport } from './workspaceViewportMotion';
import { useDisplayedWorkspaceViewport } from './useDisplayedWorkspaceViewport';
import { navigationViewportMotion } from './navigationViewportMotion';
import { drawWorkspaceGrid } from './workspaceGrid';
import type { GridMenuTarget, PendingSheetMenu, WorkspaceViewport } from './workspaceContracts';
import { SheetFrameProjection, SheetFrameSize, WorkspacePosition } from '@workbook/core/model';
import {
  addFiniteWorkspaceCoordinate,
  surfaceSize as measureSurfaceSize,
  viewportForTarget, viewportForAllSheets,
  type WorkspaceTargetRect,
  zoomScaleBy, zoomViewportAt,
} from '@workspace/workspaceGeometry';

export function useWorkspaceController({
  onBeforeUserMovement,
  onClearSelection,
  onCreateSheet,
  shouldRenderPanViewport,
  interactionsEnabled = true,
  commandsEnabled = interactionsEnabled,
  sheetMenusEnabled = interactionsEnabled,
}: {
  onBeforeUserMovement?: () => void;
  onClearSelection: () => void;
  onCreateSheet: (position: WorkspacePosition, viewportScale: number, label: string, confirm: () => void) => void;
  shouldRenderPanViewport?: (viewport: WorkspaceViewport) => boolean;
  interactionsEnabled?: boolean;
  commandsEnabled?: boolean;
  sheetMenusEnabled?: boolean;
}) {
  const [viewport, setViewport] = useState<WorkspaceViewport>({ x: 0, y: 0, scale: 1 });
  const [pendingSheetMenu, setPendingSheetMenu] = useState<PendingSheetMenu | null>(null);
  const closeSheetMenu = useCallback(() => setPendingSheetMenu(null), []);
  const [navigationInterrupted, setNavigationInterrupted] = useState(false);
  const [navigationMotion, setNavigationMotion] = useState(false);
  const [workspaceSurfaceSize, setWorkspaceSurfaceSize] = useState<SheetFrameSize | null>(null);
  const workspaceSurfaceRef = useRef<HTMLElement | null>(null);
  const workspacePlaneRef = useRef<HTMLDivElement | null>(null);
  const previewGeneration = useRef(0), minimapSession = useRef<number | null>(null);
  const panPreview = useRef<WorkspaceViewport | null>(null);
  const panSession = useRef(false);
  const panSessionId = useRef(0);
  const panFrame = useRef<number>(undefined);
  const panPublication = useRef({ time: 0, x: 0, y: 0 });
  const zoomPreview = useRef<WorkspaceViewport | null>(null);
  const zoomFrame = useRef<number>(undefined);
  const zoomTimer = useRef<number>(undefined);
  const creationSequence = useRef<{ position?: WorkspacePosition; revision: number }>({ revision: 0 });
  const creationMotionSample = useRef<{ animation: Animation; time: CSSNumberish | null } | undefined>(undefined);
  const viewportRef = useRef(viewport);
  viewportRef.current = zoomPreview.current ?? panPreview.current ?? viewport;
  const displayedViewport = useDisplayedWorkspaceViewport(workspacePlaneRef, viewport, shouldRenderPanViewport, paintWorkspaceGrid);
  const navigationMayBeMoving = useRef(false);
  const activeViewportMotion = useRef<{ animation: Animation; motion: ReturnType<typeof navigationViewportMotion> }>(undefined);
  const viewportMovementIsUser = useRef(false);
  const pendingViewportRestore = useRef<{ id: number; onSettled: () => void; onCancelled?: () => void; timeout?: number }>(undefined);
  const nextViewportRestoreId = useRef(0);
  const unmounted = useRef(false);
  useLayoutEffect(() => {
    const generation = previewGeneration;
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      generation.current++;
      panPreview.current = null; zoomPreview.current = null;
      if (zoomFrame.current !== undefined) cancelAnimationFrame(zoomFrame.current);
      if (zoomTimer.current !== undefined) window.clearTimeout(zoomTimer.current);
      if (panFrame.current !== undefined) cancelAnimationFrame(panFrame.current);
      panFrame.current = undefined; zoomFrame.current = undefined; zoomTimer.current = undefined;
      const notify = detachViewportRestore();
      activeViewportMotion.current?.animation.cancel();
      activeViewportMotion.current = undefined;
      notify?.();
    };
  }, []);

  const isPanningWorkspace = useWorkspaceGestures(workspaceSurfaceRef, {
    start: interruptNavigation, panStart: startCanvasPan,
    pan: panWorkspace, zoom: zoomWorkspaceBy, gestureStart: startZoomGesture,
    closeMenu: closeSheetMenu, clearSelection: onClearSelection,
  }, interactionsEnabled);

  useLayoutEffect(() => {
    paintPanViewport(zoomPreview.current ?? panPreview.current ?? viewport);
  }, [viewport, workspaceSurfaceSize]);

  useLayoutEffect(() => {
    const workspace = workspaceSurfaceRef.current;
    if (!workspace) return;

    const updateSurfaceSize = (observedSize?: SheetFrameSize) => {
      const nextSize = observedSize ?? measureSurfaceSize(workspace);
      setWorkspaceSurfaceSize((currentSize) => currentSize
        && currentSize.width === nextSize.width
        && currentSize.height === nextSize.height
        ? currentSize
        : nextSize);
    };
    updateSurfaceSize();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => updateSurfaceSize({
      height: entry.contentRect.height,
      width: entry.contentRect.width,
    }));
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!sheetMenusEnabled) {
      closeSheetMenu();
      return;
    }
    if (!pendingSheetMenu) return;
    // The menu owns Escape even when focus is still in the underlying grid.
    const cancelMenu = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !matchesShortcut(event, 'cancel') || (event.target instanceof Element && event.target.closest('[data-sheet-sorting-editor]'))) return;
      event.preventDefault();
      event.stopPropagation();
      closeSheetMenu();
    };
    const dismissOutside = (event: PointerEvent) => { if (!isSheetMenuTarget(event.target)) closeSheetMenu(); };
    document.addEventListener('keydown', cancelMenu, true);
    document.addEventListener('pointerdown', dismissOutside, true);
    return () => {
      document.removeEventListener('keydown', cancelMenu, true);
      document.removeEventListener('pointerdown', dismissOutside, true);
    };
  }, [pendingSheetMenu, sheetMenusEnabled, closeSheetMenu]);
  function openSheetMenu(sheetId: string, event: MouseEvent<HTMLElement>, target?: GridMenuTarget) {
    event.preventDefault();
    event.stopPropagation();
    if (!sheetMenusEnabled) return;
    setPendingSheetMenu({
      sheetId,
      x: event.clientX,
      y: event.clientY,
      ...(target ? { target } : {}),
    });
  }
  function interruptNavigation() {
    if (unmounted.current) return false;
    finishZoomPreview();
    finishPanPreview();
    const generation = ++previewGeneration.current;
    sampleCreationMotion();
    // Read before React removes the transition, and only once even for batched inputs.
    const notify = detachViewportRestore();
    if (navigationMayBeMoving.current) {
      navigationMayBeMoving.current = false;
      const displayed = displayedWorkspaceViewport(workspacePlaneRef.current);
      cancelViewportAnimation();
      if (displayed) { viewportRef.current = displayed; setViewport(displayed); }
    } else {
      cancelViewportAnimation();
    }
    viewportMovementIsUser.current = true;
    setNavigationInterrupted(true);
    setNavigationMotion(false);
    onBeforeUserMovement?.();
    notify?.();
    return !unmounted.current && generation === previewGeneration.current;
  }
  function invalidateCreationSequence() { creationSequence.current = { revision: creationSequence.current.revision + 1 }; }
  function sampleCreationMotion() {
    const animation = activeViewportMotion.current?.animation;
    if (!animation) return;
    const previous = creationMotionSample.current;
    const time = animation.currentTime;
    if (previous?.animation === animation && previous.time !== time) invalidateCreationSequence();
    creationMotionSample.current = { animation, time };
  }
  function panWorkspace(deltaX: number, deltaY: number) {
    if (unmounted.current || (panSession.current && panSessionId.current !== previewGeneration.current)) return;
    if (deltaX !== 0 || deltaY !== 0) invalidateCreationSequence();
    if (panPreview.current) {
      panPreview.current = {
        ...panPreview.current,
        x: addFiniteWorkspaceCoordinate(panPreview.current.x, deltaX),
        y: addFiniteWorkspaceCoordinate(panPreview.current.y, deltaY),
      };
      const generation = previewGeneration.current;
      if (panFrame.current === undefined) panFrame.current = requestAnimationFrame((time) => {
        if (generation !== previewGeneration.current) return;
        panFrame.current = undefined;
        const next = panPreview.current;
        if (!next) return;
        paintPanViewport(next);
        const published = panPublication.current;
        if (time - published.time >= 100 || Math.max(Math.abs(next.x - published.x), Math.abs(next.y - published.y)) >= 160) {
          panPublication.current = { time, x: next.x, y: next.y };
          if (!shouldRenderPanViewport || shouldRenderPanViewport(next)) {
            viewportMovementIsUser.current = true;
            setViewport(next);
          }
        }
      });
      return;
    }
    if (!interruptNavigation()) return;
    setViewport((currentViewport) => ({
      ...currentViewport,
      x: addFiniteWorkspaceCoordinate(currentViewport.x, deltaX),
      y: addFiniteWorkspaceCoordinate(currentViewport.y, deltaY),
    }));
  }
  function beginPanPreview() {
    panSession.current = true;
    panSessionId.current = previewGeneration.current;
    panPreview.current = viewportRef.current;
    panPublication.current = { time: performance.now(), x: viewportRef.current.x, y: viewportRef.current.y };
  }
  function startCanvasPan() {
    beginPanPreview();
    const generation = previewGeneration.current;
    return workspacePanHandle(
      () => !unmounted.current && generation === previewGeneration.current && panSession.current && panSessionId.current === generation,
      panWorkspace, () => finishPanPreview(true),
    );
  }
  function finishPanPreview(endSession = false) {
    const stale = unmounted.current || (panSession.current && panSessionId.current !== previewGeneration.current);
    if (endSession) panSession.current = false;
    if (panFrame.current !== undefined) cancelAnimationFrame(panFrame.current);
    panFrame.current = undefined;
    const next = panPreview.current;
    if (stale) { panPreview.current = null; return; }
    if (!next) return;
    paintPanViewport(next);
    panPreview.current = null;
    viewportRef.current = next;
    viewportMovementIsUser.current = true;
    setViewport(next);
  }
  function paintPanViewport(next: WorkspaceViewport) {
    const surface = workspaceSurfaceRef.current;
    const plane = workspacePlaneRef.current;
    if (!surface || !plane) return;
    plane.style.transform = viewportTransform(next);
    surface.dataset.viewportX = String(next.x);
    surface.dataset.viewportY = String(next.y);
    surface.dataset.viewportScale = String(next.scale);
    surface.dispatchEvent(new CustomEvent('workspace-viewport', { detail: next }));
    const grid = surface.querySelector<HTMLCanvasElement>('canvas.workspace-grid');
    if (grid) drawWorkspaceGrid(grid, activeViewportMotion.current ? displayedWorkspaceViewport(plane) ?? next : next);
  }
  function paintWorkspaceGrid(next: WorkspaceViewport) {
    workspaceSurfaceRef.current?.dispatchEvent(new CustomEvent('workspace-viewport', { detail: next }));
    const grid = workspaceSurfaceRef.current?.querySelector<HTMLCanvasElement>('canvas.workspace-grid');
    if (grid) drawWorkspaceGrid(grid, next);
  }
  function zoomWorkspace(nextScale: number, origin?: WorkspacePosition) {
    if (!interruptNavigation()) return;
    const next = zoomViewportAt(viewportRef.current, nextScale, zoomOrigin(origin));
    if (next.scale !== viewportRef.current.scale) invalidateCreationSequence();
    viewportRef.current = next;
    setViewport(next);
  }
  function startZoomGesture() {
    if (!interruptNavigation()) return undefined;
    const generation = previewGeneration.current;
    return (factor: number, origin: WorkspacePosition) => zoomWorkspaceBy(factor, origin, generation);
  }
  function zoomWorkspaceBy(factor: number, origin?: WorkspacePosition, gestureGeneration?: number) {
    if (unmounted.current || (gestureGeneration !== undefined && gestureGeneration !== previewGeneration.current)) return;
    if (!zoomPreview.current) {
      if (gestureGeneration === undefined && !interruptNavigation()) return;
      zoomPreview.current = viewportRef.current;
    }
    const current = zoomPreview.current;
    zoomPreview.current = zoomViewportAt(current, zoomScaleBy(current.scale, factor), zoomOrigin(origin));
    if (zoomPreview.current.scale !== current.scale) invalidateCreationSequence();
    viewportRef.current = zoomPreview.current;
    const generation = previewGeneration.current;
    if (zoomFrame.current === undefined) zoomFrame.current = requestAnimationFrame(() => {
      if (generation !== previewGeneration.current) return;
      zoomFrame.current = undefined;
      const next = zoomPreview.current;
      if (!next) return;
      // The canvas grid is cheap to redraw per frame, so the preview moves the
      // plane and the grid together without re-rasterizing scaled content.
      paintPanViewport(next);
    });
    if (zoomTimer.current !== undefined) window.clearTimeout(zoomTimer.current);
    // Commit once the wheel or pinch gesture settles. A React commit per
    // preview frame re-renders every mounted grid while the pointer moves,
    // which is the hitch this preview exists to avoid.
    zoomTimer.current = window.setTimeout(() => {
      if (generation === previewGeneration.current) finishZoomPreview();
    }, 150);
  }
  function finishZoomPreview() {
    if (zoomFrame.current !== undefined) cancelAnimationFrame(zoomFrame.current);
    if (zoomTimer.current !== undefined) window.clearTimeout(zoomTimer.current);
    zoomFrame.current = undefined; zoomTimer.current = undefined;
    const next = zoomPreview.current;
    if (!next) return;
    paintPanViewport(next);
    zoomPreview.current = null;
    viewportRef.current = next;
    viewportMovementIsUser.current = true;
    setViewport(next);
  }
  function zoomOrigin(origin?: WorkspacePosition): WorkspacePosition | undefined {
    if (origin || !workspaceSurfaceRef.current) return origin;
    const { width, height } = measureSurfaceSize(workspaceSurfaceRef.current);
    return { x: width / 2, y: height / 2 };
  }
  function showAllSheets(frames: readonly SheetFrameProjection[], userInitiated = true) {
    if (unmounted.current) return;
    if (!userInitiated && (pendingViewportRestore.current || activeViewportMotion.current || zoomPreview.current || panPreview.current)) return;
    if (userInitiated) { const surface = workspaceSurfaceRef.current ? measureSurfaceSize(workspaceSurfaceRef.current) : { width: 0, height: 0 };
      animateViewport(viewportForAllSheets(frames, surface), undefined, undefined, undefined, true);
      return;
    }
    finishZoomPreview();
    previewGeneration.current++;
    if (panFrame.current !== undefined) cancelAnimationFrame(panFrame.current);
    panFrame.current = undefined; panPreview.current = null;
    const notify = detachViewportRestore();
    cancelViewportAnimation(); navigationMayBeMoving.current = false;
    viewportMovementIsUser.current = false;
    const surface = workspaceSurfaceRef.current ? measureSurfaceSize(workspaceSurfaceRef.current) : { width: 0, height: 0 };
    viewportRef.current = viewportForAllSheets(frames, surface);
    paintPanViewport(viewportRef.current); setViewport(viewportRef.current);
    notify?.();
  }
  function detachViewportRestore() {
    const pending = pendingViewportRestore.current;
    if (pending?.timeout !== undefined) window.clearTimeout(pending.timeout);
    pendingViewportRestore.current = undefined;
    return pending?.onCancelled;
  }
  function cancelViewportRestore() { detachViewportRestore()?.(); }
  function cancelViewportAnimation() {
    activeViewportMotion.current = undefined;
    workspacePlaneRef.current?.getAnimations().forEach((animation) => animation.cancel());
  }
  function commitFrozenViewport(next: WorkspaceViewport, beforeNotify?: () => void) {
    if (unmounted.current) return false;
    const owner = ++previewGeneration.current;
    if (panFrame.current !== undefined) cancelAnimationFrame(panFrame.current);
    if (zoomFrame.current !== undefined) cancelAnimationFrame(zoomFrame.current);
    if (zoomTimer.current !== undefined) window.clearTimeout(zoomTimer.current);
    panFrame.current = undefined; zoomFrame.current = undefined; zoomTimer.current = undefined;
    panPreview.current = null; zoomPreview.current = null;
    const notify = detachViewportRestore();
    cancelViewportAnimation();
    navigationMayBeMoving.current = false;
    setNavigationMotion(false);
    viewportRef.current = next;
    paintPanViewport(next);
    setViewport(next);
    beforeNotify?.();
    notify?.();
    return !unmounted.current && owner === previewGeneration.current;
  }
  function freezeDisplayedViewportOwned(programmatic = false) {
    const displayed = displayedWorkspaceViewport(workspacePlaneRef.current, true) ?? viewport;
    const owned = commitFrozenViewport(displayed, programmatic ? undefined : onBeforeUserMovement);
    return { viewport: displayed, owned };
  }
  function freezeDisplayedViewport(programmatic = false) { return freezeDisplayedViewportOwned(programmatic).viewport; }
  function restoreViewport(nextViewport: WorkspaceViewport, onSettled: () => void = () => {}, onCancelled?: () => void, duration?: number) { return animateViewport(nextViewport, onSettled, onCancelled, duration); }
  function navigateToTarget(
    target: WorkspaceTargetRect,
    options: { forceOversized?: boolean; minimumScale?: number; naturalScale?: number; preserveVisibleAxes?: boolean; onSettled?: () => void; onCancelled?: () => void } = {},
  ): () => void {
    const workspace = workspaceSurfaceRef.current;
    if (!workspace) {
      options.onSettled?.();
      return () => {};
    }
    const { height: surfaceHeight, width: surfaceWidth } = measureSurfaceSize(workspace);
    const start = displayedWorkspaceViewport(workspacePlaneRef.current) ?? viewportRef.current;
    const nextViewport = viewportForTarget({
      currentViewport: start,
      surfaceHeight,
      surfaceWidth,
      target,
      ...options,
    }).viewport;
    return animateViewport(nextViewport, options.onSettled, options.onCancelled);
  }
  function animateViewport(nextViewport: WorkspaceViewport, onSettled?: () => void, onCancelled?: () => void, duration?: number, userInitiated = false): () => void {
    if (unmounted.current) { onCancelled?.(); return () => {}; }
    finishZoomPreview();
    const active = activeViewportMotion.current;
    const time = active?.animation.currentTime;
    const incoming = active?.motion.sample(typeof time === 'number' ? time : 0);
    const start = displayedWorkspaceViewport(workspacePlaneRef.current) ?? incoming?.viewport ?? viewportRef.current;
    const id = ++nextViewportRestoreId.current;
    const generation = ++previewGeneration.current;
    if (panFrame.current !== undefined) cancelAnimationFrame(panFrame.current);
    panFrame.current = undefined;
    panPreview.current = null;
    cancelViewportRestore();
    if (unmounted.current || id !== nextViewportRestoreId.current || generation !== previewGeneration.current) {
      onCancelled?.(); return () => {};
    }
    const pending = { id, onSettled: onSettled ?? (() => {}), onCancelled, timeout: undefined as number | undefined };
    pendingViewportRestore.current = pending;
    navigationMayBeMoving.current = true;
    viewportMovementIsUser.current = userInitiated;
    setNavigationInterrupted(false);
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const changed = start.x !== nextViewport.x || start.y !== nextViewport.y || start.scale !== nextViewport.scale
      || (incoming && Object.values(incoming.velocity).some((speed) => Math.abs(speed) > 1e-6));
    if (changed) invalidateCreationSequence();
    if (!reducedMotion && changed && workspacePlaneRef.current?.animate) {
      const motion = duration === undefined
        ? navigationViewportMotion(start, nextViewport, incoming?.velocity, incoming?.acceleration)
        : navigationViewportMotion(start, nextViewport, incoming?.velocity, incoming?.acceleration, duration);
      const timing = { duration: motion.duration, easing: 'linear', fill: 'both' as const };
      let animation: Animation;
      if (typeof KeyframeEffect !== 'undefined' && active?.animation.effect instanceof KeyframeEffect) {
        animation = active.animation;
        active.animation.effect.setKeyframes(motion.keyframes);
        active.animation.effect.updateTiming(timing);
      } else {
        cancelViewportAnimation();
        animation = workspacePlaneRef.current.animate(motion.keyframes, timing);
      }
      // Share the sampled frame's clock instead of waiting for a new animation's ready frame.
      if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime;
      activeViewportMotion.current = { animation, motion };
      animation.onfinish = () => {
        if (activeViewportMotion.current?.animation !== animation || pendingViewportRestore.current?.id !== id) return;
        sampleCreationMotion();
        invalidateCreationSequence();
        activeViewportMotion.current = undefined;
        navigationMayBeMoving.current = false;
        setNavigationMotion(false);
        animation.cancel();
        pendingViewportRestore.current = undefined;
        pending.onSettled();
      };
      setNavigationMotion(true);
    } else {
      cancelViewportAnimation();
      pending.timeout = window.setTimeout(() => {
        if (pendingViewportRestore.current?.id !== id) return;
        pendingViewportRestore.current = undefined;
        navigationMayBeMoving.current = false;
        setNavigationMotion(false);
        pending.onSettled();
      }, 0);
      setNavigationMotion(false);
    }
    viewportRef.current = nextViewport;
    setViewport(nextViewport);
    if (userInitiated) onBeforeUserMovement?.();
    return () => {
      if (pendingViewportRestore.current?.id !== id) return;
      const displayed = displayedWorkspaceViewport(workspacePlaneRef.current) ?? viewportRef.current;
      pendingViewportRestore.current = undefined;
      if (pending.timeout !== undefined) window.clearTimeout(pending.timeout);
      cancelViewportAnimation();
      navigationMayBeMoving.current = false;
      setNavigationMotion(false);
      viewportRef.current = displayed;
      paintPanViewport(displayed);
      setViewport(displayed);
      pending.onCancelled?.();
    };
  }
  function createSheetAtViewportCenter() {
    if (!commandsEnabled) return;
    const workspace = workspaceSurfaceRef.current;
    if (!workspace) return;
    closeSheetMenu();
    sampleCreationMotion();
    const current = navigationMayBeMoving.current
      ? displayedWorkspaceViewport(workspacePlaneRef.current) ?? viewportRef.current
      : zoomPreview.current ?? panPreview.current ?? viewportRef.current;
    const sequence = creationSequence.current;
    const position = sheetCreationPlacement(measureSurfaceSize(workspace), current, sequence.position);
    onCreateSheet(position, current.scale, 'Create sheet at viewport center', () => {
      sampleCreationMotion();
      if (creationSequence.current.revision === sequence.revision) creationSequence.current.position = position;
    });
  }
  function handleWorkspaceContextMenu(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || !isBackgroundTarget(event.target, event.currentTarget)) return;
    event.preventDefault();
    closeSheetMenu();
  }

  return {
    closeSheetMenu,
    freezeDisplayedViewport, freezeDisplayedViewportOwned, commitFrozenViewport,
    consumeViewportMovementIsUser: () => {
      const isUserMovement = viewportMovementIsUser.current;
      viewportMovementIsUser.current = false;
      return isUserMovement;
    },
    createSheetAtViewportCenter, handleWorkspaceContextMenu, isPanningWorkspace,
    navigationInterrupted, navigationMotion, navigateToTarget, openSheetMenu, panWorkspace,
    beginMinimapNavigation: () => { if (!interruptNavigation()) return null; beginPanPreview(); minimapSession.current = previewGeneration.current; return viewportRef.current; },
    moveMinimapViewport: (next: WorkspaceViewport) => {
      if (unmounted.current || minimapSession.current !== previewGeneration.current) return;
      invalidateCreationSequence(); panPreview.current = next;
      paintPanViewport(next);
      if (!shouldRenderPanViewport || shouldRenderPanViewport(next)) setViewport(next);
    },
    endMinimapNavigation: () => { if (minimapSession.current === previewGeneration.current) finishPanPreview(true); else if (panSessionId.current === minimapSession.current) panSession.current = false; minimapSession.current = null; },
    pendingSheetMenu, showAllSheets, restoreViewport, viewport, displayedViewport,
    workspacePlaneRef, workspaceSurfaceRef, workspaceSurfaceSize,
    zoomWorkspace,
    zoomWorkspaceBy,
  };
}

function viewportTransform(viewport: WorkspaceViewport) {
  return `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
}
