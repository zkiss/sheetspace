import { useState } from 'react';
import type { FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { applyWorkbookOperation, replayCellPersistenceWrites, type AppliedWorkbookOperation, type WorkbookOperationResult } from '@application/core/userActions';
import { createAxisReorder } from './axisReorder';
import { useExtractionReplay } from './useExtractionReplay';
import { cellHistoryFeedback, scopedHistoryFeedback } from './cellHistoryFeedback';
import type { WorkbookController } from './workbookControllerTypes';

type AxisOptions = Parameters<typeof createAxisReorder>[0];
type ExtractionOptions = Parameters<typeof useExtractionReplay>[0];

export function useMixedHistory(options: Omit<AxisOptions, 'setReplayFailure' | 'clearOtherFailures'> & {
  submit: ExtractionOptions['submit'];
  requireAuthority: boolean;
  applyResult: (result: WorkbookOperationResult) => AppliedWorkbookOperation | undefined;
  formulaResults: FormulaEvaluationSnapshot;
  setCellFeedback: (feedback: WorkbookController['contentHistoryFeedback']) => void;
  replaySemantic: (transaction: import('@application/core/contentHistory').ContentTransaction, direction: 'undo' | 'redo') => void;
  replayRecord: (transaction: import('@application/core/contentHistory').ContentTransaction, direction: 'undo' | 'redo') => void;
}) {
  const [orderFailure, setOrderFailure] = useState<WorkbookController['orderReplayFailure']>();
  const extraction = useExtractionReplay({
    history: options.history, current: () => options.current.current, requireAuthority: options.requireAuthority, hasPending: options.hasPending, submit: options.submit,
    clearFeedback: () => options.setCellFeedback(undefined), publishHistory: options.publishHistory,
    clearOtherFailures: () => setOrderFailure(undefined),
  });
  function clearFailures() {
    setOrderFailure(undefined);
    extraction.clearFailure();
  }
  function clearFeedback() {
    clearFailures();
    options.setCellFeedback(undefined);
  }
  const axis = createAxisReorder({ ...options, setReplayFailure: setOrderFailure, clearOtherFailures: extraction.clearFailure });
  function completeReplay(direction: 'undo' | 'redo', identity: number, feedback: WorkbookController['contentHistoryFeedback']) {
    if (!options.history.commitGuarded(direction, identity)) return;
    clearFailures();
    options.setCellFeedback(feedback);
    options.publishHistory();
  }
  function replay(direction: 'undo' | 'redo') {
    const transaction = direction === 'undo' ? options.history.peekUndo() : options.history.peekRedo();
    if (!transaction) return;
    if ((transaction.kind === 'semantic' || transaction.kind === 'model-record') && options.hasPending()) return;
    if (transaction.kind === 'semantic') return options.replaySemantic(transaction, direction);
    if (transaction.kind === 'model-record') return options.replayRecord(transaction, direction);
    if (transaction.kind === 'extraction') return extraction.replay(transaction, direction);
    if (transaction.kind === 'axis-order' && transaction.order) return axis.replay(transaction.order, direction);
    if (options.hasPending()) return;
    const formatSheetId = transaction.formatting?.sheetId;
    if ((formatSheetId && options.admissionLocks.current.has(formatSheetId))
      || transaction.writes.some((write) => options.admissionLocks.current.has(write.sheetId))) {
      options.setMutationFailure('pending-model-transition');
      return;
    }
    const source = options.current.current;
    if (transaction.kind === 'formatting' && transaction.formatting) {
      const { sheetId, before, after } = transaction.formatting;
      const operationId = crypto.randomUUID();
      const result = applyWorkbookOperation(source, { kind: 'write-number-formats', operationId, sheetId, writes: direction === 'undo' ? before : after });
      if (!result.ok) return;
      let feedback: WorkbookController['contentHistoryFeedback'];
      if (result.value.changed && result.value.persistence?.kind === 'write-number-formats') {
        options.applyResult(result);
        options.enqueue(operationId, result.value.persistence);
        feedback = scopedHistoryFeedback(operationId, source.documents[sheetId]!, result.value.persistence.writes);
      }
      options.setMutationFailure(undefined);
      completeReplay(direction, transaction.identity, feedback);
      return;
    }
    const applied = options.applyResult(replayCellPersistenceWrites(source, transaction.writes, direction === 'undo' ? 'after' : 'before'));
    if (!applied?.changed || applied.persistence?.kind !== 'write-cells') return;
    const operationId = crypto.randomUUID();
    options.enqueue(operationId, applied.persistence);
    completeReplay(direction, transaction.identity, cellHistoryFeedback(operationId, applied.persistence.writes, applied.affected, source, options.formulaResults));
  }
  return { replay, reorder: axis.reorder, clearFeedback, orderFailure, extractionFailure: extraction.failure };
}
