import { useState } from 'react';
import type { Workbook } from '@workbook/core/model';
import type { ContentHistory, ContentTransaction } from '@application/core/contentHistory';
import { prepareExtractionReplay, type ExtractionReplayResult } from '@application/core/extractionHistory';
import type { ExtractionReplayFailure, TransitionFailure } from './workbookControllerTypes';
import { submitStructuralHistoryReplay } from './structuralHistoryReplay';

type ReplayResult = { ok: true; value: Workbook } | Extract<ExtractionReplayResult, { ok: false }> | TransitionFailure;

export function useExtractionReplay(options: {
  history: ContentHistory;
  hasPending: () => boolean;
  clearFeedback: () => void;
  publishHistory: () => void;
  clearOtherFailures?: () => void;
  submit: (transform: (current: Workbook) => ReplayResult, success: (before: Workbook, after: Workbook) => void) => { result: ReplayResult; completion: Promise<ReplayResult> };
}) {
  const [failure, setFailure] = useState<ExtractionReplayFailure>();
  function replay(transaction: ContentTransaction, direction: 'undo' | 'redo') {
    options.clearFeedback();
    setFailure(undefined);
    if (options.hasPending()) {
      setFailure('pending-model-transition');
      return;
    }
    submitStructuralHistoryReplay({
      history: options.history, transaction, direction, submit: options.submit,
      transform: (current) => {
        const prepared = prepareExtractionReplay(current, transaction, direction);
        return prepared.ok ? { ok: true, value: prepared.workbook } : prepared;
      },
      onCommit: () => {
        setFailure(undefined);
        options.clearOtherFailures?.();
        options.publishHistory();
      },
      onFailure: (reason) => setFailure(reason as ExtractionReplayFailure),
    });
  }
  return { failure, clearFailure: () => setFailure(undefined), rejectPending: () => { options.clearFeedback(); setFailure('pending-model-transition'); }, replay };
}
