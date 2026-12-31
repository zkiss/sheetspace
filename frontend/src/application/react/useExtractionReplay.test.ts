import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ContentHistory } from '@application/core/contentHistory';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useExtractionReplay } from './useExtractionReplay';

it('does not move a different history entry when an extraction settles late', () => {
  const workbook = workbookWithSheets([sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 })]);
  const history = new ContentHistory();
  history.recordExtraction(workbook, workbook);
  let settle = () => {};
  const publishHistory = vi.fn();
  const { result } = renderHook(() => useExtractionReplay({
    history, hasPending: () => false, clearFeedback: vi.fn(), publishHistory,
    submit: (transform, success) => {
      const prepared = transform(workbook);
      settle = () => success(workbook, workbook);
      return { result: prepared, completion: Promise.resolve(prepared) };
    },
  }));
  act(() => result.current.replay(history.peekUndo()!, 'undo'));
  history.recordExtraction(workbook, workbook);
  const newer = history.peekUndo()!.identity;
  act(() => settle());
  expect(history.peekUndo()?.identity).toBe(newer);
  expect(history.canRedo).toBe(false);
  expect(publishHistory).not.toHaveBeenCalled();
});

it('reports stale extraction without moving history when the live source changed', () => {
  const before = workbookWithSheets([sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 })]);
  const after = structuredClone(before);
  after.documents.s!.content.rows.reverse();
  const history = new ContentHistory();
  history.recordExtraction(before, after);
  const live = structuredClone(after);
  live.documents.s!.content.rows.push('new-row');
  const publishHistory = vi.fn();
  const { result } = renderHook(() => useExtractionReplay({
    history, hasPending: () => false, clearFeedback: vi.fn(), publishHistory,
    submit: (transform) => {
      const prepared = transform(live);
      return { result: prepared, completion: Promise.resolve(prepared) };
    },
  }));
  const transaction = history.peekUndo()!;
  act(() => result.current.replay(transaction, 'undo'));
  expect(result.current.failure).toBe('stale-extraction-history');
  expect(history.peekUndo()).toEqual(transaction);
  expect(history.canRedo).toBe(false);
  expect(publishHistory).not.toHaveBeenCalled();
});

it('retains extraction history and reports persistence failure when acceptance later fails', async () => {
  const workbook = workbookWithSheets([sheetDocument({ id: 's', name: 'Source', rowCount: 1, columnCount: 1 })]);
  const history = new ContentHistory();
  history.recordExtraction(workbook, workbook);
  const transaction = history.peekUndo()!;
  const publishHistory = vi.fn();
  let rejectPersistence = () => {};
  const { result } = renderHook(() => useExtractionReplay({
    history, hasPending: () => false, clearFeedback: vi.fn(), publishHistory,
    submit: (transform) => ({
      result: transform(workbook),
      completion: new Promise((resolve) => {
        rejectPersistence = () => resolve({ ok: false, reason: 'persistence-failed' });
      }),
    }),
  }));
  act(() => result.current.replay(transaction, 'undo'));
  expect(result.current.failure).toBeUndefined();
  await act(async () => rejectPersistence());
  expect(result.current.failure).toBe('persistence-failed');
  expect(history.peekUndo()).toEqual(transaction);
  expect(history.canRedo).toBe(false);
  expect(publishHistory).not.toHaveBeenCalled();
});
