import type { SortCriterion, Workbook } from '@workbook/core/model';
import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { configureSorting } from '@application/core/configureSorting';
import { replayDelta, semantic } from '@application/core/extractionHistory';
import type { ContentHistory, ContentTransaction } from '@application/core/contentHistory';
import type { SortingResult, SortingSubmission } from './workbookControllerTypes';

type Candidate = { ok: true; value: Workbook; changed: boolean } | { ok: false; reason: 'invalid-sorting' | 'sorting-history-too-large' | 'stale-history' };
type Submission = { result: Candidate | import('./workbookControllerTypes').TransitionFailure; completion: Promise<Candidate | import('./workbookControllerTypes').TransitionFailure> };

export function createSortingHistory(options: {
  submit: (transform: (source: Workbook) => Candidate, success: (before: Workbook, after: Workbook) => void, replay?: { transitionId: string; direction: 'undo' | 'redo' }) => Submission;
  history: ContentHistory;
  calculation: FormulaCalculation;
  publish: () => void;
  publishReplay: (before: Workbook, after: Workbook) => void;
  reportReplayFailure: (failure: 'stale-history' | 'history-save-failed' | undefined) => void;
}) {
  function replay(transaction: ContentTransaction, direction: 'undo' | 'redo') {
    if (!transaction.snapshots) return;
    const { before, after } = transaction.snapshots;
    const expected = direction === 'undo' ? after : before;
    const target = direction === 'undo' ? before : after;
    const replay = transaction.transitionId ? { transitionId: transaction.transitionId, direction } : undefined;
    options.reportReplayFailure(undefined);
    const submission = options.submit((current) => {
      const delta = replay ? replayMembership(current, expected, target)
        : replayDelta(semantic(current), semantic(expected), semantic(target), current, target);
      if (!delta.ok) return { ok: false, reason: 'stale-history' };
      const next = delta.value as Workbook;
      next.manifest.revision = current.manifest.revision;
      for (const [id, sheet] of Object.entries(next.documents)) sheet.revision = current.documents[id]?.revision ?? 0;
      return { ok: true, value: next, changed: true };
    }, (beforeReplay, afterReplay) => {
      if (options.history.commitGuarded(direction, transaction.identity)) options.publishReplay(beforeReplay, afterReplay);
    }, replay);
    void submission.completion.then((result) => {
      if (!result.ok) options.reportReplayFailure(result.reason === 'stale-history' ? 'stale-history' : 'history-save-failed');
    }, () => options.reportReplayFailure('history-save-failed'));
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

function replayMembership(current: Workbook, expected: Workbook, target: Workbook) {
  const expectedProjection = semantic({ ...expected, functions: current.functions });
  for (const [id, sheet] of Object.entries(expectedProjection.documents)) {
    const live = current.documents[id];
    if (!target.documents[id] && live) {
      sheet.frame = { ...sheet.frame, position: live.frame.position, size: live.frame.size };
    }
  }
  const destination = { ...target, functions: current.functions };
  return replayDelta(semantic(current), expectedProjection, semantic(destination), current, destination);
}
