import type { CellAppearance, FormatWrite, SheetDocument } from '@workbook/core/model';
import { validateFormattingSelection } from '@workbook/read/formattingSelection';
import { materializeFormattingWrites } from '@workbook/read/formattingWrites';
import { projectSelection, type Selection } from '@workbook/read/selection';
import type { GridAxisMenuTarget, GridMenuTarget } from './workspaceContracts';
import { FORMAT_RESET_PROPERTIES } from './formattingActions';

const resetCommands = FORMAT_RESET_PROPERTIES.map((property) => `reset-${property}`);

const actions = {
  cell: ['edit-cell', 'copy', 'cut', 'paste', ...resetCommands, 'extract-selection'],
  row: ['copy', 'cut', 'size-row', 'reset-size-row', ...resetCommands, 'extract-selection', 'delete-row'],
  column: ['rename-column', 'size-column', 'reset-size-column', 'copy', 'cut', ...resetCommands, 'extract-selection', 'delete-column'],
} satisfies Record<GridMenuTarget['kind'], readonly string[]>;

export function gridMenuCommandIds(target: GridMenuTarget) {
  return actions[target.kind];
}

export function selectedHeaderIds(sheet: SheetDocument, selection: Selection | null, target: GridAxisMenuTarget) {
  const mode = target.kind === 'row' ? 'rows' : 'columns';
  const selected = selection?.mode === mode ? projectSelection(sheet, selection)?.[mode] : undefined;
  return selected?.includes(target.axisId) ? selected : undefined;
}

export function gridMenuFormatResetWrites(sheet: SheetDocument, selection: Selection | null, target: GridMenuTarget, property: keyof CellAppearance): readonly FormatWrite[] {
  if (target.kind !== 'cell') {
    const scope = target.kind;
    const saved = scope === 'row' ? sheet.content.rows : sheet.content.columns;
    const ids = selectedHeaderIds(sheet, selection, target) ?? (saved.includes(target.axisId) ? [target.axisId] : []);
    return ids.map((targetId) => ({ scope, targetId, properties: { [property]: null } }));
  }
  const clicked = { sheetId: sheet.id, cell: { rowId: target.rowId, columnId: target.columnId } };
  const selected = selection?.mode === 'cells' ? validateFormattingSelection(sheet, selection) : undefined;
  const descriptor = selected?.valid && selected.selectedRows.includes(target.rowId) && selected.selectedColumns.includes(target.columnId)
    ? selected : validateFormattingSelection(sheet, { mode: 'cells', anchor: clicked, extent: clicked });
  return descriptor.valid ? materializeFormattingWrites(descriptor, property, null) : [];
}
