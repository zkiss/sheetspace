import type { CellWriteResult, MovePreparationFailureReason, PastePreparationFailureReason } from '@application/core/userActions';
import type { WorkbookController } from '@application/react/workbookControllerTypes';

type CellFailureReason = Extract<CellWriteResult, { ok: false }>['reason'] | MovePreparationFailureReason | PastePreparationFailureReason;

type MutationFailure = NonNullable<WorkbookController['mutationFailure']>;
const workbookFailureMessages: Record<MutationFailure, string> = {
  'save-failed': 'The save could not be confirmed. The workbook was reloaded.',
  'pending-model-transition': 'Wait for the pending workbook change to finish, then try again.',
  'pending-axis-creation': 'Wait for row or column creation to finish saving, then try again.',
  'pending-sheet-creation': 'Wait for sheet creation to finish saving, then try again.',
  'blocked-persistence-prerequisite': 'Reload the workbook, then try again.',
  'sorting-history-too-large': 'This change is too large to undo while sorting is active. Reduce the change or clear sorting and try again.',
  'stale-history': 'The workbook has changed since this step. Undo or redo would overwrite those changes.',
  'history-save-failed': 'Could not confirm the undo or redo. Reload workbook if available.',
};

export function workbookMutationFailureMessage(reason: MutationFailure) {
  return reason === 'save-failed' ? workbookFailureMessages[reason] : `${workbookFailureMessages[reason]} Your change was not applied.`;
}

const cellFailureMessages: Partial<Record<CellFailureReason, string>> = {
  'persistence-failed': 'The workbook could not be saved. Resolve the save failure, then try again. No cells were changed.',
  'calculated-cell-write': 'This cell is calculated in the data model. Edit the calculation in Data models.',
  'invalid-cell-type': 'The value does not match the data model column type. No cells were changed.',
  'invalid-temporal-value': 'The clipboard contains an invalid date or time. Use a valid year-first local date and time. No cells were changed.',
  'malformed-tsv': 'The clipboard contains malformed tabular text. Check quoted fields and try again. No cells were changed.',
  'invalid-destination': 'Select a destination cell before pasting. No cells were changed.',
  'invalid-paste-footprint': 'The copied range does not fit in the destination sheet. Choose another destination or add rows or columns.',
  'invalid-internal-source': 'The source cells are no longer available. Copy the range again. No cells were changed.',
  'formula-transform-failed': 'The copied formula has a relative reference that cannot be placed at this destination. Choose another destination or adjust the formula references. No cells were changed.',
  'unrepresentable-range': 'The move did not happen because it would split a referenced range. Move the entire referenced range or choose another destination.',
};

export function cellWriteFailureMessage(reason: CellFailureReason) {
  return Object.prototype.hasOwnProperty.call(workbookFailureMessages, reason) ? `${workbookFailureMessages[reason as MutationFailure]} No cells were changed.` : cellFailureMessages[reason];
}

/** Reports the same rejection regardless of which control dispatched the command. */
export function commandFailureMessage(result: unknown): string | undefined {
  if (!result || typeof result !== 'object' || !('ok' in result) || result.ok) return undefined;
  const reason = 'reason' in result ? String(result.reason) : undefined;
  if (reason && Object.prototype.hasOwnProperty.call(workbookFailureMessages, reason)) return workbookMutationFailureMessage(reason as MutationFailure);
  return `The command was not applied${reason ? `: ${reason}` : ''}.`;
}
