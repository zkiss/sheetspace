import { describe, expect, it, vi } from 'vitest';
import {
  addFiniteWorkspaceCoordinate,
  effectiveSheetScreenScale,
  clampSheetFrameSize,
  clampWorkspaceZoom,
  normalizedWheelDelta,
  resizeSheetFrame,
  surfacePointFromClient,
  surfaceDeltaFromClient,
  surfaceSize,
  viewportForTarget,
  workspaceDeltaFromClient,
  workspacePointAtViewportCenter,
  workspacePointFromClient,
  workspacePointFromSurface,
  workspaceRectForFrame,
  workspaceRectsIntersect,
  workspaceViewportBounds,
  zoomFactorFromWheelDelta,
  zoomScaleBy,
  visibleSheetFrames,
  zoomViewportAt,
} from '@workspace/workspaceGeometry';

function workspaceElement({
  clientWidth,
  clientHeight,
  left,
  top,
}: {
  clientWidth: number;
  clientHeight: number;
  left: number;
  top: number;
}) {
  const element = document.createElement('section');
  Object.defineProperty(element, 'clientWidth', { value: clientWidth });
  Object.defineProperty(element, 'clientHeight', { value: clientHeight });
  element.getBoundingClientRect = vi.fn(() => ({
    bottom: top + clientHeight,
    height: clientHeight,
    left,
    right: left + clientWidth,
    top,
    width: clientWidth,
    x: left,
    y: top,
    toJSON: () => undefined,
  }));
  return element;
}

describe('workspaceGeometry', () => {
  it('clamps workspace zoom to the supported range', () => {
    expect(clampWorkspaceZoom(0.01)).toBe(0.1);
    expect(clampWorkspaceZoom(1.25)).toBe(1.25);
    expect(clampWorkspaceZoom(80)).toBe(8);
    expect(clampWorkspaceZoom(Number.NaN)).toBe(1);
    expect(clampWorkspaceZoom(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('uses finite multiplicative scales and normalizes wheel units', () => {
    expect(zoomScaleBy(1, 1.2)).toBeCloseTo(1.2);
    expect(zoomScaleBy(0.1, 1 / 1.2)).toBe(0.1);
    expect(zoomScaleBy(8, 1.2)).toBe(8);
    expect(normalizedWheelDelta(16, 0, 900)).toBe(16);
    expect(normalizedWheelDelta(1, 1, 900)).toBe(16);
    expect(normalizedWheelDelta(1 / 900, 2, 900)).toBeCloseTo(1);
    expect(normalizedWheelDelta(Number.POSITIVE_INFINITY, 0, 900)).toBe(0);
    expect(zoomFactorFromWheelDelta(0)).toBe(1);
  });

  it('normalizes invalid factors and saturates exact multiplication limits', () => {
    expect(zoomScaleBy(2, 0)).toBe(0.1);
    expect(zoomScaleBy(2, Number.POSITIVE_INFINITY)).toBe(8);
    expect(zoomScaleBy(2, Number.NaN)).toBe(2);
    expect(zoomScaleBy(2, -1)).toBe(2);
    expect(zoomScaleBy(Number.MIN_VALUE, Number.MIN_VALUE)).toBe(0.1);
    expect(zoomScaleBy(Number.MAX_VALUE, Number.MAX_VALUE)).toBe(8);
  });

  it('saturates large finite wheel deltas at the zoom limits in their original direction', () => {
    const pageHeight = 1000;
    const zoomOutFactor = zoomFactorFromWheelDelta(normalizedWheelDelta(1_000_000, 2, pageHeight));
    const zoomInFactor = zoomFactorFromWheelDelta(normalizedWheelDelta(-1_000_000, 2, pageHeight));

    expect(Number.isFinite(zoomOutFactor)).toBe(true);
    expect(Number.isFinite(zoomInFactor)).toBe(true);
    expect(zoomScaleBy(1, zoomOutFactor)).toBe(0.1);
    expect(zoomScaleBy(1, zoomInFactor)).toBe(8);
  });

  it('saturates page-mode normalization when finite operands overflow', () => {
    const positiveDelta = normalizedWheelDelta(Number.MAX_VALUE, 2, 1000);
    const negativeDelta = normalizedWheelDelta(-Number.MAX_VALUE, 2, 1000);

    expect(positiveDelta).toBe(Number.MAX_VALUE);
    expect(negativeDelta).toBe(-Number.MAX_VALUE);
    expect(zoomScaleBy(1, zoomFactorFromWheelDelta(positiveDelta))).toBe(0.1);
    expect(zoomScaleBy(1, zoomFactorFromWheelDelta(negativeDelta))).toBe(8);
  });

  it('keeps accumulated workspace coordinates finite when addition overflows', () => {
    expect(addFiniteWorkspaceCoordinate(Number.MAX_VALUE, Number.MAX_VALUE)).toBe(Number.MAX_VALUE);
    expect(addFiniteWorkspaceCoordinate(-Number.MAX_VALUE, -Number.MAX_VALUE)).toBe(-Number.MAX_VALUE);
    expect(addFiniteWorkspaceCoordinate(10, Number.POSITIVE_INFINITY)).toBe(10);
  });

  it('converts viewport coordinates into workspace points and centers', () => {
    const element = workspaceElement({ clientWidth: 1000, clientHeight: 800, left: 20, top: 40 });
    const viewport = { x: 80, y: -40, scale: 2 };

    expect(surfacePointFromClient({ x: 320, y: 260 }, element)).toEqual({ x: 300, y: 220 });
    expect(surfaceSize(element)).toEqual({ width: 1000, height: 800 });
    expect(workspacePointFromSurface({ x: 300, y: 220 }, viewport)).toEqual({ x: 110, y: 130 });
    expect(workspacePointFromClient({ x: 320, y: 260 }, element, viewport)).toEqual({ x: 110, y: 130 });
    expect(workspacePointAtViewportCenter(element, viewport)).toEqual({ x: 210, y: 220 });
    expect(workspaceDeltaFromClient({ x: 100, y: 120 }, { x: 140, y: 150 }, 2))
      .toEqual({ x: 20, y: 15 });
    expect(surfaceDeltaFromClient({ x: 100, y: 120 }, { x: 140, y: 150 }))
      .toEqual({ x: 40, y: 30 });
  });

  it('zooms around a surface point while preserving its workspace location', () => {
    expect(zoomViewportAt(
      { x: 80, y: -40, scale: 1 },
      1.5,
      { x: 100, y: 100 },
    )).toEqual({ x: 70, y: -110, scale: 1.5 });
    expect(zoomViewportAt({ x: 0, y: 0, scale: 1 }, 10))
      .toEqual({ x: 0, y: 0, scale: 8 });
  });

  it('preserves an anchored workspace point through inverse zoom round trips without rounding drift', () => {
    const origin = { x: 323.75, y: 171.125 };
    const initial = { x: -1200.25, y: 900.5, scale: 1 };
    const anchored = workspacePointFromSurface(origin, initial);
    const zoomed = zoomViewportAt(initial, zoomScaleBy(initial.scale, 1.2), origin);
    const restored = zoomViewportAt(zoomed, zoomScaleBy(zoomed.scale, 1 / 1.2), origin);

    expect(workspacePointFromSurface(origin, zoomed)).toEqual(anchored);
    expect(restored.x).toBeCloseTo(initial.x, 10);
    expect(restored.y).toBeCloseTo(initial.y, 10);
    expect(restored.scale).toBeCloseTo(initial.scale, 10);
  });

  it('preserves finite translation when zoom is clamped at either limit', () => {
    const minimumViewport = { x: Number.MAX_VALUE, y: -Number.MAX_VALUE, scale: 0.1 };
    const maximumViewport = { x: -Number.MAX_VALUE, y: Number.MAX_VALUE, scale: 8 };
    const origin = { x: 400, y: 300 };

    expect(zoomViewportAt(minimumViewport, 0.01, origin)).toEqual(minimumViewport);
    expect(zoomViewportAt(maximumViewport, 80, origin)).toEqual(maximumViewport);
  });

  it('keeps large signed coordinates and fractional translations finite', () => {
    const initial = { x: -9_000_000.25, y: 12_000_000.5, scale: 0.1 };
    const origin = { x: 640.75, y: 360.25 };
    const anchored = workspacePointFromSurface(origin, initial);
    const viewport = zoomViewportAt(
      initial,
      8,
      origin,
    );
    expect(Number.isFinite(viewport.x)).toBe(true);
    expect(Number.isFinite(viewport.y)).toBe(true);
    expect(workspacePointFromSurface(origin, viewport).x).toBeCloseTo(anchored.x, 8);
    expect(Number.isFinite(workspaceViewportBounds({ width: 1280, height: 720 }, viewport).left)).toBe(true);
  });

  it('clamps sheet frame sizes to practical minimum dimensions', () => {
    expect(clampSheetFrameSize({ width: 10, height: 20 })).toEqual({ width: 180, height: 120 });
    expect(clampSheetFrameSize({ width: 320, height: 220 })).toEqual({ width: 320, height: 220 });
  });

  it('projects a clamped frame into workspace coordinates', () => {
    expect(workspaceRectForFrame({
      position: { x: 120, y: 80 },
      size: { width: 10, height: 20 },
    })).toEqual({ left: 120, top: 80, right: 300, bottom: 200 });
  });

  it('uses visual scale for rendered frame extents and composes it with viewport scale', () => {
    expect(effectiveSheetScreenScale(2, 0.5)).toBe(1);
    expect(workspaceRectForFrame({
      position: { x: 120, y: 80 }, size: { width: 240, height: 160 }, visualScale: 0.5,
    })).toEqual({ left: 120, top: 80, right: 240, bottom: 160 });
  });

  it('projects resized surfaces through pan and zoom into workspace bounds', () => {
    expect(workspaceViewportBounds(
      { width: 1000, height: 800 },
      { x: 80, y: -40, scale: 2 },
    )).toEqual({ left: -40, top: 20, right: 460, bottom: 420 });
    expect(workspaceViewportBounds(
      { width: -10, height: 0 },
      { x: 0, y: 0, scale: 1 },
    )).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('selects intersecting and pinned frames with clamped frame sizes and overscan', () => {
    const frames = [
      { id: 'inside', name: 'Inside', position: { x: 10, y: 10 }, size: { width: 240, height: 160 }, visualScale: 1, zIndex: 1 },
      { id: 'edge', name: 'Edge', position: { x: -80, y: 0 }, size: { width: 20, height: 20 }, visualScale: 1, zIndex: 2 },
      { id: 'nearby', name: 'Nearby', position: { x: 290, y: 10 }, size: { width: 240, height: 160 }, visualScale: 1, zIndex: 3 },
      { id: 'pinned', name: 'Pinned', position: { x: 1000, y: 1000 }, size: { width: 240, height: 160 }, visualScale: 1, zIndex: 4 },
    ];
    const viewport = { left: 0, top: 0, right: 100, bottom: 100 };

    expect(workspaceRectsIntersect({ left: 100, top: 0, right: 200, bottom: 100 }, viewport)).toBe(false);
    expect(workspaceRectsIntersect({ left: 99, top: 0, right: 200, bottom: 100 }, viewport)).toBe(true);
    expect(visibleSheetFrames(frames, viewport).map((frame) => frame.id)).toEqual(['inside', 'edge']);
    expect(visibleSheetFrames(frames, viewport, { overscan: 191 }).map((frame) => frame.id))
      .toEqual(['inside', 'edge', 'nearby']);
    expect(visibleSheetFrames(frames, viewport, { pinnedSheetIds: new Set(['pinned']) }).map((frame) => frame.id))
      .toEqual(['inside', 'edge', 'pinned']);
  });

  it('anchors left and top resize handles while enforcing minimum frame size', () => {
    expect(
      resizeSheetFrame(
        {
          direction: { horizontal: -1, vertical: -1 },
          startFrameSize: { width: 240, height: 160 },
          startPosition: { x: 120, y: 80 },
          startVisualScale: 1,
        },
        { x: 100, y: 80 },
      ),
    ).toEqual({
      frameSize: { width: 180, height: 120 },
      position: { x: 180, y: 120 },
    });
  });

  it('keeps scaled opposite edges fixed for left and top resizing', () => {
    const resize = {
      direction: { horizontal: -1, vertical: -1 } as const,
      startFrameSize: { width: 240, height: 160 },
      startPosition: { x: 120, y: 80 },
      startVisualScale: 0.5,
    };

    expect(resizeSheetFrame(resize, { x: 100, y: 80 })).toEqual({
      frameSize: { width: 180, height: 120 },
      position: { x: 150, y: 100 },
    });
    expect(resizeSheetFrame(resize, { x: 1_000, y: 1_000 })).toEqual({
      frameSize: { width: 180, height: 120 },
      position: { x: 150, y: 100 },
    });
  });

  it('pans an offscreen navigation target into the padded viewport', () => {
    expect(viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 1 },
      surfaceHeight: 600,
      surfaceWidth: 800,
      target: { left: 1200, top: 900, right: 1276, bottom: 927 },
    })).toEqual({
      oversized: false,
      viewport: { x: -524, y: -375, scale: 1 },
    });
  });

  it('preserves the displayed top-left at natural scale and only pans axes that need revealing', () => {
    const currentViewport = { x: 30, y: -50, scale: 0.5 };
    expect(viewportForTarget({ currentViewport, surfaceWidth: 800, surfaceHeight: 600,
      naturalScale: 1, target: { left: 200, top: 200, right: 300, bottom: 300 } })).toEqual({
      oversized: false, viewport: { x: -70, y: -150, scale: 1 },
    });
    expect(viewportForTarget({ currentViewport, surfaceWidth: 800, surfaceHeight: 600,
      naturalScale: 1, target: { left: 200, top: 1600, right: 300, bottom: 1700 } })).toEqual({
      oversized: false, viewport: { x: -70, y: -1148, scale: 1 },
    });
    expect(viewportForTarget({ currentViewport, surfaceWidth: 800, surfaceHeight: 600,
      naturalScale: 1, target: { left: 200, top: 200, right: 1200, bottom: 900 } })).toEqual({
      oversized: true, viewport: { x: -152, y: -152, scale: 1 },
    });
  });

  it.each([
    { target: { left: 10, right: 790, top: -100, bottom: -70 }, expected: { x: 0, y: 148, scale: 1 } },
    { target: { left: -100, right: -24, top: 5, bottom: 599 }, expected: { x: 148, y: 0, scale: 1 } },
    { target: { left: -10, right: 770, top: 20, bottom: 40 }, expected: { x: 20, y: 0, scale: 1 } },
    { target: { left: 30, right: 810, top: 20, bottom: 40 }, expected: { x: -20, y: 0, scale: 1 } },
    { target: { left: 10, right: 790, top: 20, bottom: 40 }, expected: { x: 0, y: 0, scale: 1 } },
    { target: { left: 10, right: 790, top: 900, bottom: 1900 }, expected: { x: 0, y: -900, scale: 1 } },
  ])('reveals history without moving visible axes or changing zoom: %o', ({ target, expected }) => {
    expect(viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 1 }, surfaceWidth: 800, surfaceHeight: 600,
      preserveVisibleAxes: true, target,
    }).viewport).toEqual(expected);
  });

  it('fits a large cell-target frame when readable and top-aligns it when oversized', () => {
    expect(viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 1 },
      surfaceHeight: 600,
      surfaceWidth: 800,
      target: { left: 1800, top: 1200, right: 2700, bottom: 1800 },
    })).toEqual({
      oversized: false,
      viewport: { x: -1360, y: -873.3333333333335, scale: 0.7822222222222223 },
    });

    expect(viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 1 },
      surfaceHeight: 600,
      surfaceWidth: 800,
      target: { left: 1800, top: 1200, right: 3000, bottom: 2200 },
    })).toEqual({
      oversized: true,
      viewport: { x: -1752, y: -1152, scale: 1 },
    });
  });

  it('fits readable ranges but preserves readable scale for oversized ranges', () => {
    expect(viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 1 },
      surfaceHeight: 600,
      surfaceWidth: 800,
      target: { left: 100, top: 100, right: 860, bottom: 628 },
    })).toEqual({
      oversized: false,
      viewport: { x: -44.631578947368425, y: -37.17894736842105, scale: 0.9263157894736842 },
    });

    expect(viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 1 },
      surfaceHeight: 600,
      surfaceWidth: 800,
      target: { left: 100, top: 100, right: 1240, bottom: 1156 },
    })).toEqual({
      oversized: true,
      viewport: { x: -52, y: -52, scale: 1 },
    });
  });

  it('raises viewport scale to meet a sheet effective-detail requirement', () => {
    const result = viewportForTarget({
      currentViewport: { x: 0, y: 0, scale: 0.2 },
      minimumScale: 0.5 / 0.1,
      surfaceHeight: 600,
      surfaceWidth: 800,
      target: { left: 1200, top: 900, right: 1238, bottom: 914 },
    });

    expect(result.oversized).toBe(true);
    expect(result.viewport.scale).toBe(5);
    expect(result.viewport.scale * 0.1).toBeGreaterThanOrEqual(0.5);
  });
});

it('reveals targets off the leading workspace edges without shifting already-visible axes', () => {
  const setup = { currentViewport: { x: 0, y: 0, scale: 1 }, surfaceWidth: 800, surfaceHeight: 600 };
  const natural = viewportForTarget({ ...setup, naturalScale: 1, target: { left: -40, right: -20, top: 100, bottom: 120 } });
  expect(natural).toEqual({ oversized: false, viewport: { x: 88, y: 0, scale: 1 } });
  const ordinary = viewportForTarget({ ...setup, target: { left: -40, right: -20, top: 100, bottom: 120 } });
  expect(ordinary).toEqual(natural);
  const vertical = viewportForTarget({ ...setup, target: { left: 100, right: 120, top: -40, bottom: -20 } });
  expect(vertical).toEqual({ oversized: false, viewport: { x: 0, y: 88, scale: 1 } });
});

it('fits actual scaled frame bounds independently of viewport, including negative positions and zoom limits', async () => {
  const { viewportForAllSheets } = await import('@workspace/workspaceGeometry');
  const frame = (x: number, y: number, visualScale: number) => ({ id: `${x}`, name: 'Sheet', position: { x, y }, size: { width: 200, height: 100 }, visualScale, zIndex: 1 });
  expect(viewportForAllSheets([], { width: 800, height: 600 })).toEqual({ x: 0, y: 0, scale: 1 });
  const single = viewportForAllSheets([frame(-100, -50, 2)], { width: 800, height: 600 });
  expect(single).toEqual({ x: 300, y: 230, scale: 1 });
  const bounds = [frame(-1000, -200, 2), frame(1000, 200, 1)];
  const fit = viewportForAllSheets(bounds, { width: 800, height: 600 });
  for (const sheet of bounds) {
    const rect = workspaceRectForFrame(sheet);
    expect(rect.left * fit.scale + fit.x).toBeGreaterThanOrEqual(0);
    expect(rect.right * fit.scale + fit.x).toBeLessThanOrEqual(800);
    expect(rect.top * fit.scale + fit.y).toBeGreaterThanOrEqual(0);
    expect(rect.bottom * fit.scale + fit.y).toBeLessThanOrEqual(600);
  }
  expect(viewportForAllSheets([frame(-1e8, 0, 1), frame(1e8, 0, 1)], { width: 800, height: 600 }).scale).toBe(clampWorkspaceZoom(0.000001));
});
