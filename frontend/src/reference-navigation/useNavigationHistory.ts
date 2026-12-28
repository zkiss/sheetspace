import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sameSelectionIdentity } from '@grid/cellInteraction';
import { appendNavigationContext, EMPTY_NAVIGATION_HISTORY, traverseNavigationHistory, type NavigationContext } from './navigationHistory';

const SETTLE_MS = 2_000;

type SelectionMovement = { departure: NavigationContext; arrival?: NavigationContext; kind: 'click' | 'stroke'; owner?: symbol; ready: boolean; captureNext: boolean };

export type NavigationOperation = (() => void) & { generation: number; complete: () => void; cancel: () => void; isCurrent: () => boolean; isLatest: () => boolean };

export function useNavigationHistory({ capture, restore, selection }: {
  capture: () => NavigationContext;
  selection?: NavigationContext['selection'];
  restore: (context: NavigationContext, operation: NavigationOperation) => void;
}) {
  const history = useRef(EMPTY_NAVIGATION_HISTORY);
  const [revision, setRevision] = useState(0);
  const timer = useRef<number>(undefined);
  const selectionMovement = useRef<SelectionMovement>(undefined);
  const nextOperation = useRef(0);
  const activeOperation = useRef<number>(undefined);
  const pendingExplicitNavigation = useRef<number>(undefined);
  const transientRetirement = useRef<() => void>(undefined);
  const retireTransient = useCallback(() => {
    const retire = transientRetirement.current;
    transientRetirement.current = undefined;
    retire?.();
  }, []);
  const captureRef = useRef(capture);
  captureRef.current = capture;
  const commit = useCallback(() => {
    // A jump schedules state changes in its caller. Read the capture function
    // from the committed render rather than retaining the departure render.
    const current = captureRef.current();
    const movement = selectionMovement.current;
    selectionMovement.current = undefined;
    const arrival = movement?.arrival && !sameSelectionIdentity(movement.arrival.selection, current.selection) ? movement.arrival : current;
    if (!movement) history.current = appendNavigationContext(history.current, arrival);
    else if (!sameSelectionIdentity(movement.departure.selection, arrival.selection)) {
      history.current = appendNavigationContext(appendNavigationContext(history.current, movement.departure), arrival);
    }
    setRevision((current) => current + 1);
  }, []);
  // The initial viewing context must remain reachable after the first pan.
  useLayoutEffect(() => {
    if (history.current.entries.length !== 0) return;
    history.current = appendNavigationContext(history.current, captureRef.current());
    setRevision((current) => current + 1);
  }, []);
  const flushMovement = useCallback(() => {
    const hadTimer = timer.current !== undefined;
    if (hadTimer) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (selectionMovement.current || hadTimer) commit();
  }, [commit]);
  const scheduleMovement = useCallback(() => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      commit();
    }, SETTLE_MS);
  }, [commit]);
  const beginSelectionMovement = useCallback((kind: 'click' | 'stroke', owner?: symbol, displayedViewport?: NavigationContext['viewport']) => {
    if (kind === 'stroke' && selectionMovement.current?.kind === 'stroke') { selectionMovement.current.captureNext = true; scheduleMovement(); return; }
    flushMovement();
    const departure = captureRef.current();
    selectionMovement.current = { departure: displayedViewport ? { ...departure, viewport: displayedViewport } : departure, kind, owner, ready: false, captureNext: kind === 'stroke' };
    if (kind === 'stroke') scheduleMovement();
    setRevision((current) => current + 1);
  }, [flushMovement, scheduleMovement]);
  const finishSelectionMovement = useCallback((owner: symbol) => {
    const movement = selectionMovement.current;
    if (movement?.kind !== 'click' || movement.owner !== owner) return;
    movement.ready = true;
    setRevision((current) => current + 1);
  }, []);
  useLayoutEffect(() => {
    const movement = selectionMovement.current;
    if (movement?.captureNext) {
      movement.captureNext = false;
      movement.arrival = captureRef.current();
    }
    if (movement?.ready) commit();
  });
  const recordUserMovement = useCallback(() => {
    // Grid scroll has already changed by the time its native event arrives;
    // cancel any incomplete restore before starting its settled destination.
    // Invalidate the operation before releasing movement recording. A cancelled
    // restore must not keep suppressing every later ordinary pan or zoom.
    activeOperation.current = undefined;
    pendingExplicitNavigation.current = undefined;
    retireTransient();
    if (selectionMovement.current) flushMovement();
    scheduleMovement();
  }, [retireTransient, scheduleMovement, flushMovement]);
  const explicitNavigation = useCallback((navigate: (operation: NavigationOperation) => void) => {
    history.current = { ...history.current, entries: history.current.entries.slice(0, history.current.cursor + 1) };
    const replacing = activeOperation.current !== undefined;
    const generation = ++nextOperation.current;
    activeOperation.current = generation;
    pendingExplicitNavigation.current = generation;
    retireTransient();
    if (activeOperation.current !== generation) return;
    flushMovement();
    if (!replacing) commit();
    const complete = () => {
      // A newer jump or traversal owns the current context. Its predecessor
      // must not append an arrival or release the newer operation's guard.
      if (activeOperation.current !== generation) return;
      commit();
      activeOperation.current = undefined;
      pendingExplicitNavigation.current = undefined;
    };
    const cancel = () => {
      if (activeOperation.current !== generation) return;
      activeOperation.current = undefined;
      pendingExplicitNavigation.current = undefined;
      setRevision((current) => current + 1);
    };
    const operation = Object.assign(complete, { generation, complete, cancel, isCurrent: () => activeOperation.current === generation, isLatest: () => nextOperation.current === generation });
    navigate(operation);
  }, [commit, flushMovement, retireTransient]);
  const transientNavigation = useCallback((navigate: (operation: NavigationOperation) => void, onRetire: () => void) => {
    if (selectionMovement.current) flushMovement();
    const previous = transientRetirement.current;
    const generation = ++nextOperation.current;
    activeOperation.current = generation;
    pendingExplicitNavigation.current = undefined;
    transientRetirement.current = onRetire;
    const complete = () => {
      if (activeOperation.current !== generation) return;
      activeOperation.current = undefined;
      transientRetirement.current = undefined;
    };
    const cancel = () => {
      if (activeOperation.current !== generation) return;
      activeOperation.current = undefined;
      retireTransient();
    };
    previous?.();
    if (activeOperation.current === generation) navigate(Object.assign(complete, {
      generation, complete, cancel, isCurrent: () => activeOperation.current === generation,
      isLatest: () => nextOperation.current === generation,
    }));
  }, [retireTransient, flushMovement]);
  const traverse = useCallback((direction: 'back' | 'forward') => {
    flushMovement();
    const unsettled = activeOperation.current !== undefined;
    const returnToDeparture = direction === 'back' && pendingExplicitNavigation.current === activeOperation.current && pendingExplicitNavigation.current !== undefined;
    if (!returnToDeparture && !traverseNavigationHistory(history.current, direction)) return false;
    // Incidental selection changes are not destinations, but Forward still
    // needs the actual departure context.
    if (!unsettled) {
      const entries = [...history.current.entries];
      entries[history.current.cursor] = captureRef.current();
      history.current = { ...history.current, entries };
    }
    const next = returnToDeparture
      ? { history: history.current, context: history.current.entries[history.current.cursor] }
      : traverseNavigationHistory(history.current, direction);
    if (!next) return false;
    history.current = next.history;
    pendingExplicitNavigation.current = undefined;
    const generation = ++nextOperation.current;
    activeOperation.current = generation;
    retireTransient();
    if (activeOperation.current !== generation) return true;
    const complete = () => {
      // An old rAF or React commit must never release suppression for a newer
      // traversal. Completion is owned by the restore adapter, not a timer.
      if (activeOperation.current === generation) activeOperation.current = undefined;
    };
    restore(next.context, Object.assign(complete, { generation, complete, cancel: complete, isCurrent: () => activeOperation.current === generation, isLatest: () => nextOperation.current === generation }));
    setRevision((current) => current + 1);
    return true;
  }, [flushMovement, restore, retireTransient]);
  useEffect(() => () => { if (timer.current !== undefined) window.clearTimeout(timer.current); }, []);
  const pendingMovement = selectionMovement.current;
  const selectionChanged = pendingMovement !== undefined && !sameSelectionIdentity(pendingMovement.departure.selection,
    !pendingMovement.captureNext && pendingMovement.arrival ? pendingMovement.arrival.selection : selection === undefined ? capture().selection : selection);
  return {
    beginSelectionMovement, finishSelectionMovement,
    ownershipGeneration: () => nextOperation.current,
    cancelPendingNavigation: () => { activeOperation.current = undefined; pendingExplicitNavigation.current = undefined; retireTransient(); },
    canGoBack: history.current.cursor > 0 || pendingExplicitNavigation.current !== undefined || selectionChanged,
    canGoForward: !selectionChanged && history.current.cursor >= 0 && history.current.cursor < history.current.entries.length - 1,
    explicitNavigation,
    transientNavigation,
    recordUserMovement,
    revision,
    traverse,
  };
}
