import type { WorkbookTransactionContext, WorkbookTransactionCoordinator } from './workbookTransaction';
import type { RecordDeletionResult, RecordReplayRequest, RecordReplayResult } from './recordReplay';

export type ReplayOperation = {
  sheetId: string;
  rowId: string;
  operationId: string;
  direction: 'undo' | 'redo';
  deletionId?: string;
};

type ReplayState = {
  identity: ReplayOperation;
  request?: RecordReplayRequest;
  pending: boolean;
  retired: boolean;
  dispatched: boolean;
  outcome?: 'reconciled-rejection' | 'success';
};
const states = new WeakMap<ReplayOperation, ReplayState>();

export function recordReplayDisposition(operation: ReplayOperation): 'not-dispatched' | 'unresolved' | 'reconciled-rejection' | 'success' {
  const state = states.get(operation);
  return state?.outcome ?? (state?.dispatched ? 'unresolved' : 'not-dispatched');
}

type ReplayCoordinator = WorkbookTransactionCoordinator & {
  beginRecordReplay(): () => void;
};

/** The caller must fence local workbook mutations until this operation settles. */
export async function replayEntryRecord(options: WorkbookTransactionContext & {
  operation: ReplayOperation;
  coordinator: ReplayCoordinator;
  waitForPredecessors: () => Promise<void>;
  replay: (sheetId: string, rowId: string, request: RecordReplayRequest) => Promise<RecordReplayResult>;
  replayDeletion?: (sheetId: string, rowId: string, deletionId: string, request: RecordReplayRequest) => Promise<RecordDeletionResult>;
}) {
  const { operation, coordinator } = options;
  let state = states.get(operation);
  if (!state) {
    state = { identity: structuredClone(operation), pending: false, retired: false, dispatched: false };
    states.set(operation, state);
  }
  if (state.pending) throw new Error('Record replay is already pending.');
  if (state.retired) throw new Error('Record replay operation has already settled.');
  const release = coordinator.beginRecordReplay();
  state.pending = true;
  try {
    return await coordinator.transactWorkbook(options, async ({ capture, adopt, dispatch }) => {
      if (!state.request) {
        const before = await capture();
        state.request = structuredClone({ operationId: state.identity.operationId, direction: state.identity.direction, before });
      }
      const request = state.request;
      const path = state.identity;
      if (path.deletionId && !options.replayDeletion) throw new Error('Deletion replay is unavailable.');
      state.dispatched = true;
      const result = await dispatch(
        () => path.deletionId
          ? options.replayDeletion!(path.sheetId, path.rowId, path.deletionId, structuredClone(request))
          : options.replay(path.sheetId, path.rowId, structuredClone(request)),
        () => {
          state.retired = true;
          state.outcome = 'reconciled-rejection';
        },
      );
      if (result.operationId.toLowerCase() !== request.operationId.toLowerCase() || result.rowId.toLowerCase() !== path.rowId.toLowerCase() || typeof result.alreadyCommitted !== 'boolean' || (path.deletionId && (!('deletionId' in result) || typeof result.deletionId !== 'string' || result.deletionId.toLowerCase() !== path.deletionId.toLowerCase()))) {
        throw new Error('The replay response did not match the operation. Retry to confirm it.');
      }
      adopt(result.workbook);
      state.retired = true;
      state.outcome = 'success';
      return result;
    });
  } finally {
    state.pending = false;
    release();
  }
}
