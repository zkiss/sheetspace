import type { WorkspacePosition } from '@workbook/core/model';
import { normalizedWheelDelta, surfacePointFromClient, surfaceSize, zoomFactorFromWheelDelta } from './workspaceGeometry';
import { eventTargetElement, isSheetMenuTarget } from './workspaceEventPolicy';

type Zoom = (factor: number, origin: WorkspacePosition) => void;
type GestureEvent = Event & { scale: number; clientX: number; clientY: number };
const SYNTHETIC_PINCH_DELTA_LIMIT = 20;
const SYNTHETIC_PINCH_ZOOM_SENSITIVITY = 8;

export function consumeGesture(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

export function acceptsWorkspaceZoom(event: Event) {
  return !event.defaultPrevented && !isSheetMenuTarget(event.target) && !eventTargetElement(event.target)?.closest('[data-workspace-minimap]');
}

export function wheelWorkspaceZoom(event: WheelEvent, surface: HTMLElement, zoom: Zoom) {
  if (!acceptsWorkspaceZoom(event) || (!event.ctrlKey && !event.metaKey)) return;
  consumeGesture(event);
  const delta = normalizedWheelDelta(event.deltaY, event.deltaMode, surfaceSize(surface).height);
  zoom(zoomFactorFromWheelDelta(event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(delta) < SYNTHETIC_PINCH_DELTA_LIMIT
    ? delta * SYNTHETIC_PINCH_ZOOM_SENSITIVITY : delta), surfacePointFromClient({ x: event.clientX, y: event.clientY }, surface));
}

export function pinchWorkspaceZoom(surface: HTMLElement, start: () => Zoom | undefined) {
  let previous: number | undefined;
  let zoom: Zoom | undefined;
  const cancel = () => { previous = undefined; zoom = undefined; };
  const handle = (event: Event) => {
    if (event.type === 'gestureend') {
      if (event.defaultPrevented) return;
      if (previous !== undefined) consumeGesture(event);
      cancel();
      return;
    }
    if (!acceptsWorkspaceZoom(event)) return;
    const input = event as GestureEvent;
    if (!Number.isFinite(input.scale) || input.scale <= 0) return;
    if (event.type !== 'gesturestart' && previous === undefined) return;
    consumeGesture(event);
    if (event.type === 'gesturestart') {
      cancel();
      zoom = start();
      if (!zoom) return;
    } else if (previous !== undefined) zoom?.(input.scale / previous, surfacePointFromClient({ x: input.clientX, y: input.clientY }, surface));
    previous = input.scale;
  };
  return { handle, cancel, active: () => previous !== undefined };
}
