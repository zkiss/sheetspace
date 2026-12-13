import type { GridMenuTarget } from './workspaceContracts';

const actions = {
  cell: ['edit-cell', 'copy', 'cut', 'paste', 'clear-cells', 'format-selection', 'extract-selection'],
  row: ['copy', 'cut', 'clear-cells', 'size-row', 'reset-size-row', 'move-row-up', 'move-row-down', 'extract-selection', 'delete-row'],
  column: ['rename-column', 'size-column', 'reset-size-column', 'copy', 'cut', 'clear-cells', 'move-column-left', 'move-column-right', 'extract-selection', 'delete-column'],
} satisfies Record<GridMenuTarget['kind'], readonly string[]>;

export function gridMenuCommandIds(target: GridMenuTarget) {
  return actions[target.kind];
}
