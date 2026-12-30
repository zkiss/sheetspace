import { useState } from 'react';
import type { FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { applyWorkbookOperation, replayCellPersistenceWrites, type AppliedWorkbookOperation, type WorkbookOperationResult } from '@application/core/userActions';
import { replayWorkbookOperation } from '@application/core/replayWorkbookOperation';
import { createAxisReorder } from './axisReorder';
import { useExtractionReplay } from './useExtractionReplay';
import { cellHistoryFeedback, scopedHistoryFeedback } from './cellHistoryFeedback';
import type { WorkbookController } from './workbookControllerTypes';

type AxisOptions = Parameters<typeof createAxisReorder>[0];
type ExtractionOptions = Parameters<typeof useExtractionReplay>[0];

export function useMixedHistory(options: Omit<AxisOptions, 'setReplayFailure' | 'clearOtherFailures' | 'setMutationFailure'> & {
  setMutationFailure: (failure: WorkbookController['mutationFailure']) => void;
  submit: ExtractionOptions['submit'];
  applyResult: (result: WorkbookOperationResult) => AppliedWorkbookOperation | undefined;
  formulaResults: FormulaEvaluationSnapshot;
  setCellFeedback: (feedback: WorkbookController['contentHistoryFeedback']) => void;
  replaySemantic: (transaction: import('@application/core/contentHistory').ContentTransaction, direction: 'undo' | 'redo') => void;
  replayFunction: (transaction: import('@application/core/contentHistory').ContentTransaction, direction: 'undo' | 'redo') => void;
  replayRecord: (transaction: import('@application/core/contentHistory').ContentTransaction, direction: 'undo' | 'redo') => void;
}) {
  const [orderFailure, setOrderFailure] = useState<WorkbookController['orderReplayFailure']>();
  const extraction = useExtractionReplay({
    history: options.history, hasPending: options.hasPending, submit: options.submit,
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
  function rejectBlocked(direction: 'undo' | 'redo') {
    const transaction = direction === 'undo' ? options.history.peekUndo() : options.history.peekRedo();
    if (!transaction) return;
    if (transaction.kind === 'axis-order') {
      setOrderFailure(options.hasPendingAxisCreation?.(transaction.order.sheetId) ? 'pending-axis-creation' : 'pending-model-transition');
    } else if (transaction.kind === 'extraction') extraction.rejectPending();
    else options.setMutationFailure('pending-model-transition');
  }
  function replay(direction: 'undo' | 'redo') {
    const transaction = direction === 'undo' ? options.history.peekUndo() : options.history.peekRedo();
    if (!transaction) return;
    if ((transaction.kind === 'semantic' || transaction.kind === 'model-record') && options.hasPending()) return;
    if (transaction.kind === 'function') { if (!options.hasPending()) options.replayFunction(transaction, direction); return; }
    if (transaction.kind === 'semantic') return options.replaySemantic(transaction, direction);
    if (transaction.kind === 'model-record') return options.replayRecord(transaction, direction);
    if (transaction.kind === 'extraction') return extraction.replay(transaction, direction);
    if (transaction.kind === 'axis-order') return axis.replay(transaction.order, direction);
    if (options.hasPending()) return;
    const presentationSheetId = transaction.kind === 'formatting' ? transaction.formatting.sheetId : transaction.kind === 'axis-size' ? transaction.axisSize.sheetId : undefined;
    if ((presentationSheetId && options.admissionLocks.current.has(presentationSheetId))
      || transaction.affected.sheetIds.some((id) => options.admissionLocks.current.has(id))
      || transaction.writes.some((write) => options.admissionLocks.current.has(write.sheetId))) {
      options.setMutationFailure('pending-model-transition');
      return;
    }
    const source = options.current.current;
    if (transaction.kind === 'operation') {
      const { before, after } = transaction.operation;
      const result = replayWorkbookOperation(source, direction === 'undo' ? after : before, direction === 'undo' ? before : after);
      if (!result.ok || !result.value.persistence) { options.setMutationFailure('stale-history'); return; }
      options.applyResult(result);
      options.enqueue(crypto.randomUUID(), result.value.persistence);
      options.setMutationFailure(undefined);
      completeReplay(direction, transaction.identity, undefined);
      return;
    }
    if (transaction.kind === 'axis-size') {
      const { sheetId, before, after } = transaction.axisSize;
      const operationId = crypto.randomUUID();
      const result = applyWorkbookOperation(source, { kind: 'write-axis-sizes', operationId, sheetId, writes: direction === 'undo' ? before : after });
      if (!result.ok) return;
      if (result.value.changed && result.value.persistence) {
        options.applyResult(result);
        options.enqueue(operationId, result.value.persistence);
      }
      options.setMutationFailure(undefined);
      completeReplay(direction, transaction.identity, undefined);
      return;
    }
    if (transaction.kind === 'formatting') {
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
  return { replay, rejectBlocked, reorder: axis.reorder, clearFeedback, orderFailure, extractionFailure: extraction.failure };
}
