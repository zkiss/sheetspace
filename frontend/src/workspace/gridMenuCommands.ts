import type { SheetDocument } from '@workbook/core/model';
import { projectSelection, type Selection } from '@workbook/read/selection';
import type { GridAxisMenuTarget, GridMenuTarget } from './workspaceContracts';

const actions = {
  cell: ['edit-cell', 'copy', 'cut', 'paste', 'clear-cells', 'format-selection', 'extract-selection'],
  row: ['copy', 'cut', 'clear-cells', 'size-row', 'reset-size-row', 'move-row-up', 'move-row-down', 'extract-selection', 'delete-row'],
  column: ['rename-column', 'size-column', 'reset-size-column', 'copy', 'cut', 'clear-cells', 'move-column-left', 'move-column-right', 'extract-selection', 'delete-column'],
} satisfies Record<GridMenuTarget['kind'], readonly string[]>;

export function gridMenuCommandIds(target: GridMenuTarget) {
  return actions[target.kind];
}

export function selectedHeaderIds(sheet: SheetDocument, selection: Selection | null, target: GridAxisMenuTarget) {
  const mode = target.kind === 'row' ? 'rows' : 'columns';
  const selected = selection?.mode === mode ? projectSelection(sheet, selection)?.[mode] : undefined;
  return selected?.includes(target.axisId) ? selected : undefined;
}
