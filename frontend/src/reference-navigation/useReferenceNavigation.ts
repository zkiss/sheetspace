import { useEffect, useRef, useState } from 'react';
import { addressRangeOf, cellAddressOf, stableRangeAt } from '@workbook/core/cellIdentity';
import { findSheetById } from '@workbook/read/queries';
import { type CellRange } from '@workbook/core/address';
import { type SheetDocument, type Workbook } from '@workbook/core/model';
import type { ReferenceNavigationTarget } from '@grid/cellInteractionContracts';
import type { FormulaInspectionReference } from '@workbook/formula/formulaInspectionContracts';
import { detailedViewportScaleForSheet, rangeFitsSheetViewport } from '@grid/gridGeometry';
import { clampWorkspaceZoom, type WorkspaceTargetRect, workspaceRectForFrame, WORKSPACE_NAVIGATION_TRANSITION_MS } from '@workspace/workspaceGeometry';
import type { NavigationOperation } from './useNavigationHistory';

type ReferenceMotionOptions = { forceOversized?: boolean; minimumScale?: number; naturalScale?: number; onSettled?: () => void; onFailure?: (reason: 'unavailable' | 'cancelled') => void };
type ResolveTarget = () => { target: WorkspaceTargetRect; options: ReferenceMotionOptions } | undefined;

const NAVIGATION_HIGHLIGHT_MS = 1200;

function normalizedRange(reference: FormulaInspectionReference, sheet: SheetDocument): CellRange | undefined {
  if (reference.target.kind === 'range') {
    if (!reference.target.range) return undefined;
    const resolved = addressRangeOf(sheet.content, reference.target.range);
    if (!resolved) return undefined;
    const { start, end } = resolved;
    return {
      start: {
        columnIndex: Math.min(start.columnIndex, end.columnIndex),
        rowIndex: Math.min(start.rowIndex, end.rowIndex),
      },
      end: {
        columnIndex: Math.max(start.columnIndex, end.columnIndex),
        rowIndex: Math.max(start.rowIndex, end.rowIndex),
      },
    };
  }

  const address = reference.target.identity
    ? cellAddressOf(sheet.content, reference.target.identity)
    : undefined;
  return address ? { start: address, end: address } : undefined;
}

export function useReferenceNavigation({
  navigateToTarget,
  navigateDestination,
  onSelectReferenceTarget,
  onExplicitNavigation,
  startNavigation,
  workbook,
}: {
  navigateToTarget: (
    target: WorkspaceTargetRect,
    options?: { forceOversized?: boolean; minimumScale?: number; naturalScale?: number; onSettled?: () => void; onFailure?: (reason: 'unavailable' | 'cancelled') => void },
  ) => () => void;
  navigateDestination?: (sheetId: string, target: WorkspaceTargetRect, options: ReferenceMotionOptions, resolveTarget?: ResolveTarget) => () => void;
  onSelectReferenceTarget: (target: ReferenceNavigationTarget) => void;
  onExplicitNavigation?: (navigate: (operation: NavigationOperation | (() => void)) => void) => void;
  startNavigation?: (operation: NavigationOperation, target: ReferenceNavigationTarget, startViewport: (settled: () => void, failed: (reason: 'unavailable' | 'cancelled') => void) => () => void, onReady: () => void, onRetire?: () => void) => void;
  workbook: Workbook;
}) {
  const latestWorkbook = useRef(workbook);
  latestWorkbook.current = workbook;
  const nextHighlightIdentity = useRef(1);
  const arrivalSequence = useRef(0);
  const [highlight, setHighlight] =
    useState<{ target: ReferenceNavigationTarget; identity: number } | null>(null);
  const [navigationMotion, setNavigationMotion] = useState(false);

  useEffect(() => {
    if (!highlight) {
      return;
    }

    const timeout = window.setTimeout(
      () => {
        setHighlight(null);
      },
      NAVIGATION_HIGHLIGHT_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [highlight]);

  useEffect(() => {
    if (!navigationMotion || navigateDestination) {
      return;
    }

    const timeout = window.setTimeout(
      () => setNavigationMotion(false),
      WORKSPACE_NAVIGATION_TRANSITION_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [navigationMotion, navigateDestination]);

  function navigateTarget(target: ReferenceNavigationTarget, targetSheet: SheetDocument, options: { forceOversized?: boolean } = {}) {
    const normalized: CellRange | undefined = target.kind === 'range'
      ? addressRangeOf(targetSheet.content, target.range)
      : (() => {
        const address = target.target.cell && cellAddressOf(targetSheet.content, target.target.cell);
        return address ? { start: address, end: address } : undefined;
      })();
    if (!normalized) return false;
    const navigate = (operation: NavigationOperation | (() => void)) => {
      const complete = typeof operation === 'function' && 'complete' in operation ? operation.complete : operation;
      const generation = typeof operation === 'function' && 'generation' in operation
        ? operation.generation : nextHighlightIdentity.current++;
      const navigationOperation = typeof operation === 'function' && 'complete' in operation
        ? operation : Object.assign(complete, { generation, complete, cancel: () => {}, isCurrent: () => true, isLatest: () => true });
      const sequence = ++arrivalSequence.current;
      let published = false;
      setHighlight(null);
      const retire = () => {
        if (arrivalSequence.current !== sequence) return;
        arrivalSequence.current += 1;
        setHighlight(null);
        setNavigationMotion(false);
      };
      const arrive = () => {
        if (published || arrivalSequence.current !== sequence || !navigationOperation.isCurrent()) return;
        published = true;
        onSelectReferenceTarget(target);
        if (arrivalSequence.current !== sequence || !navigationOperation.isCurrent()) return;
        setHighlight({ target, identity: generation });
      };
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      setNavigationMotion(!reduceMotion);
      const resolveTarget: ResolveTarget = () => {
        const sheet = findSheetById(latestWorkbook.current, targetSheet.id);
        if (!sheet) return undefined;
        const range = target.kind === 'range' ? addressRangeOf(sheet.content, target.range) : undefined;
        if (target.kind === 'range' ? !range : !target.target.cell || !cellAddressOf(sheet.content, target.target.cell)) return undefined;
        return { target: workspaceRectForFrame(sheet.frame), options: {
          forceOversized: options.forceOversized ?? (target.kind === 'range' && !rangeFitsSheetViewport(range!, sheet)),
          minimumScale: detailedViewportScaleForSheet(sheet),
          naturalScale: clampWorkspaceZoom(1 / sheet.frame.visualScale),
        } };
      };
      const startViewport = (settled: () => void, failed: (reason: 'unavailable' | 'cancelled') => void = () => {}) => (navigateDestination ? (rect: WorkspaceTargetRect, motionOptions: Parameters<NonNullable<typeof navigateDestination>>[2]) => navigateDestination(targetSheet.id, rect, motionOptions, resolveTarget) : navigateToTarget)(workspaceRectForFrame(targetSheet.frame), {
        forceOversized: options.forceOversized ?? (target.kind === 'range' && !rangeFitsSheetViewport(normalized, targetSheet)),
        minimumScale: detailedViewportScaleForSheet(targetSheet),
        naturalScale: clampWorkspaceZoom(1 / targetSheet.frame.visualScale),
        onSettled: () => {
          if (navigateDestination && arrivalSequence.current === sequence) setNavigationMotion(false);
          settled();
        },
        onFailure: failed,
      });
      if (startNavigation) startNavigation(navigationOperation, target, startViewport, arrive, retire);
      else {
        arrive();
        if (arrivalSequence.current !== sequence || !navigationOperation.isCurrent()) return;
        let pending = true;
        startViewport(() => {
          if (!pending) return;
          pending = false;
          navigationOperation.complete();
        }, () => {
          if (!pending) return;
          pending = false;
          retire();
        });
      }
    };
    if (onExplicitNavigation) onExplicitNavigation(navigate); else navigate(() => {});
    return true;
  }

  function navigateReference(reference: FormulaInspectionReference) {
    const targetSheet = findSheetById(workbook, reference.target.sheetId);
    if (!targetSheet || !reference.navigable) {
      return false;
    }

    const range = normalizedRange(reference, targetSheet);
    if (!range) return false;
    // normalizedRange only returns addresses resolved from this same durable content.
    const stableRange = stableRangeAt(targetSheet.content, range)!;
    const target: ReferenceNavigationTarget = reference.target.kind === 'range'
      ? { kind: 'range', sheetId: targetSheet.id, range: stableRange }
      : { kind: 'cell', target: { sheetId: targetSheet.id, cell: stableRange.start } };
    return navigateTarget(target, targetSheet);
  }

  return {
    clearNavigationHighlight: () => { arrivalSequence.current += 1; setHighlight(null); setNavigationMotion(false); },
    navigateReference,
    navigateTarget,
    navigationHighlight: highlight?.target ?? null,
    navigationHighlightIdentity: highlight?.identity,
    navigationMotion,
  };
}
