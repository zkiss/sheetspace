import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ContentHistory } from '@application/core/contentHistory';
import type { FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { shiftAxis } from '@workbook/mutations/reorderAxis';
import { useMixedHistory } from './useMixedHistory';

describe('mixed history feedback', () => {
  it('clears an extraction replay failure when an order redo succeeds', () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 });
    const workbook = workbookWithSheets([sheet]);
    const current = { current: workbook };
    const history = new ContentHistory();
    history.recordExtraction(workbook, workbook);
    let pending = false;
    const enqueue = vi.fn();
    const { result } = renderHook(() => useMixedHistory({
      current, history, setWorkbook: vi.fn(), enqueue, hasPending: () => pending,
      admissionLocks: { current: new Set() }, setMutationFailure: vi.fn(),
      setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory: vi.fn(),
      formulaResults: {} as FormulaEvaluationSnapshot, applyResult: vi.fn(), replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
      submit: () => { throw new Error('unexpected submission'); },
    }));

    act(() => result.current.reorder('s', 'row', (source) => shiftAxis(source, 's', 'row', [sheet.content.rows[0]!], 1)));
    act(() => result.current.replay('undo'));
    expect(current.current.documents.s!.content.rows).toEqual(sheet.content.rows);
    pending = true;
    act(() => result.current.replay('undo'));
    expect(result.current.extractionFailure).toBe('pending-model-transition');
    expect(history.peekUndo()?.kind).toBe('extraction');
    expect(history.peekRedo()?.kind).toBe('axis-order');

    pending = false;
    act(() => result.current.replay('redo'));
    expect(current.current.documents.s!.content.rows).toEqual([...sheet.content.rows].reverse());
    expect(result.current.extractionFailure).toBeUndefined();
    expect(history.peekUndo()?.kind).toBe('axis-order');
    expect(history.canRedo).toBe(false);
    expect(enqueue).toHaveBeenCalledTimes(3);
  });

  it('retains failed replay feedback until a successful different action or reset', () => {
    const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 });
    const workbook = workbookWithSheets([sheet]);
    const current = { current: workbook };
    const history = new ContentHistory();
    let pending = false;
    const { result, rerender } = renderHook(() => useMixedHistory({
      current, history, setWorkbook: vi.fn(), enqueue: vi.fn(), hasPending: () => pending,
      admissionLocks: { current: new Set() }, setMutationFailure: vi.fn(),
      setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory: vi.fn(),
      formulaResults: {} as FormulaEvaluationSnapshot, applyResult: vi.fn(), replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
      submit: () => { throw new Error('unexpected submission'); },
    }));
    act(() => result.current.reorder('s', 'row', (source) => shiftAxis(source, 's', 'row', [sheet.content.rows[0]!], 1)));
    current.current = workbook;
    act(() => result.current.replay('undo'));
    expect(result.current.orderFailure).toBe('order-conflict');
    rerender();
    expect(result.current.orderFailure).toBe('order-conflict');
    act(() => result.current.clearFeedback());
    expect(result.current.orderFailure).toBeUndefined();
    history.clear();
    history.recordExtraction(workbook, workbook);
    pending = true;
    act(() => result.current.replay('undo'));
    expect(result.current.extractionFailure).toBe('pending-model-transition');
    pending = false;
    act(() => result.current.reorder('s', 'row', (source) => shiftAxis(source, 's', 'row', [sheet.content.rows[0]!], 1)));
    expect(result.current.extractionFailure).toBeUndefined();
  });
});

it('keeps a formatting transaction in place when replay is blocked or its target is invalid', () => {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 });
  const history = new ContentHistory();
  const before = [{ scope: 'row' as const, targetId: 'deleted', properties: { fontWeight: null } }];
  const after = [{ scope: 'row' as const, targetId: 'deleted', properties: { fontWeight: 'bold' as const } }];
  history.recordFormatting({ sheetId: 's', before, after });
  const enqueue = vi.fn();
  const setMutationFailure = vi.fn();
  const locks = { current: new Set(['s']) };
  const { result } = renderHook(() => useMixedHistory({
    current: { current: workbookWithSheets([sheet]) }, history,
    setWorkbook: vi.fn(), enqueue, hasPending: () => false, admissionLocks: locks, setMutationFailure,
    setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory: vi.fn(),
    formulaResults: {} as FormulaEvaluationSnapshot, applyResult: vi.fn(), replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
    submit: () => { throw new Error('unexpected submission'); },
  }));
  act(() => result.current.replay('undo'));
  expect(setMutationFailure).toHaveBeenCalledWith('pending-model-transition');
  locks.current.clear();
  act(() => result.current.replay('undo'));
  expect(history.peekUndo()?.formatting?.before).toEqual(before);
  expect(history.canRedo).toBe(false);
  expect(enqueue).not.toHaveBeenCalled();
});

it.each(['semantic', 'function'] as const)('holds %s replay behind a pending creation fence and delegates after release', (kind) => {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 });
  const workbook = workbookWithSheets([sheet]);
  const history = new ContentHistory();
  if (kind === 'semantic') {
    const after = structuredClone(workbook); after.documents.s!.content.rows.reverse();
    history.recordSemantic(workbook, after);
  } else history.recordFunction({ after: { name: 'f', parameters: [], body: '1' } });
  const transaction = history.peekUndo();
  const replaySemantic = vi.fn(), replayFunction = vi.fn(), enqueue = vi.fn(), publishHistory = vi.fn();
  let pending = true;
  const { result } = renderHook(() => useMixedHistory({
    current: { current: workbook }, history, setWorkbook: vi.fn(), enqueue, hasPending: () => pending,
    admissionLocks: { current: new Set() }, setMutationFailure: vi.fn(), setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory,
    formulaResults: {} as FormulaEvaluationSnapshot, applyResult: vi.fn(), replayFunction, replayRecord: vi.fn(), replaySemantic,
    submit: () => { throw new Error('unexpected submission'); },
  }));
  act(() => result.current.replay('undo'));
  expect(replaySemantic).not.toHaveBeenCalled(); expect(replayFunction).not.toHaveBeenCalled();
  expect(history.peekUndo()).toEqual(transaction);
  pending = false;
  act(() => result.current.replay('undo'));
  expect(kind === 'semantic' ? replaySemantic : replayFunction).toHaveBeenCalledWith(transaction, 'undo');
  expect(enqueue).not.toHaveBeenCalled(); expect(publishHistory).not.toHaveBeenCalled();
});

it.each(['axis-size', 'formatting'] as const)('completes a %s replay already at its target without a save', (kind) => {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 });
  const history = new ContentHistory();
  if (kind === 'axis-size') history.recordAxisSize({ sheetId: 's', before: [{ axis: 'row', axisId: sheet.content.rows[0]!, size: null }], after: [{ axis: 'row', axisId: sheet.content.rows[0]!, size: 50 }] });
  else history.recordFormatting({ sheetId: 's', before: [{ scope: 'row', targetId: sheet.content.rows[0]!, properties: { fontWeight: null } }], after: [{ scope: 'row', targetId: sheet.content.rows[0]!, properties: { fontWeight: 'bold' } }] });
  const enqueue = vi.fn(), publishHistory = vi.fn(), applyResult = vi.fn(), setMutationFailure = vi.fn();
  const { result } = renderHook(() => useMixedHistory({
    current: { current: workbookWithSheets([sheet]) }, history, setWorkbook: vi.fn(), enqueue, hasPending: () => false,
    admissionLocks: { current: new Set() }, setMutationFailure, setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory,
    formulaResults: {} as FormulaEvaluationSnapshot, applyResult, replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
    submit: () => { throw new Error('unexpected submission'); },
  }));
  act(() => result.current.replay('undo'));
  expect(enqueue).not.toHaveBeenCalled(); expect(applyResult).not.toHaveBeenCalled();
  expect(setMutationFailure).toHaveBeenCalledWith(undefined);
  expect(history.canUndo).toBe(false); expect(history.canRedo).toBe(true); expect(publishHistory).toHaveBeenCalledOnce();
});

it('retains axis-size history when its stable target has been removed', () => {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 });
  const history = new ContentHistory();
  history.recordAxisSize({ sheetId: 's', before: [{ axis: 'row', axisId: 'deleted', size: null }], after: [{ axis: 'row', axisId: 'deleted', size: 50 }] });
  const enqueue = vi.fn(), publishHistory = vi.fn();
  const { result } = renderHook(() => useMixedHistory({
    current: { current: workbookWithSheets([sheet]) }, history, setWorkbook: vi.fn(), enqueue, hasPending: () => false,
    admissionLocks: { current: new Set() }, setMutationFailure: vi.fn(), setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory,
    formulaResults: {} as FormulaEvaluationSnapshot, applyResult: vi.fn(), replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
    submit: () => { throw new Error('unexpected submission'); },
  }));
  act(() => result.current.replay('undo'));
  expect(history.canUndo).toBe(true); expect(history.canRedo).toBe(false);
  expect(enqueue).not.toHaveBeenCalled(); expect(publishHistory).not.toHaveBeenCalled();
});

it('retains a stale frame operation without enqueueing or publishing', () => {
  const sheet = sheetDocument({ id: 's', name: 'Source' });
  const workbook = workbookWithSheets([sheet]);
  const history = new ContentHistory();
  history.recordOperation({ before: { kind: 'move-sheet-frame', sheetId: 's', position: { x: 1, y: 1 } }, after: { kind: 'move-sheet-frame', sheetId: 's', position: { x: 2, y: 2 } } }, { sheetIds: ['s'], cells: [] });
  const enqueue = vi.fn(), publishHistory = vi.fn(), setMutationFailure = vi.fn(), applyResult = vi.fn();
  const { result } = renderHook(() => useMixedHistory({
    current: { current: workbook }, history, setWorkbook: vi.fn(), enqueue, hasPending: () => false,
    admissionLocks: { current: new Set() }, setMutationFailure, setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory,
    formulaResults: {} as FormulaEvaluationSnapshot, applyResult, replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
    submit: () => { throw new Error('unexpected submission'); },
  }));
  act(() => result.current.replay('undo'));
  expect(setMutationFailure).toHaveBeenCalledWith('stale-history');
  expect(history.canUndo).toBe(true); expect(history.canRedo).toBe(false);
  expect(enqueue).not.toHaveBeenCalled(); expect(publishHistory).not.toHaveBeenCalled(); expect(applyResult).not.toHaveBeenCalled();
});

it('reports a model-transition fence for blocked axis history without an axis creation', () => {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 });
  const workbook = workbookWithSheets([sheet]);
  const history = new ContentHistory();
  history.recordOrder({ sheetId: 's', axis: 'row', before: sheet.content.rows, after: [...sheet.content.rows].reverse() });
  const transaction = history.peekUndo();
  const enqueue = vi.fn(), publishHistory = vi.fn();
  const { result } = renderHook(() => useMixedHistory({
    current: { current: workbook }, history, setWorkbook: vi.fn(), enqueue, hasPending: () => true,
    hasPendingAxisCreation: () => false, admissionLocks: { current: new Set() },
    setMutationFailure: vi.fn(), setContentHistoryFeedback: vi.fn(), setCellFeedback: vi.fn(), publishHistory,
    formulaResults: {} as FormulaEvaluationSnapshot, applyResult: vi.fn(), replayFunction: vi.fn(), replayRecord: vi.fn(), replaySemantic: vi.fn(),
    submit: () => { throw new Error('unexpected submission'); },
  }));
  act(() => result.current.rejectBlocked('undo'));
  expect(result.current.orderFailure).toBe('pending-model-transition');
  expect(history.peekUndo()).toEqual(transaction);
  expect(history.canRedo).toBe(false);
  expect(enqueue).not.toHaveBeenCalled();
  expect(publishHistory).not.toHaveBeenCalled();
});
