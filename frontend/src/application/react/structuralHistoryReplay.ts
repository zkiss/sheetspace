import type { Workbook } from '@workbook/core/model';
import type { ContentHistory, ContentTransaction } from '@application/core/contentHistory';
import type { TransitionFailure } from './workbookControllerTypes';

type Candidate = { ok: true; value: Workbook } | { ok: false; reason: string };

export function submitStructuralHistoryReplay<T extends Candidate>(options: {
  history: ContentHistory;
  transaction: ContentTransaction;
  direction: 'undo' | 'redo';
  transform: (current: Workbook) => T;
  submit: (transform: (current: Workbook) => T, success: (before: Workbook, after: Workbook) => void) => {
    result: T | TransitionFailure;
    completion: Promise<T | TransitionFailure>;
  };
  onCommit: (before: Workbook, after: Workbook) => void;
  onFailure: (reason: string) => void;
}) {
  const submission = options.submit(options.transform, (before, after) => {
    if (options.history.commitGuarded(options.direction, options.transaction.identity)) options.onCommit(before, after);
  });
  if (!submission.result.ok) options.onFailure(submission.result.reason);
  else void submission.completion.then((result) => {
    if (!result.ok) options.onFailure(result.reason);
  }, () => options.onFailure('persistence-failed'));
}
