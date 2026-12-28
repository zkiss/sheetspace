import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { axisMotionSnapshot, planAxisMotion, type AxisMotionFront, type AxisMotionSnapshot } from './gridAxisMotion';
import { animateGridAxes, type GridAxisMotionEffects, type GridAxisMotionPlan } from './gridAxisMotionEffects';
import type { GridAxisProjection } from './gridAxisProjection';
import type { GridAxisMetrics } from './gridAxisMetrics';
import type { AxisGatherDrop } from './useAxisGather';
import { GRID_COLUMN_HEADER_HEIGHT, GRID_ROW_HEADER_WIDTH } from './gridGeometry';

type Snapshot = {
  rows: AxisMotionSnapshot; columns: AxisMotionSnapshot; topologyKey: string;
  activeSheetId?: string | null; allowed: boolean; owner?: symbol | null; drop?: AxisGatherDrop; shift?: AxisMotionFront;
};

function topology(items: AxisMotionSnapshot) {
  return [items.filter((item) => item.saved).map((item) => [item.key, item.size]).sort(),
    items.flatMap((item, index) => item.saved ? [] : [[index, item.key, item.size]])];
}

export function useGridAxisMotion({ gridRef, scrollContainerRef, projection, rowMetrics, columnMetrics, sheetId, activeSheetId, owner, drop, shift, enabled, sortingDialogOpen }: {
  gridRef: RefObject<HTMLDivElement | null>;
  scrollContainerRef: RefObject<HTMLElement | null>;
  projection: GridAxisProjection;
  rowMetrics: GridAxisMetrics;
  columnMetrics: GridAxisMetrics;
  sheetId: string;
  activeSheetId?: string | null;
  owner?: symbol | null;
  drop?: AxisGatherDrop;
  shift?: AxisMotionFront;
  enabled: boolean;
  sortingDialogOpen: boolean;
}) {
  const previous = useRef<Snapshot>(undefined);
  const beforeSort = useRef<Snapshot>(undefined);
  const effects = useRef<GridAxisMotionEffects>(undefined);
  const activePlan = useRef<GridAxisMotionPlan | null>(null);
  const [plan, setPlan] = useState<GridAxisMotionPlan | null>(null);
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  const clear = useCallback(() => {
    effects.current?.cancel();
    effects.current = undefined;
    if (activePlan.current) { activePlan.current = null; setPlan(null); }
  }, []);
  useEffect(() => {
    const element = scrollContainerRef.current;
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const invalidate = () => clear();
    const changePreference = () => { setReduced(preference!.matches); clear(); };
    element?.addEventListener('scroll', invalidate, { passive: true });
    preference?.addEventListener?.('change', changePreference);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(invalidate);
    if (element) observer?.observe(element);
    return () => {
      element?.removeEventListener('scroll', invalidate);
      preference?.removeEventListener?.('change', changePreference);
      observer?.disconnect();
      effects.current?.cancel();
    };
  }, [clear, scrollContainerRef]);
  useLayoutEffect(() => {
    const element = scrollContainerRef.current;
    const left = element?.scrollLeft ?? 0; const top = element?.scrollTop ?? 0;
    const width = Math.max(0, (element?.clientWidth || 800) - GRID_ROW_HEADER_WIDTH);
    const height = Math.max(0, (element?.clientHeight || 600) - GRID_COLUMN_HEADER_HEIGHT);
    const rows = axisMotionSnapshot(projection.rows, rowMetrics);
    const columns = axisMotionSnapshot(projection.columns, columnMetrics);
    const allowed = enabled && !reduced && (activeSheetId === undefined || activeSheetId === sheetId);
    const topologyKey = JSON.stringify([sheetId, topology(rows), topology(columns)]);
    const before = previous.current;
    const snapshot = { rows, columns, topologyKey, activeSheetId, allowed, owner, drop, shift };
    previous.current = snapshot;
    if (sortingDialogOpen) {
      // Sorting publishes optimistically behind the modal. Keep its starting layout
      // so the user sees the motion after the modal closes, even on a slow save.
      beforeSort.current ??= snapshot;
      clear();
      return;
    }
    const fromSort = beforeSort.current;
    beforeSort.current = undefined;
    if (!before) return;
    // Successful gather settlement and its order commit share a React batch, unlike superseding intent.
    const newDrop = before.drop !== drop ? drop : undefined;
    const newShift = before.shift !== shift ? shift : undefined;
    const settledGather = owner === null && before.owner != null && before.owner === newDrop?.owner;
    const origin = fromSort ?? before;
    if (origin.topologyKey !== topologyKey || (fromSort ? !enabled || reduced
      : !allowed || (!before.allowed && !newShift) || before.activeSheetId !== activeSheetId || (before.owner !== owner && !settledGather))) { clear(); return; }
    if (JSON.stringify([origin.rows, origin.columns]) === JSON.stringify([rows, columns])) return;
    const displayed = effects.current?.displayedOffsets();
    const front = newDrop ?? newShift;
    const fronts = fromSort ? [] : [...(activePlan.current?.fronts ?? []).filter((item) => item.axis !== front?.axis), ...(front ? [front] : [])];
    const next = { rows: planAxisMotion(origin.rows, rows, top, height, displayed?.rows),
      columns: fromSort ? [] : planAxisMotion(origin.columns, columns, left, width, displayed?.columns), fronts };
    clear();
    if (next.rows.some((item) => item.delta) || next.columns.some((item) => item.delta)) {
      activePlan.current = next;
      setPlan(next);
    }
  }, [scrollContainerRef, projection.rows, projection.columns, rowMetrics, columnMetrics, enabled, activeSheetId, sheetId, owner, drop, shift, clear, reduced, sortingDialogOpen]);
  useLayoutEffect(() => {
    if (!plan || !gridRef.current) return;
    const motion = animateGridAxes(gridRef.current, plan, () => {
      activePlan.current = null; setPlan(null);
    });
    effects.current = motion;
    return motion.cancel;
  }, [gridRef, plan]);
  return plan;
}
