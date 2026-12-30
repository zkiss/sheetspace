import { settleScopedLifecycle } from '@application/core/settleScopedLifecycle';
import { useRef } from 'react';
import type { Workbook } from '@workbook/core/model';
import type { SetWorkbook } from '@calculation/workbookCalculation';
import type { useSavedSheetAutosave } from './useSavedSheetAutosave';
import type { LifecyclePublication, TransitionFailure } from './workbookControllerTypes';

export function useLifecycleSettlement(options: {
  current: React.RefObject<Workbook>;
  setWorkbook: SetWorkbook;
  autosave: ReturnType<typeof useSavedSheetAutosave>;
  resetHistory: () => void;
  reportReloadedFailure: () => void;
}) {
  const pending = useRef<Promise<void> | undefined>(undefined);
  const hasPending = () => Boolean(pending.current) || options.autosave.hasModelTransition();
  function submit<T extends { ok: true; value: Workbook }>(before: Workbook, result: T, onSuccess: (after: Workbook) => void = options.resetHistory, publication?: LifecyclePublication, deferPublication = false, reportFailure = false): Promise<T | TransitionFailure> {
    let release!: () => void;
    pending.current = new Promise<void>((resolve) => { release = resolve; });
    const optimistic = !deferPublication;
    if (optimistic) {
      options.setWorkbook(result.value, { kind: 'structure' });
      publication?.(before, result.value, 'optimistic');
    }
    const operationId = crypto.randomUUID();
    options.autosave.enqueue(operationId, { kind: 'model-lifecycle', before, after: result.value });
    return options.autosave.waitFor(operationId).then(async (entry) => {
      if (entry.status === 'succeeded' && entry.receipt) {
        const settled = settleScopedLifecycle(options.current.current, before, entry.receipt);
        options.setWorkbook(settled, { kind: 'structure' });
        onSuccess(settled);
        options.autosave.discard(operationId);
        return { ...result, value: settled };
      }
      const blocked = options.autosave.modelTransitionIsBlockedByFailedPrerequisite(operationId);
      if (optimistic) {
        const beforeRollback = options.autosave.beforeRecovery() ?? result.value;
        if (options.autosave.recoveryFailed()) {
          options.setWorkbook(before, { kind: 'structure' });
        }
        publication?.(beforeRollback, options.current.current, 'rollback');
      }
      if (!options.autosave.recoveryFailed()) {
        options.autosave.discard(operationId);
        if (reportFailure) options.reportReloadedFailure();
      }
      return { ok: false, reason: blocked ? 'blocked-persistence-prerequisite' : 'persistence-failed' } as TransitionFailure;
    }).finally(() => {
      pending.current = undefined;
      release();
    });
  }
  return { hasPending, submit };
}
