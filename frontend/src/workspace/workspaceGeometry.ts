import { clampSheetVisualScale as clampPersistedSheetVisualScale, SheetFrameSize, SheetFrameProjection, WorkspacePosition } from '@workbook/core/model';
import type { SheetFrameResize, WorkspaceViewport } from './workspaceContracts';

export const MIN_SHEET_FRAME_WIDTH = 180;
export const MIN_SHEET_FRAME_HEIGHT = 120;
export const SHEET_HEADER_HEIGHT = 32;
const SHEET_FRAME_BORDER_WIDTH = 1;

/** Logical body geometry, shared by the rendered frame and unmounted reveal prediction. */
export function sheetFrameBodyGeometry(frameSize: SheetFrameSize) {
  const size = clampSheetFrameSize(frameSize);
  return {
    left: SHEET_FRAME_BORDER_WIDTH,
    top: SHEET_FRAME_BORDER_WIDTH + SHEET_HEADER_HEIGHT,
    width: size.width - 2 * SHEET_FRAME_BORDER_WIDTH,
    height: size.height - 2 * SHEET_FRAME_BORDER_WIDTH - SHEET_HEADER_HEIGHT,
  };
}

export const WORKSPACE_PAN_STEP = 80;
/** Supported scales are deliberately finite so every projected coordinate remains usable. */
export const MIN_WORKSPACE_ZOOM = 0.1;
export const MAX_WORKSPACE_ZOOM = 8;
/** Each zoom control changes the current scale by 20%, rather than adding an absolute amount. */
export const WORKSPACE_ZOOM_FACTOR = 1.2;
export const WORKSPACE_WHEEL_PIXEL_SENSITIVITY = 0.002;
export const WORKSPACE_NAVIGATION_TRANSITION_MS = 650;
export const WHEEL_DELTA_LINE_HEIGHT = 16;
const WHEEL_DELTA_LINE_MODE = 1;
const WHEEL_DELTA_PAGE_MODE = 2;
export const MIN_READABLE_CELL_SCALE = 0.75;
/** Keeps nearby frames warm without making mounted work proportional to sheet count. */
export const WORKSPACE_FRAME_OVERSCAN = { horizontal: 320, vertical: 240 } as const;
const NAVIGATION_PADDING = 48;

export type WorkspaceTargetRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type WorkspaceOverscan = number | { horizontal: number; vertical: number };

export type VisibleSheetFrameOptions = {
  overscan?: WorkspaceOverscan;
  pinnedSheetIds?: ReadonlySet<string>;
};

export function workspaceViewportBounds(
  surfaceSize: SheetFrameSize,
  viewport: WorkspaceViewport,
): WorkspaceTargetRect {
  const scale = normalizedWorkspaceZoom(viewport.scale);
  const left = finiteOr(-finiteOr(viewport.x) / scale);
  const top = finiteOr(-finiteOr(viewport.y) / scale);
  return {
    left,
    top,
    right: left + Math.max(0, surfaceSize.width) / scale,
    bottom: top + Math.max(0, surfaceSize.height) / scale,
  };
}

export function workspaceRectsIntersect(
  first: WorkspaceTargetRect,
  second: WorkspaceTargetRect,
  overscan: WorkspaceOverscan = 0,
) {
  const { horizontal, vertical } = normalizedOverscan(overscan);
  return first.left < second.right + horizontal
    && first.right > second.left - horizontal
    && first.top < second.bottom + vertical
    && first.bottom > second.top - vertical;
}

export function visibleSheetFrames(
  frames: readonly SheetFrameProjection[],
  viewportBounds: WorkspaceTargetRect,
  { overscan = 0, pinnedSheetIds = new Set<string>() }: VisibleSheetFrameOptions = {},
): readonly SheetFrameProjection[] {
  return frames.filter((frame) => pinnedSheetIds.has(frame.id)
    || workspaceRectsIntersect(workspaceRectForFrame(frame), viewportBounds, overscan));
}

export function workspacePointFromClient(
  clientPoint: WorkspacePosition,
  element: HTMLElement,
  viewport: WorkspaceViewport,
): WorkspacePosition {
  return workspacePointFromSurface(surfacePointFromClient(clientPoint, element), viewport);
}

export function workspacePointAtViewportCenter(element: HTMLElement, viewport: WorkspaceViewport): WorkspacePosition {
  const size = surfaceSize(element);
  return workspacePointFromSurface({ x: size.width / 2, y: size.height / 2 }, viewport);
}

export function workspacePointFromSurface(
  surfacePoint: WorkspacePosition,
  viewport: WorkspaceViewport,
): WorkspacePosition {
  return {
    x: finiteOr((finiteOr(surfacePoint.x) - finiteOr(viewport.x)) / normalizedWorkspaceZoom(viewport.scale)),
    y: finiteOr((finiteOr(surfacePoint.y) - finiteOr(viewport.y)) / normalizedWorkspaceZoom(viewport.scale)),
  };
}

export function workspaceDeltaFromClient(
  startClientPoint: WorkspacePosition,
  currentClientPoint: WorkspacePosition,
  viewportScale: number,
): WorkspacePosition {
  return {
    x: (finiteOr(currentClientPoint.x) - finiteOr(startClientPoint.x)) / normalizedWorkspaceZoom(viewportScale),
    y: (finiteOr(currentClientPoint.y) - finiteOr(startClientPoint.y)) / normalizedWorkspaceZoom(viewportScale),
  };
}

/** The only scale used to translate a client-space grid delta back to logical units. */
export function effectiveSheetScreenScale(viewportScale: number, visualScale: number): number {
  return normalizedWorkspaceZoom(viewportScale) * clampSheetVisualScale(visualScale);
}

/** Workspace geometry uses the same finite scale policy persisted by sheet commands. */
export function clampSheetVisualScale(scale: number): number {
  return clampPersistedSheetVisualScale(scale);
}

export function logicalDeltaFromClient(
  startClientPoint: WorkspacePosition,
  currentClientPoint: WorkspacePosition,
  viewportScale: number,
  visualScale: number,
): WorkspacePosition {
  return workspaceDeltaFromClient(startClientPoint, currentClientPoint, effectiveSheetScreenScale(viewportScale, visualScale));
}

export function surfaceDeltaFromClient(
  startClientPoint: WorkspacePosition,
  currentClientPoint: WorkspacePosition,
): WorkspacePosition {
  return {
    x: currentClientPoint.x - startClientPoint.x,
    y: currentClientPoint.y - startClientPoint.y,
  };
}

export function clampWorkspaceZoom(scale: number) {
  return Math.min(MAX_WORKSPACE_ZOOM, Math.max(MIN_WORKSPACE_ZOOM, normalizedWorkspaceZoom(scale)));
}

export function zoomScaleBy(currentScale: number, factor: number): number {
  const scale = normalizedWorkspaceZoom(currentScale);
  if (factor === 0) return MIN_WORKSPACE_ZOOM;
  if (factor === Number.POSITIVE_INFINITY) return MAX_WORKSPACE_ZOOM;
  if (!Number.isFinite(factor) || factor < 0) return clampWorkspaceZoom(scale);

  const nextScale = scale * factor;
  if (nextScale === 0) return MIN_WORKSPACE_ZOOM;
  if (nextScale === Number.POSITIVE_INFINITY) return MAX_WORKSPACE_ZOOM;
  return clampWorkspaceZoom(nextScale);
}

export function normalizedWheelDelta(
  delta: number,
  deltaMode: number,
  surfaceHeight: number,
): number {
  const unit = deltaMode === WHEEL_DELTA_LINE_MODE
    ? WHEEL_DELTA_LINE_HEIGHT
    : deltaMode === WHEEL_DELTA_PAGE_MODE
      ? Math.max(1, finitePositiveOr(surfaceHeight, 1))
      : 1;
  const normalizedDelta = finiteOr(delta);
  const scaledDelta = normalizedDelta * unit;
  if (Number.isFinite(scaledDelta)) return scaledDelta;
  return normalizedDelta < 0 ? -Number.MAX_VALUE : Number.MAX_VALUE;
}

export function zoomFactorFromWheelDelta(delta: number): number {
  const exponent = -finiteOr(delta) * WORKSPACE_WHEEL_PIXEL_SENSITIVITY;
  if (exponent >= Math.log(Number.MAX_VALUE)) return Number.MAX_VALUE;
  if (exponent <= Math.log(Number.MIN_VALUE)) return Number.MIN_VALUE;
  return Math.exp(exponent);
}

export function addFiniteWorkspaceCoordinate(current: number, delta: number): number {
  const finiteCurrent = finiteOr(current);
  const finiteDelta = finiteOr(delta);
  const sum = finiteCurrent + finiteDelta;
  if (Number.isFinite(sum)) return finiteOr(sum);
  return finiteDelta < 0 ? -Number.MAX_VALUE : Number.MAX_VALUE;
}

export function zoomViewportAt(
  currentViewport: WorkspaceViewport,
  nextScale: number,
  surfaceOrigin: WorkspacePosition = { x: 0, y: 0 },
): WorkspaceViewport {
  const scale = clampWorkspaceZoom(nextScale);
  const previousScale = normalizedWorkspaceZoom(currentViewport.scale);
  const origin = { x: finiteOr(surfaceOrigin.x), y: finiteOr(surfaceOrigin.y) };
  if (scale === previousScale) {
    return {
      x: finiteOr(currentViewport.x),
      y: finiteOr(currentViewport.y),
      scale,
    };
  }
  const workspaceOrigin = {
    x: (origin.x - finiteOr(currentViewport.x)) / previousScale,
    y: (origin.y - finiteOr(currentViewport.y)) / previousScale,
  };

  return {
    x: finiteOr(origin.x - workspaceOrigin.x * scale),
    y: finiteOr(origin.y - workspaceOrigin.y * scale),
    scale,
  };
}

export function surfacePointFromClient(
  clientPoint: WorkspacePosition,
  element: HTMLElement,
): WorkspacePosition {
  const rect = element.getBoundingClientRect();
  return { x: clientPoint.x - rect.left, y: clientPoint.y - rect.top };
}

export function surfaceSize(element: HTMLElement): SheetFrameSize {
  const rect = element.getBoundingClientRect();
  return {
    width: element.clientWidth || rect.width,
    height: element.clientHeight || rect.height,
  };
}

export function workspaceRectForFrame(
  frame: Pick<SheetFrameProjection, 'position' | 'size'> & Partial<Pick<SheetFrameProjection, 'visualScale'>>,
): WorkspaceTargetRect {
  const size = clampSheetFrameSize(frame.size);
  const scale = clampSheetVisualScale(frame.visualScale ?? 1);
  return {
    left: frame.position.x,
    top: frame.position.y,
    right: frame.position.x + size.width * scale,
    bottom: frame.position.y + size.height * scale,
  };
}

export function viewportForAllSheets(frames: readonly SheetFrameProjection[], surface: SheetFrameSize): WorkspaceViewport {
  if (frames.length === 0 || surface.width <= 0 || surface.height <= 0) return { x: 0, y: 0, scale: 1 };
  const first = workspaceRectForFrame(frames[0]!);
  const bounds = frames.slice(1).reduce((all, frame) => {
    const next = workspaceRectForFrame(frame);
    return { left: Math.min(all.left, next.left), top: Math.min(all.top, next.top),
      right: Math.max(all.right, next.right), bottom: Math.max(all.bottom, next.bottom) };
  }, first);
  const padding = Math.min(NAVIGATION_PADDING, surface.width / 8, surface.height / 8);
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const scale = clampWorkspaceZoom(Math.min(1, (surface.width - 2 * padding) / width, (surface.height - 2 * padding) / height));
  return { x: surface.width / 2 - (bounds.left + width / 2) * scale,
    y: surface.height / 2 - (bounds.top + height / 2) * scale, scale };
}

export function viewportForTarget({
  currentViewport,
  surfaceHeight,
  surfaceWidth,
  target,
  forceOversized = false,
  minimumScale = MIN_WORKSPACE_ZOOM,
  naturalScale,
  preserveVisibleAxes = false,
}: {
  currentViewport: WorkspaceViewport;
  surfaceHeight: number;
  surfaceWidth: number;
  target: WorkspaceTargetRect;
  forceOversized?: boolean;
  /** A model-level navigation requirement, such as detailed sheet entry. */
  minimumScale?: number;
  /** Navigate at this scale around the target's top-left, adjusting only to reveal it. */
  naturalScale?: number;
  /** History feedback must not reposition a visible axis merely to add navigation padding. */
  preserveVisibleAxes?: boolean;
}): { oversized: boolean; viewport: WorkspaceViewport } {
  if (surfaceWidth <= 0 || surfaceHeight <= 0) {
    return { oversized: false, viewport: currentViewport };
  }

  if (preserveVisibleAxes) {
    // Edit feedback is not reference navigation: retain the user's zoom and
    // every already-visible axis, even when the target does not fit the usual
    // navigation padding. Oversized targets show their leading usable portion.
    const scale = clampWorkspaceZoom(currentViewport.scale);
    const revealAxis = (start: number, end: number, offset: number, size: number) => {
      const leading = start * scale + offset;
      const trailing = end * scale + offset;
      const extent = trailing - leading;
      if (leading >= 0 && trailing <= size) return offset;
      const padding = Math.min(NAVIGATION_PADDING, Math.max(0, (size - extent) / 2));
      return finiteOr(extent > size || leading < 0
        ? offset + padding - leading
        : offset + size - padding - trailing);
    };
    return {
      oversized: (target.right - target.left) * scale > surfaceWidth
        || (target.bottom - target.top) * scale > surfaceHeight,
      viewport: {
        x: revealAxis(target.left, target.right, currentViewport.x, surfaceWidth),
        y: revealAxis(target.top, target.bottom, currentViewport.y, surfaceHeight),
        scale,
      },
    };
  }

  if (naturalScale !== undefined) {
    const scale = clampWorkspaceZoom(naturalScale);
    const targetWidth = Math.max(1, target.right - target.left);
    const targetHeight = Math.max(1, target.bottom - target.top);
    const visibleWidth = Math.max(1, surfaceWidth - NAVIGATION_PADDING * 2);
    const visibleHeight = Math.max(1, surfaceHeight - NAVIGATION_PADDING * 2);
    const revealAxis = (start: number, end: number, offset: number, size: number) => {
      const leading = start * scale + offset;
      const trailing = end * scale + offset;
      if (trailing - leading > size - NAVIGATION_PADDING * 2) return offset + NAVIGATION_PADDING - leading;
      if (leading >= 0 && trailing <= size) return offset;
      if (leading < NAVIGATION_PADDING) return offset + NAVIGATION_PADDING - leading;
      if (trailing > size - NAVIGATION_PADDING) return offset + size - NAVIGATION_PADDING - trailing;
      return offset;
    };
    return {
      oversized: forceOversized || targetWidth * scale > visibleWidth || targetHeight * scale > visibleHeight,
      viewport: {
        x: revealAxis(target.left, target.right, currentViewport.x + target.left * (currentViewport.scale - scale), surfaceWidth),
        y: revealAxis(target.top, target.bottom, currentViewport.y + target.top * (currentViewport.scale - scale), surfaceHeight),
        scale,
      },
    };
  }

  const targetWidth = Math.max(1, target.right - target.left);
  const targetHeight = Math.max(1, target.bottom - target.top);
  const availableWidth = Math.max(1, surfaceWidth - NAVIGATION_PADDING * 2);
  const availableHeight = Math.max(1, surfaceHeight - NAVIGATION_PADDING * 2);
  const fitScale = Math.min(availableWidth / targetWidth, availableHeight / targetHeight);
  const requiredScale = clampWorkspaceZoom(minimumScale);
  const readableScale = Math.max(MIN_READABLE_CELL_SCALE, requiredScale);
  const oversized = forceOversized || fitScale < readableScale || currentViewport.scale < requiredScale;
  const scale = oversized
    ? clampWorkspaceZoom(Math.max(currentViewport.scale, readableScale))
    : clampWorkspaceZoom(Math.max(
      requiredScale,
      fitScale < currentViewport.scale ? fitScale : currentViewport.scale,
    ));

  if (oversized) {
    return {
      oversized,
      viewport: {
        x: NAVIGATION_PADDING - target.left * scale,
        y: NAVIGATION_PADDING - target.top * scale,
        scale,
      },
    };
  }

  const left = target.left * scale + currentViewport.x;
  const right = target.right * scale + currentViewport.x;
  const top = target.top * scale + currentViewport.y;
  const bottom = target.bottom * scale + currentViewport.y;
  let x = currentViewport.x;
  let y = currentViewport.y;

  if (left < NAVIGATION_PADDING) {
    x += NAVIGATION_PADDING - left;
  } else if (right > surfaceWidth - NAVIGATION_PADDING) {
    x -= right - (surfaceWidth - NAVIGATION_PADDING);
  }

  if (top < NAVIGATION_PADDING) {
    y += NAVIGATION_PADDING - top;
  } else if (bottom > surfaceHeight - NAVIGATION_PADDING) {
    y -= bottom - (surfaceHeight - NAVIGATION_PADDING);
  }

  if (scale !== currentViewport.scale) {
    x = (surfaceWidth - targetWidth * scale) / 2 - target.left * scale;
    y = (surfaceHeight - targetHeight * scale) / 2 - target.top * scale;
  }

  return {
    oversized,
    viewport: { x: finiteOr(x), y: finiteOr(y), scale },
  };
}

export function clampSheetFrameSize(frameSize: SheetFrameSize): SheetFrameSize {
  return {
    width: Math.max(MIN_SHEET_FRAME_WIDTH, frameSize.width),
    height: Math.max(MIN_SHEET_FRAME_HEIGHT, frameSize.height),
  };
}

function normalizedOverscan(overscan: WorkspaceOverscan) {
  if (typeof overscan === 'number') {
    const size = Math.max(0, overscan);
    return { horizontal: size, vertical: size };
  }
  return {
    horizontal: Math.max(0, overscan.horizontal),
    vertical: Math.max(0, overscan.vertical),
  };
}

function normalizedWorkspaceZoom(scale: number): number {
  return finitePositiveOr(scale, 1);
}

function finitePositiveOr(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function finiteOr(value: number, fallback = 0): number {
  return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : fallback;
}

export function resizeSheetFrame(
  resize: Pick<SheetFrameResize, 'startFrameSize' | 'startPosition' | 'startVisualScale' | 'direction'>,
  delta: WorkspacePosition,
) {
  const nextFrameSize = clampSheetFrameSize({
    width: Math.round(resize.startFrameSize.width + delta.x * resize.direction.horizontal),
    height: Math.round(resize.startFrameSize.height + delta.y * resize.direction.vertical),
  });

  return {
    position: {
      x:
        resize.direction.horizontal < 0
          ? resize.startPosition.x + (resize.startFrameSize.width - nextFrameSize.width) * resize.startVisualScale
          : resize.startPosition.x,
      y:
        resize.direction.vertical < 0
          ? resize.startPosition.y + (resize.startFrameSize.height - nextFrameSize.height) * resize.startVisualScale
          : resize.startPosition.y,
    },
    frameSize: nextFrameSize,
  };
}
