import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ContentHistory } from '@application/core/contentHistory';
import { captureLocalRecord } from '@application/core/localRecordReplay';
import { deferred } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useRecordReplay } from './useRecordReplay';

function fixture() {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 1, columnCount: 1 });
  const before = workbookWithSheets([sheet]);
  const after = workbookWithSheets([{ ...sheet, content: { ...sheet.content, rows: [...sheet.content.rows, 'record'] } }]);
  const history = new ContentHistory();
  history.recordModelRecord(captureLocalRecord(before, after, 's', 'record'));
  return { before, after, history, transaction: history.peekUndo()! };
}

it('does not consume history when the current record is stale', () => {
  const { before, history, transaction } = fixture();
  const publishHistory = vi.fn();
  const { result } = renderHook(() => useRecordReplay({ history, publishHistory, submit: (transform) => {
    const candidate = transform(before);
    return { result: candidate, completion: Promise.resolve(candidate) };
  } }));
  act(() => result.current.replay(transaction, 'undo'));
  expect(result.current.state.error).toBe('Could not replay the record.');
  expect(history.peekUndo()).toEqual(transaction);
  expect(publishHistory).not.toHaveBeenCalled();
});

it('blocks another record replay until a failed inverse settles', async () => {
  const { before, after, history, transaction } = fixture();
  const pending = deferred<{ ok: false; reason: 'persistence-failed' }>();
  const submit = vi.fn(() => ({ result: { ok: true as const, value: before }, completion: pending.promise }));
  const publishHistory = vi.fn();
  const { result } = renderHook(() => useRecordReplay({ history, publishHistory, submit }));
  act(() => result.current.replay(transaction, 'undo'));
  expect(result.current.blocked()).toBe(true);
  act(() => result.current.replay(transaction, 'undo'));
  expect(submit).toHaveBeenCalledOnce();
  await act(async () => pending.resolve({ ok: false, reason: 'persistence-failed' }));
  expect(result.current.blocked()).toBe(false);
  expect(result.current.state.error).toBe('Could not save the history change.');
  expect(history.peekUndo()).toEqual(transaction);
  expect(publishHistory).not.toHaveBeenCalled();
  expect(after.documents.s!.content.rows).toContain('record');
});
