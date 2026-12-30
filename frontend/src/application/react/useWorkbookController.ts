import { useFunctionCommands } from './useFunctionCommands'; import type { StableCellIdentity, Workbook } from '@workbook/core/model';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { calculationProjection, type CalculationImpact } from '@workbook/read/calculationProjection';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { workbookApi, WorkbookApiError, type WorkbookApi } from '@infrastructure/persistence/workbookApi';
import { useRecordReplay } from './useRecordReplay'; import { entryModel } from './entryModel';
import { useRecordDeletion } from './useRecordDeletion'; import { submitRecordDeletion } from './submitRecordDeletion';
import { modelTransitionRejection } from './modelTransitionRejection'; import { useMissingEntrySessions } from './useMissingEntrySessions';
import { loadDemoWorkbook } from './loadDemoWorkbook'; import { useContentHistoryFeedback } from './useContentHistoryFeedback'; import { useLifecycleSettlement } from './useLifecycleSettlement';
import { recordActionHistory, type WorkbookOperationInput } from './recordActionHistory'; import { useMixedHistory } from './useMixedHistory'; import { extractionCommand } from './extractionCommand';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { createEmptyWorkbook, validateSheetName } from '@workbook/mutations/operations';
import { gatherAxis, shiftAxis } from '@workbook/mutations/reorderAxis';
import { cellRawContent, findSheetById, sheetsInOrder } from '@workbook/read/queries';
import { type CellKey } from '@workbook/core/address';
import {
  applyBackendWorkbookReconciliation, applyWorkbookOperation, applyStoredCellWrites,
  prepareStoredPasteCellWrites, prepareStoredMoveCellWrites, type AppliedWorkbookOperation, type WorkbookOperationResult, type CellWriteResult, type WorkbookOperation,
} from '@application/core/userActions';
import type { ClipboardParseResult } from '@application/core/clipboardPayload';
import { snapshotCellHistoryFeedback } from './cellHistoryFeedback';
import { createSortingHistory } from './sortingHistory'; import { submitSortedOrigin } from './submitSortedOrigin';
import { reportOriginatingFailure, submitOriginatingLifecycle, submitSortedDeletion } from './submitOriginatingLifecycle';
import { reorderOrigin } from './axisReorder';
import { ContentHistory } from '@application/core/contentHistory'; import { bindSheetToModel, unbindSheetFromModel, replaceModelDeclaration } from '@application/core/modelLifecycle';
import { renameColumn } from '@application/core/renameColumn'; import { deleteRow, deleteRows } from '@application/core/deleteRow';
import { deleteColumn, deleteColumns } from '@application/core/deleteColumn'; import { addDataModel } from '@workbook/mutations/dataModel';
import { appendAndSortModelEntry, materializeAppendedModelRow } from '@application/core/modelRowAppend';
import { settleSorting } from '@application/core/settleSorting';
import { prepareCellEdit } from '@application/core/cellInputPreparation';
import { ModelEntrySessions } from '@application/core/modelEntrySession';
import { admitEntryRecord } from '@application/core/admitEntryRecord';
import { settleSheetCreation } from './settleSheetCreation';
import { WorkbookMutationBarrier } from '@application/core/workbookMutationBarrier';
import { useSavedSheetAutosave } from './useSavedSheetAutosave'; import { useGridAxisCreationOperations } from './useGridAxisCreationOperations'; import { createSortedAxis } from './sortedAxisCreation';
import { useSheetCreationOperations } from '@application/react/useSheetCreationOperations';
import { useStartupWorkbookLoad } from './useStartupWorkbookLoad'; import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import { calculationRequest, mergeCalculationImpacts, type CalculationRequest, type SetWorkbook } from '@calculation/workbookCalculation';
export type { WorkbookCommands, ModelCommandResult, DataModelCommandSubmission, RenameColumnResult, RenameColumnSubmission, PasteCellsResult, MoveCellsResult, ContentHistoryCellSnapshot, ContentHistoryFeedback, WorkbookController } from './workbookControllerTypes';
import type { WorkbookController, WorkbookControllerState, TransitionFailure, RenameSheetResult, PasteCellsResult, MoveCellsResult } from './workbookControllerTypes';
export function useWorkbookController({
  apiClient,
  calculationObserver,
  calculator,
  initialWorkbook,
}: {
  apiClient?: Partial<WorkbookApi>;
  calculationObserver?: (impact: CalculationImpact) => void;
  calculator?: FormulaCalculation;
  initialWorkbook?: Workbook;
}): WorkbookController {
  const resolvedApiClient = apiClient ?? workbookApi;
  const [controllerState, setControllerState] = useState<WorkbookControllerState>(() => {
    const workbook = initialWorkbook ?? createEmptyWorkbook();
    return {
      workbook,
      calculationRequest: calculationRequest(workbook, { kind: 'structure' }),
    };
  });
  const { calculationRequest: pendingCalculation, workbook } = controllerState;
  const optimisticWorkbook = useRef(workbook);
  const entrySessionsRef = useRef<ModelEntrySessions | undefined>(undefined);
  entrySessionsRef.current ??= new ModelEntrySessions();
  const entrySessions = entrySessionsRef.current;
  const [, setEntryRevision] = useState(0);
  const publishEntries = () => setEntryRevision((revision) => revision + 1);
  const admissionLocks = useRef(new Set<string>());
  const barrierRef = useRef<WorkbookMutationBarrier | undefined>(undefined);
  barrierRef.current ??= new WorkbookMutationBarrier();
  const admissionFence = barrierRef.current;
  const appliedCalculation = useRef<CalculationRequest | undefined>(undefined);
  const contentHistoryRef = useRef<ContentHistory | undefined>(undefined);
  contentHistoryRef.current ??= new ContentHistory();
  const contentHistory = contentHistoryRef.current;
  const [, setHistoryRevision] = useState(0);
  const [contentHistoryFeedback, setContentHistoryFeedback] = useContentHistoryFeedback();
  const [mutationFailure, setMutationFailure] = useState<WorkbookController['mutationFailure']>();
  const setWorkbook = useCallback<SetWorkbook>((update, impact) => {
    const nextWorkbook = typeof update === 'function'
      ? update(optimisticWorkbook.current)
      : update;
    optimisticWorkbook.current = nextWorkbook;
    setControllerState((current) => {
      if (nextWorkbook === current.workbook) {
        return current;
      }
      if (impact.kind === 'none') {
        return { ...current, workbook: nextWorkbook };
      }
      const pendingImpact: CalculationImpact =
        appliedCalculation.current === current.calculationRequest
          ? { kind: 'none' }
          : current.calculationRequest.impact;
      return {
        workbook: nextWorkbook,
        calculationRequest: calculationRequest(
          nextWorkbook,
          mergeCalculationImpacts(pendingImpact, impact),
        ),
      };
    });
  }, []);
  const persistenceCoordinatorRef = useRef<WorkbookPersistenceCoordinator | undefined>(undefined);
  persistenceCoordinatorRef.current ??= new WorkbookPersistenceCoordinator();
  const persistenceCoordinator = persistenceCoordinatorRef.current; useMissingEntrySessions(persistenceCoordinator, entrySessions, admissionLocks);
  persistenceCoordinator.setRecovery({
    currentWorkbook: () => optimisticWorkbook.current,
    loadWorkbook: resolvedApiClient.loadWorkbook ?? workbookApi.loadWorkbook,
    reconcile: (next) => {
      setWorkbook(next, { kind: 'structure' }); for (const id of Object.keys(next.documents)) axisCreation.confirmSheetRestored(id);
    },
  });
  const committedCalculation = useRef<FormulaCalculation | undefined>(undefined);
  committedCalculation.current ??= calculator ?? new FormulaCalculation();
  const calculationObserverRef = useRef(calculationObserver);
  const savedAutosave = useSavedSheetAutosave({
    persistenceCoordinator,
    resolvedApiClient, setWorkbook,
    workbook,
  });
  const publishHistory = () => { mixedHistory.clearFeedback(); setHistoryRevision((revision) => revision + 1); };
  const recordSemantic = (before: Workbook, after: Workbook, reservation?: { identity: number; generation: number }) => {
    if (!contentHistory.canRecordSemantic(before, after)) contentHistory.clear();
    else contentHistory.recordSemantic(before, after, reservation);
    publishHistory();
  };
  const resetHistory = () => {
    for (const id of Object.keys(optimisticWorkbook.current.documents)) axisCreation.confirmSheetRestored(id);
    contentHistory.clear(); publishHistory(); };
  const lifecycle = useLifecycleSettlement({ current: optimisticWorkbook, setWorkbook, autosave: savedAutosave, resetHistory, reportReloadedFailure: () => setMutationFailure('save-failed') });
  const { createSheet, creatingFrames, hasPendingCreations, clearFailures: clearCreationFailures, saveStatus: creationSaveStatus } = useSheetCreationOperations({
    schedule: (request) => persistenceCoordinator.serializeWorkbook(request),
    currentWorkbook: () => optimisticWorkbook.current,
    resolvedApiClient,
    reserveHistory: () => contentHistory.reserve(), settleCreation: (baseline, request, receipt, reservation) => {
      const before = optimisticWorkbook.current;
      const created = settleSheetCreation({ baseline, request, receipt, current: () => optimisticWorkbook.current, coordinator: persistenceCoordinator, setWorkbook });
      if (created) recordSemantic(before, optimisticWorkbook.current, reservation);
      return created;
    },
  });
  const { isStartupLoading, retryStartupLoad, startupLoad } = useStartupWorkbookLoad({
    initialWorkbook,
    markSaved: savedAutosave.markSaved,
    resolvedApiClient,
    setWorkbook,
  });
  const calculated = useMemo(
    () => {
      const nextCalculation = committedCalculation.current!.fork();
      calculationObserverRef.current?.(pendingCalculation.impact);
      const results = nextCalculation.updateStored(
        pendingCalculation.projection,
        pendingCalculation.workbook,
        pendingCalculation.impact,
      );
      return { nextCalculation, results };
    },
    [pendingCalculation],
  );
  useLayoutEffect(() => {
    committedCalculation.current = calculated.nextCalculation;
    appliedCalculation.current = pendingCalculation;
  }, [calculated, pendingCalculation]);
  const formulaResults = calculated.results;
  function applyResult(result: WorkbookOperationResult): AppliedWorkbookOperation | undefined {
    if (!result.ok) return undefined;
    setWorkbook(result.value.nextWorkbook, result.value.calculationImpact);
    return result.value;
  }
  function applyAction(action: WorkbookOperationInput, recordContentHistory = true, stored = false): WorkbookOperationResult {
    const pendingRejection = rejectPendingModelTransition();
    if (pendingRejection) return pendingRejection;
    const operation = { ...action, operationId: crypto.randomUUID() } as WorkbookOperation;
    const result = stored && operation.kind === 'write-cells' ? applyStoredCellWrites(optimisticWorkbook.current, operation.writes) : applyWorkbookOperation(optimisticWorkbook.current, operation);
    if (result.ok && result.value.affected.sheetIds.some((id) => admissionLocks.current.has(id))) {
      setMutationFailure('pending-model-transition');
      return { ok: false, reason: 'pending-model-transition' };
    }
    if ((operation.kind === 'write-cells' || operation.kind === 'rename-sheet') && result.ok && result.value.changed && (sheetsInOrder(optimisticWorkbook.current).some((sheet) => sheet.sorting?.length) || sheetsInOrder(result.value.nextWorkbook).some((sheet) => sheet.sorting?.length))) {
      const submitted = submitSortedOrigin({ before: optimisticWorkbook.current, candidate: result.value.nextWorkbook, impact: operation.kind === 'rename-sheet' ? { kind: 'structure' } : result.value.calculationImpact, calculation: committedCalculation.current!, history: contentHistory, submit: (candidate, success) => applyModelLifecycleTransition(() => ({ ok: true as const, value: candidate }), success, true, undefined, { reportFailure: true }), publish: publishHistory });
      if (!submitted.ok) return submitted;
      setMutationFailure(undefined);
      return { ok: true, value: { ...result.value, nextWorkbook: submitted.value, calculationImpact: { kind: 'structure' } } };
    }
    const applied = applyResult(result);
    if (result.ok) setMutationFailure(undefined);
    if (applied?.changed) {
      savedAutosave.enqueue(operation.operationId, applied.persistence);
      if (recordContentHistory && recordActionHistory(contentHistory, operation, applied)) {
        publishHistory();
      }
    }
    return result;
  }
  function rejectPendingModelTransition(): { ok: false; reason: 'pending-model-transition' } | undefined {
    if (!lifecycle.hasPending() && !replayFenceBlocked()) return undefined;
    setMutationFailure('pending-model-transition');
    return { ok: false, reason: 'pending-model-transition' };
  }
  const replayFenceBlocked = () => savedAutosave.reloading() || admissionFence.held || recordReplay.blocked() || recordDeletion.blocked() || functions.blocked();
  function applyReconciliation(reconciliation: Parameters<typeof applyBackendWorkbookReconciliation>[1], reservation?: { identity: number; generation: number }) {
    const before = optimisticWorkbook.current;
    const applied = applyResult(applyBackendWorkbookReconciliation(before, reconciliation));
    if (!applied) return applied;
    if (reconciliation.kind !== 'append-row') { if (applied.changed) recordSemantic(before, optimisticWorkbook.current, reservation); return applied; }
    // The append route materializes and persists the derived row; the frontend only
    // mirrors it locally and never sends the protected write on the ordinary route.
    const next = materializeAppendedModelRow(applied.nextWorkbook, reconciliation.sheetId, reconciliation.rowId);
    if (next !== applied.nextWorkbook) {
      setWorkbook(next, { kind: 'structure' });
    }
    if (applied.changed) recordSemantic(before, optimisticWorkbook.current, reservation);
    return applied;
  }
  function applyModelLifecycleTransition<T extends { ok: true; value: Workbook } | { ok: false }>(transform: (source: Workbook) => T, onSuccess?: (before: Workbook, after: Workbook) => void, protectEntryContents = false, publication?: import('./workbookControllerTypes').LifecyclePublication, options?: { axisOwner?: string; deferPublication?: boolean; reportFailure?: boolean }): Readonly<{ result: T | TransitionFailure; completion: Promise<T | TransitionFailure> }> {
    if (replayFenceBlocked()) {
      setMutationFailure('pending-model-transition');
      const result = { ok: false, reason: 'pending-model-transition' } as const;
      return { result, completion: Promise.resolve(result) };
    }
    const before = optimisticWorkbook.current;
    const result = transform(before);
    if (!result.ok || result.value === before) return { result, completion: Promise.resolve(result) };
    const rejected = transitionRejection(before, result.value, protectEntryContents, options?.axisOwner);
    if (rejected) return { result: rejected, completion: Promise.resolve(rejected) };
    return { result, completion: lifecycle.submit(before, result, onSuccess && ((after) => onSuccess(before, after)), publication, options?.deferPublication, options?.reportFailure) as Promise<T | TransitionFailure> };
  }
  function transitionRejection(before: Workbook, after: Workbook, protectEntryContents: boolean, axisOwner?: string) {
    const rejection = modelTransitionRejection({ before, after, protectEntryContents, admissionLocks: admissionLocks.current, entrySessions,
      axisPending: axisOwner ? !axisCreation.admitsOwner(axisOwner) : axisCreation.hasUnsettled(),
      sheetPending: hasPendingCreations(), lifecyclePending: lifecycle.hasPending(), failedPrerequisite: savedAutosave.hasFailedPrerequisiteForModelTransition(),
    });
    if (rejection?.reason === 'pending-model-transition') setMutationFailure(rejection.reason);
    return rejection;
  }
  function applyOriginatingLifecycle<T extends { ok: true; value: Workbook } | { ok: false }>(transform: (source: Workbook) => T, publication?: import('./workbookControllerTypes').LifecyclePublication, onSuccess?: () => void, isNoop?: (final: Workbook) => boolean, forceSemanticHistory = false) {
    const submission = submitOriginatingLifecycle({ before: optimisticWorkbook.current, transform, publication, replayUnresolved: recordReplay.state.pending, calculation: committedCalculation.current!, history: contentHistory, submit: applyModelLifecycleTransition, isNoop, forceSemanticHistory, publish: () => { onSuccess?.(); publishHistory(); } });
    reportOriginatingFailure(submission.result, setMutationFailure); return submission;
  }
  function deleteSheetCommand(sheetId: string): WorkbookOperationResult {
    const pendingRejection = rejectPendingModelTransition();
    if (pendingRejection) return pendingRejection;
    if (admissionLocks.current.has(sheetId) || entrySessions.hasUnfinished(sheetId)) {
      setMutationFailure('pending-model-transition');
      return { ok: false, reason: 'pending-model-transition' };
    }
    const before = optimisticWorkbook.current;
    const operation = { kind: 'delete-sheet', operationId: crypto.randomUUID(), sheetId } as const; const result = applyWorkbookOperation(optimisticWorkbook.current, operation);
    const sorted = submitSortedDeletion(optimisticWorkbook.current, result, (candidate) => applyOriginatingLifecycle(() => ({ ok: true as const, value: candidate }), undefined, () => entrySessions.remove(sheetId)).result);
    if (sorted) return sorted;
    const applied = applyResult(result);
    if (result.ok) setMutationFailure(undefined);
    if (applied?.changed) entrySessions.remove(sheetId);
    if (!applied?.changed || !applied.persistence) return result;
    savedAutosave.supersedeSheetOperations(sheetId);
    axisCreation.prepareSheetDeletion(sheetId);
    savedAutosave.enqueue(operation.operationId, applied.persistence);
    recordSemantic(before, applied.nextWorkbook);
    return result;
  }
  function renameSheetCommand(sheetId: string, name: string): RenameSheetResult {
    const pendingRejection = rejectPendingModelTransition();
    if (pendingRejection) return pendingRejection;
    const sourceWorkbook = optimisticWorkbook.current;
    const validation = validateSheetName(name, sheetsInOrder(sourceWorkbook), sheetId);
    if (!findSheetById(sourceWorkbook, sheetId)) return { ok: false, reason: 'unknown-sheet' };
    if (!validation.ok) return validation;
    const result = applyAction({ kind: 'rename-sheet', sheetId, name });
    if (!result.ok && (result.reason === 'pending-model-transition' || result.reason === 'pending-axis-creation' || result.reason === 'pending-sheet-creation' || result.reason === 'blocked-persistence-prerequisite' || result.reason === 'persistence-failed' || result.reason === 'sorting-history-too-large')) return { ok: false, reason: result.reason };
    return result.ok ? { ok: true, value: result.value.nextWorkbook } : { ok: false, reason: 'unknown-sheet' };
  }
  const axisCreation = useGridAxisCreationOperations({
    createSorted: (entry) => createSortedAxis({ entry, before: optimisticWorkbook.current, replayUnresolved: recordReplay.state.pending, calculation: committedCalculation.current!, history: contentHistory, submit: (transform, success, protect, publication) => applyModelLifecycleTransition(transform, success, protect, publication, { axisOwner: entry.operationId }), publish: publishHistory }),
    hasPendingRecreation: savedAutosave.hasPendingRecreation,
    currentWorkbook: () => optimisticWorkbook.current,
    persistenceCoordinator,
    reconcile: applyReconciliation, reserveHistory: () => contentHistory.reserve(),
    resolvedApiClient,
    setWorkbook,
  });
  function updateCellContent(sheetId: string, cellKey: CellKey, raw: string): CellWriteResult {
    const pendingRejection = rejectPendingModelTransition();
    if (pendingRejection) return pendingRejection;
    const currentSheet = findSheetById(optimisticWorkbook.current, sheetId);
    if (!currentSheet) return { ok: false, reason: 'unknown-sheet' };
    const cell = cellIdentityAt(currentSheet.content, cellKey);
    if (!cell) return { ok: false, reason: 'invalid-cell' };
    const prepared = prepareCellEdit(raw, optimisticWorkbook.current, sheetId, cellRawContent(currentSheet, cellKey));
    if (!prepared.ok) return { ok: false, reason: 'invalid-temporal-value', message: prepared.message };
    return storedWriteResult(applyAction({ kind: 'write-cells', writes: [{ sheetId, ...cell, raw: prepared.raw }] }, true, true));
  }
  function writeCells(writes: readonly { sheetId: string; rowId: string; columnId: string; raw: string }[]): CellWriteResult {
    const result = applyAction({ kind: 'write-cells', writes: writes as ({ sheetId: string; raw: string } & StableCellIdentity)[] }, true, true);
    return result.ok ? { ok: true, changed: result.value.changed } : { ok: false, reason: result.reason };
  }
  function pasteCells(sheetId: string, destinationKey: CellKey, clipboard: ClipboardParseResult): PasteCellsResult {
    const pendingRejection = rejectPendingModelTransition();
    if (pendingRejection) return pendingRejection;
    const sourceWorkbook = optimisticWorkbook.current;
    const sheet = findSheetById(sourceWorkbook, sheetId);
    const destination = sheet && cellIdentityAt(sheet.content, destinationKey);
    if (!destination) return { ok: false, reason: 'invalid-destination' };
    const prepared = prepareStoredPasteCellWrites(sourceWorkbook, sheetId, destination, clipboard);
    if (!prepared.ok) return prepared;
    const result = applyAction({ kind: 'write-cells', writes: prepared.writes }, true, true);
    return result.ok ? { ok: true, changed: result.value.changed } : { ok: false, reason: result.reason };
  }
  function moveCells(sheetId: string, destinationKey: CellKey, source: import('@application/core/clipboardPayload').ClipboardSourceSnapshot): MoveCellsResult {
    const pendingRejection = rejectPendingModelTransition();
    if (pendingRejection) return pendingRejection;
    const sourceWorkbook = optimisticWorkbook.current;
    const sheet = findSheetById(sourceWorkbook, sheetId);
    const destination = sheet && cellIdentityAt(sheet.content, destinationKey);
    if (!destination) return { ok: false, reason: 'invalid-destination' };
    const prepared = prepareStoredMoveCellWrites(sourceWorkbook, sheetId, destination, source);
    if (!prepared.ok) return prepared;
    const result = applyAction({ kind: 'write-cells', writes: prepared.writes }, true, true);
    return result.ok ? { ok: true, changed: result.value.changed } : { ok: false, reason: result.reason };
  }
  const recordReplay = useRecordReplay({
    history: contentHistory,
    publishHistory: () => setHistoryRevision((revision) => revision + 1),
    submit: (transform, success) => applyModelLifecycleTransition(transform, success, true, undefined, { deferPublication: true }),
  });
  const mixedHistory = useMixedHistory({
    current: optimisticWorkbook, setWorkbook, history: contentHistory,
    enqueue: savedAutosave.enqueue, hasPending: () => lifecycle.hasPending() || replayFenceBlocked() || hasPendingCreations() || axisCreation.hasUnsettled(), hasPendingAxisCreation: axisCreation.hasUnsettledSheet,
    admissionLocks, setMutationFailure, setContentHistoryFeedback,
    setCellFeedback: setContentHistoryFeedback, applyResult, formulaResults,
    submit: (transform, success) => applyModelLifecycleTransition(transform, success, true),
    publishHistory: () => setHistoryRevision((revision) => revision + 1),
    replayFunction: (transaction, direction) => {
      const submission = transaction.functionChange && functions.replay(transaction.functionChange, direction);
      if (!submission?.result.ok) { setMutationFailure('stale-history'); return; }
      void submission.completion.then((result) => {
        if (result.ok) { if (contentHistory.commitGuarded(direction, transaction.identity)) { setMutationFailure(undefined); publishHistory(); } }
        else setMutationFailure('history-save-failed');
      });
    },
    replayRecord: recordReplay.replay, replaySemantic: (transaction, direction) => sortingHistory.replay(transaction, direction),
  });
  const recordDeletion = useRecordDeletion({
    capture: {
      coordinator: persistenceCoordinator, currentWorkbook: () => optimisticWorkbook.current,
      loadWorkbook: resolvedApiClient.loadWorkbook ?? workbookApi.loadWorkbook, calculator: committedCalculation.current!,
      deleteRecord: resolvedApiClient.deleteRecord ?? workbookApi.deleteRecord,
      reconcile: (next) => setWorkbook(next, { kind: 'structure' }),
    },
    run: (execute) => admissionFence.run({
      hasUnsettled: () => lifecycle.hasPending() || hasPendingCreations() || axisCreation.hasUnsettled() || isStartupLoading(),
      hasFailedSaves: savedAutosave.hasFailedSaves, execute,
    }),
    confirmed: (delta) => { contentHistory.recordModelRecord(delta); publishHistory(); },
  });
  const functions = useFunctionCommands({
    capture: { coordinator: persistenceCoordinator, currentWorkbook: () => optimisticWorkbook.current, loadWorkbook: resolvedApiClient.loadWorkbook ?? workbookApi.loadWorkbook,
      setFunction: resolvedApiClient.setFunction ?? workbookApi.setFunction, deleteFunction: resolvedApiClient.deleteFunction ?? workbookApi.deleteFunction,
      reconcile: (next) => setWorkbook(next, { kind: 'structure' }) },
    run: (execute) => admissionFence.run({ hasUnsettled: functionDurableOwnerBlocked, hasFailedSaves: savedAutosave.hasFailedSaves, execute }),
    confirmed: (change) => { if (contentHistory.recordFunction(change)) publishHistory(); },
    blockedByOther: () => admissionFence.held || functionDurableOwnerBlocked() || Object.keys(optimisticWorkbook.current.documents).some((id) => entrySessions.hasUnfinished(id)),
  });
  function functionDurableOwnerBlocked() { return lifecycle.hasPending() || hasPendingCreations() || axisCreation.hasUnsettled() || isStartupLoading() || recordReplay.blocked() || recordDeletion.blocked() || admissionLocks.current.size > 0; }
  const deleteRowCommand: WorkbookController['commands']['deleteRow'] = (sheetId, rowId, publication) => submitRecordDeletion({
    sheetId, rowId, publication, before: optimisticWorkbook.current, capture: recordDeletion,
    local: (id, row, publish) => applyOriginatingLifecycle((source) => deleteRow(source, id, row), publish, undefined, undefined, false),
    blocked: () => replayFenceBlocked() || lifecycle.hasPending() || isStartupLoading(), calculator: committedCalculation.current!,
    hasUnfinishedEntries: () => Object.keys(optimisticWorkbook.current.documents).some((id) => entrySessions.hasUnfinished(id)), validate: transitionRejection,
  });
  const sortingHistory = createSortingHistory({ submit: (transform, success) => applyModelLifecycleTransition(transform, success, true), history: contentHistory, calculation: committedCalculation.current!, publish: publishHistory, publishReplay: (before, after) => {
    for (const id of Object.keys(after.documents)) if (!before.documents[id]) axisCreation.confirmSheetRestored(id);
    publishHistory(); setContentHistoryFeedback(snapshotCellHistoryFeedback(before, after, formulaResults));
  }, reportReplayFailure: setMutationFailure });
  const creationFailed = creationSaveStatus === 'failed' || axisCreation.saveStatus === 'failed'; const creationSaving = creationSaveStatus === 'saving' || axisCreation.saveStatus === 'saving';
  return {
    entrySessions: Object.fromEntries(Object.values(workbook.documents).flatMap((sheet) => {
      const model = sheet.modelId && workbook.dataModels?.[sheet.modelId];
      return model ? [[sheet.id, entrySessions.get(sheet.id, model)]] : [];
    })),
    commands: {
      currentWorkbook: () => optimisticWorkbook.current,
      loadDemoWorkbook: (kind, onLoaded) => loadDemoWorkbook({ kind, source: optimisticWorkbook.current, history: contentHistory, onLoaded, publishHistory,
        submit: (candidate, success) => applyModelLifecycleTransition(() => ({ ok: true as const, value: candidate }), success, true, undefined, { deferPublication: true }) }),
      setFunction: functions.set, deleteFunction: functions.delete,
      configureSorting: sortingHistory.configure,
      gatherAxis: (sheetId, axis, ids, gap) => reorderOrigin({ before: optimisticWorkbook.current, sheetId, axis, transform: (source) => gatherAxis(source, sheetId, axis, ids, gap), reorder: mixedHistory.reorder, submit: (candidate, isNoop) => applyOriginatingLifecycle(() => ({ ok: true as const, value: candidate }), undefined, undefined, isNoop).result }),
      shiftAxis: (sheetId, axis, ids, direction) => reorderOrigin({ before: optimisticWorkbook.current, sheetId, axis, transform: (source) => shiftAxis(source, sheetId, axis, ids, direction), reorder: mixedHistory.reorder, submit: (candidate, isNoop) => applyOriginatingLifecycle(() => ({ ok: true as const, value: candidate }), undefined, undefined, isNoop).result }),
      extractSelection: (request, publication) => extractionCommand(request, {
        history: contentHistory,
        current: () => optimisticWorkbook.current,
        submit: (transform, success) => applyModelLifecycleTransition(transform, success, true, publication),
        settleSorted: (before, candidate) => {
          const baseline = committedCalculation.current!.fork();
          baseline.updateStored(calculationProjection(before), before, { kind: 'structure' });
          return settleSorting(candidate, baseline, { kind: 'structure' }).workbook;
        },
        publish: publishHistory,
      }),
      submitEntryDraft: async (sheetId) => {
        if (rejectPendingModelTransition()) return {};
        const model = entryModel(optimisticWorkbook.current, sheetId);
        if (!model || entrySessions.get(sheetId, model).pending) return {};
        const result = entrySessions.submit(sheetId, model, optimisticWorkbook.current, () => crypto.randomUUID(), async (submission) => {
          admissionLocks.current.add(sheetId);
          return await admissionFence.run({
              hasUnsettled: () => lifecycle.hasPending() || hasPendingCreations() || axisCreation.hasUnsettled() || isStartupLoading(),
              hasFailedSaves: savedAutosave.hasFailedSaves,
              execute: () => admitEntryRecord({
              sheetId, submission, coordinator: persistenceCoordinator,
              currentWorkbook: () => optimisticWorkbook.current,
              loadWorkbook: resolvedApiClient.loadWorkbook ?? workbookApi.loadWorkbook,
              prepare: (before) => appendAndSortModelEntry(before, sheetId, model.id, submission.rowId, submission.values,
                committedCalculation.current!,
              ).orders.map(({ sheetId: id, after }) => ({ sheetId: id, order: after })),
              admit: async (id, request) => {
                try { return await (resolvedApiClient.admitRecord ?? workbookApi.admitRecord)(id, request); }
                catch (error) {
                  if (error instanceof WorkbookApiError && error.status === 400 && error.code === 'invalid-model-record') {
                    error.message = 'The record was rejected by validation. Correct the draft and submit again.';
                  }
                  throw error;
                }
              },
              reconcile: (next) => setWorkbook(next, { kind: 'structure' }),
              }),
            });
        });
        publishEntries();
        try {
          const settled = await result;
          if (settled.result?.delta) { contentHistory.recordModelRecord(settled.result.delta);
            setHistoryRevision((revision) => revision + 1);
          }
          admissionLocks.current.delete(sheetId);
          if (!optimisticWorkbook.current.documents[sheetId]) entrySessions.remove(sheetId);
          return settled;
        } finally { publishEntries(); }
      },
      changeEntryField: (sheetId, propertyId, raw) => {
        const model = entryModel(optimisticWorkbook.current, sheetId);
        if (model) { entrySessions.change(sheetId, model, propertyId, raw, optimisticWorkbook.current); publishEntries(); }
      },
      leaveEntryField: (sheetId, propertyId) => {
        const model = entryModel(optimisticWorkbook.current, sheetId);
        if (model) { entrySessions.leave(sheetId, model, propertyId, optimisticWorkbook.current); publishEntries(); }
      },
      dismissEntryFeedback: (sheetId, propertyId) => {
        const model = entryModel(optimisticWorkbook.current, sheetId);
        if (model) { entrySessions.dismiss(sheetId, model, propertyId); publishEntries(); }
      },
      bindSheetToModel: (sheetId, modelId, publication) => applyOriginatingLifecycle((source) => bindSheetToModel(source, sheetId, modelId, () => crypto.randomUUID()), publication),
      unbindSheetFromModel: (sheetId, publication) => applyOriginatingLifecycle((source) => unbindSheetFromModel(source, sheetId), publication),
      addDataModel: (model) => applyOriginatingLifecycle((source) => addDataModel(source, model)),
      replaceModelDeclaration: (model, publication) => applyOriginatingLifecycle((source) => replaceModelDeclaration(source, model, () => crypto.randomUUID()), publication),
      renameColumn: (sheetId, columnId, name) => applyOriginatingLifecycle((source) => renameColumn(source, sheetId, columnId, name)),
      writeNumberFormats: (sheetId, writes) => applyAction({ kind: 'write-number-formats', sheetId, writes }),
      writeAxisSizes: (sheetId, writes) => applyAction({ kind: 'write-axis-sizes', sheetId, writes }),
      appendColumn: (sheetId) => { if (!replayFenceBlocked() && !admissionLocks.current.has(sheetId)) axisCreation.appendColumn(sheetId); else setMutationFailure('pending-model-transition'); },
      appendRow: (sheetId) => { if (!replayFenceBlocked() && !admissionLocks.current.has(sheetId)) axisCreation.appendRow(sheetId); else setMutationFailure('pending-model-transition'); },
      deleteRow: deleteRowCommand,
      deleteColumn: (sheetId, columnId, publication) => applyOriginatingLifecycle((source) => deleteColumn(source, sheetId, columnId), publication),
      deleteAxes: (sheetId, axis, ids, publication) => applyOriginatingLifecycle((source) => (axis === 'row' ? deleteRows : deleteColumns)(source, sheetId, ids), publication, undefined, undefined, true),
      changeSheetZOrder: (sheetId, direction) => applyAction({ kind: 'change-sheet-z-order', sheetId, direction }),
      createSheet: (...args) => replayFenceBlocked() ? { ok: false, reason: 'pending-model-transition' } : createSheet(...args),
      deleteSheet: deleteSheetCommand,
      moveSheetFrame: (sheetId, position) => applyAction({ kind: 'move-sheet-frame', sheetId, position }),
      moveCells,
      pasteCells,
      pasteStoredCells: pasteCells,
      moveStoredCells: moveCells,
      renameSheet: renameSheetCommand,
      retryFailedSaves: () => { if (replayFenceBlocked() || hasPendingCreations() || axisCreation.hasRunning()) setMutationFailure('pending-model-transition'); else { void savedAutosave.retryFailedSaves().then((reloaded) => { if (reloaded) { functions.dismissError(); clearCreationFailures(); axisCreation.discardUnsettled(); resetHistory(); } }); } },
      resizeSheetFrame: (sheetId, position, size) => applyAction({ kind: 'resize-sheet-frame', sheetId, position, size }),
      setSheetVisualScale: (sheetId, visualScale, position) => applyAction({ kind: 'set-sheet-visual-scale', sheetId, visualScale, ...(position && { position }) }),
      undo: () => { if (!recordDeletion.blocked() && !functions.blocked()) { mixedHistory.replay('undo'); } },
      redo: () => { if (!recordDeletion.blocked() && !functions.blocked()) { mixedHistory.replay('redo'); } },
      updateCellContent,
      writeCells,
      writeStoredCells: (writes) => storedWriteResult(applyAction({ kind: 'write-cells', writes }, true, true)),
    },
    canRetryFailedSaves: savedAutosave.hasRetryableFailures || creationFailed || Boolean(functions.state.error),
    canUndo: !functions.blocked() && !recordDeletion.blocked() && !recordReplay.blocked() && !lifecycle.hasPending() && !hasPendingCreations() && !axisCreation.hasUnsettled() && contentHistory.canUndo,
    canRedo: !functions.blocked() && !recordDeletion.blocked() && !recordReplay.blocked() && !lifecycle.hasPending() && !hasPendingCreations() && !axisCreation.hasUnsettled() && contentHistory.canRedo,
    contentHistoryFeedback: lifecycle.hasPending() ? undefined : contentHistoryFeedback,
    orderReplayFailure: mixedHistory.orderFailure,
    recordReplay: recordReplay.state,
    recordDeletion: recordDeletion.state,
    extractionReplayFailure: mixedHistory.extractionFailure,
    mutationFailure,
    formulaResults,
    retryStartupLoad: () => { if (replayFenceBlocked()) setMutationFailure('pending-model-transition'); else retryStartupLoad(); },
    creatingFrames,
    creatingAxes: axisCreation.creatingAxes, hasPendingSaves: functions.state.pending || creationSaving || savedAutosave.hasPendingSaves,
    saveStatus: Boolean(functions.state.error) && !functions.state.pending || creationFailed || savedAutosave.saveStatus === 'failed'
      ? 'failed'
      : functions.state.pending || creationSaving || savedAutosave.saveStatus === 'saving' ? 'saving' : 'saved',
    startupLoad,
    workbook,
  };
}
function storedWriteResult(result: WorkbookOperationResult): CellWriteResult { return result.ok ? { ok: true, changed: result.value.changed } : { ok: false, reason: result.reason }; }
