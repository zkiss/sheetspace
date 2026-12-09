import { matchesShortcut } from '@shared/keyboard/keymap';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { WorkspacePosition } from '@workbook/core/model';
import { normalizedWheelDelta, surfaceDeltaFromClient, surfacePointFromClient, surfaceSize, zoomFactorFromWheelDelta } from './workspaceGeometry';
import { eventTargetElement, isBackgroundTarget, isNativeControlTarget, isOwnedPortalTarget, isSheetMenuTarget } from './workspaceEventPolicy';

const SYNTHETIC_PINCH_DELTA_LIMIT = 20;
const SYNTHETIC_PINCH_ZOOM_SENSITIVITY = 8;

function consume(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

type PanHandle = { move: (x: number, y: number) => void; end: () => void };
type Pan = { pointerId: number; x: number; y: number; button: number; space: boolean; handle: PanHandle };
type GestureEvent = Event & { scale: number; clientX: number; clientY: number };

/** Native capture runs before sheet handlers; non-passive wheel permits selective cancellation. */
export function useWorkspaceGestures(
  surfaceRef: RefObject<HTMLElement | null>,
  actions: {
    start: () => void | boolean;
    panStart?: () => void | PanHandle;
    panEnd?: () => void;
    pan: (x: number, y: number) => void;
    zoom: (factor: number, origin: WorkspacePosition) => void;
    gestureStart?: () => ((factor: number, origin: WorkspacePosition) => void) | undefined;
    closeMenu: () => void;
    clearSelection: () => void;
  },
  interactionsEnabled = true,
) {
  const current = useRef(actions);
  useLayoutEffect(() => { current.current = actions; });
  const [panning, setPanning] = useState(false);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    // Modal takeover removes capture listeners and retires this entire session
    // before the focused dialog can dispatch its first Escape.
    if (!surface || !interactionsEnabled) return;
    let pan: Pan | null = null;
    let space = false;
    let panKey = '';
    let suppressClick = false;
    let gestureScale: number | null = null;
    let gestureZoom: ((factor: number, origin: WorkspacePosition) => void) | undefined;

    function endPan() {
      const previous = pan;
      pan = null;
      previous?.handle.end();
      setPanning(false);
      if (previous && surface!.hasPointerCapture?.(previous.pointerId)) {
        surface!.releasePointerCapture(previous.pointerId);
      }
    }
    function cancel() {
      space = false;
      gestureScale = null;
      gestureZoom = undefined;
      endPan();
    }
    function keyDown(event: KeyboardEvent) {
      if (!event.defaultPrevented && matchesShortcut(event, 'cancel') && (pan || space || gestureScale !== null)) {
        consume(event);
        cancel();
        return;
      }
      if (event.defaultPrevented || !matchesShortcut(event, 'gesture-pan')
        || isNativeControlTarget(event.target)) return;
      if (event.target !== document.body && !surface!.contains(event.target as Node)) return;
      space = true;
      panKey = event.code || event.key;
      consume(event);
    }
    function keyUp(event: KeyboardEvent) {
      if (!space || (event.code || event.key) !== panKey) return;
      if (space) consume(event);
      space = false;
      if (pan?.space) endPan();
    }
    function pointerDown(event: PointerEvent) {
      if (event.defaultPrevented || pan || eventTargetElement(event.target)?.closest('[data-workspace-minimap]')) return;
      suppressClick = false;
      const explicit = event.button === 1 || (event.button === 0 && space);
      if (!explicit && (event.button !== 0 || !isBackgroundTarget(event.target, surface!))) return;
      if (event.pointerType === 'touch') return;
      consume(event);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      current.current.clearSelection();
      suppressClick = true;
      if (current.current.start() === false) return;
      const handle = current.current.panStart?.() ?? {
        move: (x: number, y: number) => current.current.pan(x, y),
        end: () => current.current.panEnd?.(),
      };
      current.current.closeMenu();
      pan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        button: event.button, space: event.button === 0 && space, handle };
      suppressClick = true;
      setPanning(true);
      surface!.setPointerCapture?.(event.pointerId);
    }
    function pointerMove(event: PointerEvent) {
      if (!pan || pan.pointerId !== event.pointerId) return;
      consume(event);
      if (!(event.buttons & (pan.button === 1 ? 4 : 1))) { endPan(); return; }
      const delta = surfaceDeltaFromClient(pan, { x: event.clientX, y: event.clientY });
      pan = { ...pan, x: event.clientX, y: event.clientY };
      pan.handle.move(delta.x, delta.y);
    }
    function pointerEnd(event: PointerEvent) {
      if (!pan || pan.pointerId !== event.pointerId) return;
      consume(event);
      endPan();
    }
    function click(event: MouseEvent) {
      if (suppressClick && event.detail !== 0) consume(event);
    }
    function contextMenu(event: Event) {
      if (pan) consume(event);
    }
    function wheel(event: WheelEvent) {
      if (event.defaultPrevented || isSheetMenuTarget(event.target) || eventTargetElement(event.target)?.closest('[data-workspace-minimap]')) return;
      if (!event.ctrlKey && !event.metaKey) {
        // Ordinary scrolling belongs to native sheet/control scrollports. Keep
        // background input inert, including with Space held and at sheet edges.
        if (isBackgroundTarget(event.target, surface!)) consume(event);
        return;
      }
      consume(event);
      const size = surfaceSize(surface!);
      const delta = normalizedWheelDelta(event.deltaY, event.deltaMode, size.height);
      current.current.zoom(
        zoomFactorFromWheelDelta(event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(delta) < SYNTHETIC_PINCH_DELTA_LIMIT
          ? delta * SYNTHETIC_PINCH_ZOOM_SENSITIVITY
          : delta),
        surfacePointFromClient({ x: event.clientX, y: event.clientY }, surface!),
      );
    }
    function gesture(event: Event) {
      if (event.defaultPrevented || isSheetMenuTarget(event.target) || eventTargetElement(event.target)?.closest('[data-workspace-minimap]')) return;
      const input = event as GestureEvent;
      if (!Number.isFinite(input.scale) || input.scale <= 0) return;
      if (event.type !== 'gesturestart' && gestureScale === null) return;
      consume(event);
      if (event.type === 'gesturestart') {
        if (current.current.gestureStart) {
          gestureZoom = current.current.gestureStart();
          if (!gestureZoom) return;
        } else {
          if (current.current.start() === false) return;
          gestureZoom = (factor, origin) => current.current.zoom(factor, origin);
        }
        gestureScale = input.scale;
        return;
      }
      if (gestureScale !== null) gestureZoom?.(input.scale / gestureScale,
        surfacePointFromClient({ x: input.clientX, y: input.clientY }, surface!));
      gestureScale = input.scale;
    }
    function gestureEnd(event: Event) {
      if (event.defaultPrevented) return;
      if (gestureScale !== null) consume(event);
      gestureScale = null;
      gestureZoom = undefined;
    }
    function visibility() { if (document.hidden) cancel(); }
    function ownedPortalListener(listener: EventListener): EventListener {
      return (event) => { if (isOwnedPortalTarget(event.target, surface!)) listener(event); };
    }

    const local: [string, EventListener][] = [
      ['wheel', wheel as EventListener], ['pointerdown', pointerDown as EventListener],
      ['lostpointercapture', pointerEnd as EventListener], ['click', click as EventListener],
      ['auxclick', click as EventListener], ['dblclick', click as EventListener], ['contextmenu', contextMenu],
      ['gesturestart', gesture], ['gesturechange', gesture], ['gestureend', gestureEnd],
    ];
    const global: [string, EventListener][] = [
      ['keydown', keyDown as EventListener], ['keyup', keyUp as EventListener],
      ['pointermove', pointerMove as EventListener], ['pointerup', pointerEnd as EventListener],
      ['pointercancel', pointerEnd as EventListener],
      ['pointerdown', ownedPortalListener(pointerDown as EventListener)],
      ['wheel', ownedPortalListener(wheel as EventListener)],
      ['gesturestart', ownedPortalListener(gesture)], ['gesturechange', ownedPortalListener(gesture)],
      ['gestureend', ownedPortalListener(gestureEnd)],
      ['contextmenu', ownedPortalListener(contextMenu)], ['click', ownedPortalListener(click as EventListener)],
      ['auxclick', ownedPortalListener(click as EventListener)], ['dblclick', ownedPortalListener(click as EventListener)],
    ];
    local.forEach(([name, listener]) => surface.addEventListener(name, listener, { capture: true, passive: false }));
    global.forEach(([name, listener]) => window.addEventListener(name, listener, { capture: true, passive: false }));
    // Element blur does not bubble: only window focus loss should cancel ownership.
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      local.forEach(([name, listener]) => surface.removeEventListener(name, listener, true));
      global.forEach(([name, listener]) => window.removeEventListener(name, listener, true));
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', visibility);
      cancel();
    };
  }, [surfaceRef, interactionsEnabled]);

  return panning;
}
