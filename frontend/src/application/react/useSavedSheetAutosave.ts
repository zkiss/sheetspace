import { settleScopedLifecycle } from '@application/core/settleScopedLifecycle';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SaveStatus } from '@application/core/state';
import { findSheetById } from '@workbook/read/queries';
import { type SheetId, type Workbook } from '@workbook/core/model';
import type { SetWorkbook } from '@calculation/workbookCalculation';
import { workbookApi, type WorkbookApi } from '@infrastructure/persistence/workbookApi';
import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import type { WorkbookOperationId, WorkbookPersistenceIntent } from '@application/core/userActions';
import {
  WorkbookOutbox,
  type OutboxSnapshot,
  type PersistenceTransport,
  type TransportResult,
} from '@infrastructure/persistence/workbookOutbox';
import { WorkbookPersistenceTransport } from '@infrastructure/persistence/workbookPersistenceTransport';

function removeSheets(workbook: Workbook, sheetIds: readonly SheetId[]): Workbook {
  const removed = new Set(sheetIds);
  if (!workbook.manifest.sheetIds.some((sheetId) => removed.has(sheetId))) return workbook;
  const documents = { ...workbook.documents };
  for (const sheetId of removed) delete documents[sheetId];
  return {
    ...workbook,
    manifest: {
      ...workbook.manifest,
      sheetIds: workbook.manifest.sheetIds.filter((sheetId) => !removed.has(sheetId)),
    },
    documents,
  };
}

/** React integration for the framework-independent, data-only saved-sheet outbox. */
export function useSavedSheetAutosave({
  resolvedApiClient,
  persistenceCoordinator,
  setWorkbook,
  workbook,
}: {
  resolvedApiClient: Partial<WorkbookApi>;
  persistenceCoordinator?: WorkbookPersistenceCoordinator;
  setWorkbook: SetWorkbook;
  workbook: Workbook;
}) {
  const workbookRef = useRef(workbook);
  workbookRef.current = workbook;
  const outboxRef = useRef<WorkbookOutbox | undefined>(undefined);
  outboxRef.current ??= new WorkbookOutbox();
  const outbox = outboxRef.current;
  const coordinatorRef = useRef<WorkbookPersistenceCoordinator | undefined>(undefined);
  coordinatorRef.current ??= persistenceCoordinator ?? new WorkbookPersistenceCoordinator();
  const coordinator = coordinatorRef.current;
  const reloading = useRef(false);
  const [reloadPending, setReloadPending] = useState(false);
  const [snapshot, setSnapshot] = useState<OutboxSnapshot>(() => outbox.snapshot());
  const transport = useMemo(() => new WorkbookPersistenceTransport(
    resolvedApiClient,
    coordinator,
  ), [coordinator, resolvedApiClient]);

  coordinator.seedMembershipRevision(workbook.manifest.revision);
  for (const sheet of Object.values(workbook.documents)) {
    coordinator.seedRevision(sheet.id, sheet.revision);
  }

  useEffect(() => outbox.subscribe(setSnapshot), [outbox]);
  useEffect(() => coordinator.subscribeToMissingSheets((sheetId, source) => {
    outbox.supersedeMissingSheetOperations(sheetId, source.savedOperationId);
    setWorkbook((current) => removeSheets(current, [sheetId]), { kind: 'structure' });
  }), [coordinator, outbox, setWorkbook]);

  const reconcileResult = useCallback((
    result: TransportResult,
    intent: WorkbookPersistenceIntent,
    operationId: WorkbookOperationId,
  ) => {
    if (result.kind === 'saved') {
      if (intent.kind !== 'model-lifecycle' && result.revisions.length > 0) {
        setWorkbook((current) => {
          let next = current;
          for (const { sheetId, revision } of result.revisions) {
            const sheet = findSheetById(next, sheetId);
            if (!sheet || sheet.revision >= revision) continue;
            next = {
              ...next,
              documents: { ...next.documents, [sheetId]: { ...sheet, revision } },
            };
          }
          return next;
        }, { kind: 'none' });
      }
      for (const sheetId of result.missingSheetIds ?? []) {
        coordinator.confirmSheetMissing(sheetId, { savedOperationId: operationId });
      }
      if (intent.kind === 'delete-sheet') {
        if (result.receipt) setWorkbook((current) => settleScopedLifecycle(current, intent.before, result.receipt!), { kind: 'structure' });
        outbox.supersedeMissingSheetOperations(intent.sheetId, operationId);
      }
      return;
    }
    if (result.kind === 'missing-sheet') {
      for (const sheetId of result.sheetIds) {
        coordinator.confirmSheetMissing(sheetId, { savedOperationId: operationId });
      }
    }
  }, [coordinator, outbox, setWorkbook]);

  const persistenceTransport = useMemo<PersistenceTransport>(() => ({
    execute: async (entry) => {
      return transport.execute(entry, (result) => reconcileResult(result, entry.intent, entry.operationId),
        () => outbox.inspect(entry.operationId)?.status === 'superseded');
    },
  }), [outbox, reconcileResult, transport]);

  const pump = useCallback(function pumpAvailable() {
    if (reloading.current) return;
    for (const execution of outbox.executeAvailable(persistenceTransport)) {
      void execution.finally(pumpAvailable);
    }
  }, [outbox, persistenceTransport]);

  const enqueue = useCallback((operationId: WorkbookOperationId, intent: WorkbookPersistenceIntent | undefined) => {
    if (!intent) return;
    outbox.enqueue(operationId, intent);
    pump();
  }, [outbox, pump]);

  const retryFailedSaves = useCallback(async () => {
    if (reloading.current) return false;
    reloading.current = true;
    setReloadPending(true);
    try {
      const running = outbox.snapshot().filter((entry) => entry.status === 'running');
      await Promise.all(running.map((entry) => outbox.waitFor(entry.operationId)));
      await coordinator.transactWorkbook({
        currentWorkbook: () => workbookRef.current,
        loadWorkbook: resolvedApiClient.loadWorkbook ?? workbookApi.loadWorkbook,
        reconcile: (next) => setWorkbook(next, { kind: 'structure' }),
      }, ({ capture }) => capture());
      outbox.discardUnsettled();
      return true;
    } catch { return false; }
    finally { reloading.current = false; setReloadPending(false); }
  }, [coordinator, outbox, resolvedApiClient, setWorkbook]);

  const supersedeSheetOperations = useCallback((sheetId: SheetId) => {
    outbox.supersedeSheetOperations(sheetId);
  }, [outbox]);

  const revision = useCallback((sheetId: SheetId) => coordinator.revision(sheetId), [coordinator]);
  const discard = useCallback((operationId: string) => { outbox.remove(operationId); pump(); }, [outbox, pump]);

  const hasRetryableFailures = snapshot.some((entry) => entry.status === 'failed' || entry.status === 'blocked');
  const hasPendingSaves = reloadPending || snapshot.some((entry) => entry.status === 'queued' || entry.status === 'running');
  const saveStatus: SaveStatus = hasRetryableFailures ? 'failed' : hasPendingSaves ? 'saving' : 'saved';

  return {
    enqueue,
    reloading: () => reloading.current,
    recoveryFailed: () => coordinator.recoveryFailed(),
    beforeRecovery: () => coordinator.beforeRecovery(),
    hasPendingSaves,
    hasRetryableFailures,
    hasFailedSaves: () => outbox.snapshot().some((entry) => entry.status === 'failed' || entry.status === 'blocked'),
    markSaved: useCallback(() => undefined, []),
    outboxSnapshot: snapshot,
    hasModelTransition: () => outbox.hasModelTransition(),
    hasPendingRecreation: (sheetId: SheetId) => outbox.hasPendingRecreation(sheetId),
    hasFailedPrerequisiteForModelTransition: () => outbox.hasFailedPrerequisiteForModelTransition(),
    modelTransitionIsBlockedByFailedPrerequisite: (operationId: string) => outbox.modelTransitionIsBlockedByFailedPrerequisite(operationId),
    discard,
    waitFor: (operationId: string) => outbox.waitFor(operationId),
    retryFailedSaves,
    saveStatus,
    supersedeSheetOperations,
    revision,
  };
}
