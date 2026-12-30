import type { SortCriterion, Workbook } from '@workbook/core/model';
import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { configureSorting } from '@application/core/configureSorting';
import { replayStructural } from '@application/core/extractionHistory';
import type { ContentHistory, ContentTransaction } from '@application/core/contentHistory';
import type { SortingResult, SortingSubmission } from './workbookControllerTypes';
import { submitStructuralHistoryReplay } from './structuralHistoryReplay';

type Candidate = { ok: true; value: Workbook; changed: boolean } | { ok: false; reason: 'invalid-sorting' | 'sorting-history-too-large' | 'stale-history' };
type Submission = { result: Candidate | import('./workbookControllerTypes').TransitionFailure; completion: Promise<Candidate | import('./workbookControllerTypes').TransitionFailure> };

export function createSortingHistory(options: {
  submit: (transform: (source: Workbook) => Candidate, success: (before: Workbook, after: Workbook) => void) => Submission;
  history: ContentHistory;
  calculation: FormulaCalculation;
  publish: () => void;
  publishReplay: (before: Workbook, after: Workbook) => void;
  reportReplayFailure: (failure: 'stale-history' | 'history-save-failed' | undefined) => void;
}) {
  function replay(transaction: ContentTransaction, direction: 'undo' | 'redo') {
    if (transaction.kind !== 'semantic') return;
    const { before, after } = transaction.snapshots;
    const expected = direction === 'undo' ? after : before;
    const target = direction === 'undo' ? before : after;
    options.reportReplayFailure(undefined);
    submitStructuralHistoryReplay({
      history: options.history, transaction, direction, submit: options.submit,
      transform: (current): Candidate => {
        const delta = replayStructural(current, expected, target);
        if (!delta.ok) return { ok: false, reason: 'stale-history' };
        return { ok: true, value: delta.value, changed: true };
      },
      onCommit: options.publishReplay,
      onFailure: (reason) => options.reportReplayFailure(reason === 'stale-history' ? 'stale-history' : 'history-save-failed'),
    });
  }
  function configure(sheetId: string, criteria: readonly SortCriterion[]): SortingSubmission {
    const submission = options.submit((source) => {
      const configured = configureSorting(source, sheetId, criteria, options.calculation);
      if (configured.status === 'rejected') return { ok: false, reason: 'invalid-sorting' };
      if (configured.status === 'unchanged') return { ok: true, value: source, changed: false };
      if (!options.history.canRecordSemantic(source, configured.workbook)) return { ok: false, reason: 'sorting-history-too-large' };
      return { ok: true, value: configured.workbook, changed: true };
    }, (before, after) => {
      options.history.recordSemantic(before, after);
      options.publish();
    });
    return submission as { result: SortingResult; completion: Promise<SortingResult> };
  }
  return { replay, configure };
}

