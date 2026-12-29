import type { FormulaCalculation } from '@calculation/formulaCalculation';
import { deleteRow } from './deleteRow';
import type { RecordDeletionRequest, RecordDeletionResult } from './recordReplay';
import { settleSortingIfNeeded } from './settleSorting';
import type { WorkbookTransactionContext, WorkbookTransactionCoordinator } from './workbookTransaction';

type Identity = { sheetId: string; rowId: string; operationId: string };
type Options = WorkbookTransactionContext & {
  coordinator: WorkbookTransactionCoordinator;
  waitForPredecessors: () => Promise<void>;
  calculator: FormulaCalculation;
  deleteRecord: (sheetId: string, rowId: string, request: RecordDeletionRequest) => Promise<RecordDeletionResult>;
};
type Retained = { identity: Identity; request?: RecordDeletionRequest; dispatched: boolean };

/** The caller holds the checked workbook mutation barrier through drain, dispatch and adoption. */
export class RecordDeletionOwner {
  private active?: Retained;
  private running = false;

  get pending() { return this.running; }
  get unresolved() { return this.active?.dispatched === true; }
  get identity(): Identity | undefined { return this.active && { ...this.active.identity }; }

  async start(sheetId: string, rowId: string, options: Options) {
    if (this.running || this.active) throw new Error('Resolve the pending record deletion before continuing.');
    this.active = { identity: { sheetId, rowId, operationId: crypto.randomUUID() }, dispatched: false };
    return this.execute(this.active, options);
  }

  async confirmRetained(options: Options) {
    if (this.running || !this.active?.dispatched) throw new Error('There is no unresolved record deletion to confirm.');
    return this.execute(this.active, options);
  }

  private async execute(state: Retained, options: Options) {
    this.running = true;
    try {
      return await options.coordinator.transactWorkbook(options, async ({ capture, adopt, dispatch }) => {
        if (!state.request) {
          const before = await capture();
          const sheet = before.documents[state.identity.sheetId];
          if (!sheet?.modelId || !before.dataModels?.[sheet.modelId] || !sheet.content.rows.includes(state.identity.rowId)) {
            throw new Error('The record is no longer available.');
          }
          const candidate = deleteRow(before, state.identity.sheetId, state.identity.rowId);
          if (!candidate.ok) throw new Error('The record is no longer available.');
          const orders = settleSortingIfNeeded(candidate.value, options.calculator, { kind: 'structure' }).orders;
          state.request = structuredClone({ operationId: state.identity.operationId, before, rowOrders: orders.map(({ sheetId, after }) => ({ sheetId, order: after })) });
        }
        state.dispatched = true;
        const result = await dispatch(
          () => options.deleteRecord(state.identity.sheetId, state.identity.rowId, structuredClone(state.request!)),
          () => { this.active = undefined; },
        );
        if (typeof result?.operationId !== 'string' || result.operationId.toLowerCase() !== state.identity.operationId.toLowerCase() ||
          typeof result.rowId !== 'string' || result.rowId.toLowerCase() !== state.identity.rowId.toLowerCase() ||
          typeof result.deletionId !== 'string' || result.deletionId.toLowerCase() !== state.identity.operationId.toLowerCase() ||
          typeof result.alreadyCommitted !== 'boolean' ||
          (!result.alreadyCommitted && (!result.workbook?.documents?.[state.identity.sheetId] ||
            result.workbook.documents[state.identity.sheetId].content.rows.includes(state.identity.rowId)))) {
          throw new Error('The deletion response did not match the operation. Retry to confirm it.');
        }
        adopt(result.workbook);
        this.active = undefined;
        return result;
      });
    } catch (error) {
      if (!state.dispatched) this.active = undefined;
      throw error;
    } finally {
      this.running = false;
    }
  }
}
