import { useRef } from 'react';
import type { Workbook } from '@workbook/core/model';
import type { SetWorkbook } from '@calculation/workbookCalculation';
import type { useSavedSheetAutosave } from './useSavedSheetAutosave';
import type { LifecyclePublication, TransitionFailure } from './workbookControllerTypes';

export function useLifecycleSettlement(options: {
  autosaveEnabled: boolean;
  current: React.RefObject<Workbook>;
  setWorkbook: SetWorkbook;
  autosave: ReturnType<typeof useSavedSheetAutosave>;
  resetHistory: () => void;
  reload: () => Promise<unknown>;
}) {
  const pending = useRef<Promise<void> | undefined>(undefined);
  const hasPending = () => Boolean(pending.current) || options.autosave.hasModelTransition();
  const wait = () => {
    const local = pending.current;
    const transport = options.autosave.waitForModelTransitions();
    if (!local) return transport;
    return transport ? Promise.all([local, transport]).then(() => undefined) : local;
  };
  function submit<T extends { ok: true; value: Workbook }>(before: Workbook, result: T, onSuccess: (after: Workbook) => void = options.resetHistory, publication?: LifecyclePublication, deferPublication = false): Promise<T | TransitionFailure> {
    let release!: () => void;
    pending.current = new Promise<void>((resolve) => { release = resolve; });
    const optimistic = !deferPublication || !options.autosaveEnabled;
    if (optimistic) {
      options.setWorkbook(result.value, { kind: 'structure' });
      publication?.(before, result.value, 'optimistic');
    }
    if (!options.autosaveEnabled) {
      onSuccess(result.value);
      pending.current = undefined;
      release();
      return Promise.resolve(result);
    }
    const operationId = crypto.randomUUID();
    options.autosave.enqueue(operationId, { kind: 'model-lifecycle', before, after: result.value });
    return options.autosave.waitFor(operationId).then(async (entry) => {
      if (entry.status === 'succeeded' && entry.receipt) {
        options.setWorkbook(entry.receipt.workbook, { kind: 'structure' });
        onSuccess(entry.receipt.workbook);
        options.autosave.discard(operationId);
        return { ...result, value: entry.receipt.workbook };
      }
      const blocked = options.autosave.modelTransitionIsBlockedByFailedPrerequisite(operationId);
      if (optimistic) {
        const beforeRollback = options.current.current;
        const documents = Object.fromEntries(Object.entries(before.documents).map(([id, sheet]) =>
          [id, { ...sheet, revision: beforeRollback.documents[id]?.revision ?? sheet.revision }]));
        const restored = { ...before, documents };
        options.setWorkbook(restored, { kind: 'structure' });
        publication?.(beforeRollback, restored, 'rollback');
      }
      options.autosave.discard(operationId);
      if (entry.status === 'failed') {
        try { await options.reload(); }
        catch { /* The failed save remains reported; do not retry an uncertain mutation. */ }
      }
      return { ok: false, reason: blocked ? 'blocked-persistence-prerequisite' : 'persistence-failed' } as TransitionFailure;
    }).finally(() => {
      pending.current = undefined;
      release();
    });
  }
  return { hasPending, wait, submit };
}
