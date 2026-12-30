import { useState } from 'react';
import { replayLocalRecord } from '@application/core/localRecordReplay';
import type { ContentHistory, ContentTransaction } from '@application/core/contentHistory';
import type { Workbook } from '@workbook/core/model';
import type { TransitionFailure } from './workbookControllerTypes';

type Candidate = { ok: true; value: Workbook } | { ok: false; reason: 'stale-history' };
type Submission = { result: Candidate | TransitionFailure; completion: Promise<Candidate | TransitionFailure> };

export function useRecordReplay(options: {
  history: ContentHistory;
  submit: (transform: (current: Workbook) => Candidate, success: () => void) => Submission;
  publishHistory: () => void;
}) {
  const [state, setState] = useState<{ pending: boolean; error?: string }>({ pending: false });
  function replay(transaction: ContentTransaction, direction: 'undo' | 'redo') {
    if (transaction.kind !== 'model-record' || state.pending) return;
    const submission = options.submit((current) => {
      try { return { ok: true, value: replayLocalRecord(current, transaction.record, direction) }; }
      catch { return { ok: false, reason: 'stale-history' }; }
    }, () => {
      if (options.history.commitGuarded(direction, transaction.identity)) options.publishHistory();
    });
    if (!submission.result.ok) { setState({ pending: false, error: 'Could not replay the record.' }); return; }
    setState({ pending: true });
    void submission.completion.then((result) => {
      setState(result.ok ? { pending: false } : { pending: false, error: 'Could not save the history change.' });
    }, () => setState({ pending: false, error: 'Could not save the history change.' }));
  }
  return { state, blocked: () => state.pending, replay };
}
