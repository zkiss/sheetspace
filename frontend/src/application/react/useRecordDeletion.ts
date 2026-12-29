import { useRef, useState } from 'react';
import { deleteEntryRecord, type RecordDeletionOptions } from '@application/core/recordDeletionOwner';
import type { LocalRecordDelta } from '@application/core/localRecordReplay';
import type { Workbook } from '@workbook/core/model';
import type { LifecyclePublication, WorkbookCommands } from './workbookControllerTypes';

type Result = Awaited<ReturnType<typeof deleteEntryRecord>>;

export function useRecordDeletion(options: {
  capture: Omit<RecordDeletionOptions, 'waitForPredecessors'>;
  run: (execute: () => Promise<Result>) => Promise<Result>;
  confirmed: (delta: LocalRecordDelta) => void;
}) {
  const pending = useRef(false);
  const [state, setState] = useState<Readonly<{ pending: boolean; error?: string }>>({ pending: false });
  function start(sheetId: string, rowId: string, before: Workbook, publication?: LifecyclePublication): ReturnType<WorkbookCommands['deleteRow']>['completion'] {
    pending.current = true;
    setState({ pending: true });
    return options.run(() => deleteEntryRecord(sheetId, rowId, { ...options.capture, waitForPredecessors: async () => {} })).then((result) => {
      options.confirmed(result.delta);
      publication?.(before, result.workbook, 'optimistic');
      return { ok: true as const, value: result.workbook };
    }, (error: unknown) => {
      setState({ pending: false, error: error instanceof Error ? error.message : 'Could not delete the record.' });
      return { ok: false as const, reason: 'persistence-failed' as const };
    }).finally(() => {
      pending.current = false;
      setState((current) => ({ ...current, pending: false }));
    });
  }
  return { state, blocked: () => pending.current, start };
}
