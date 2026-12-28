import type { CellAppearance, FormatWrite, SheetDocument } from '@workbook/core/model';
import { validateFormattingSelection } from '@workbook/read/formattingSelection';
import { materializeFormattingWrites } from '@workbook/read/formattingWrites';
import { projectSelection, type Selection } from '@workbook/read/selection';
import type { GridAxisMenuTarget, GridMenuTarget } from './workspaceContracts';
import { summarizeFormatting } from '@workbook/read/formattingSummary';
import { formattingResetUnavailable, FORMAT_RESET_PROPERTIES } from './formattingActions';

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

function gridMenuFormattingTarget(sheet: SheetDocument, selection: Selection | null, target: GridMenuTarget) {
  if (target.kind !== 'cell') {
    const scope = target.kind;
    const saved = scope === 'row' ? sheet.content.rows : sheet.content.columns;
    const ids = selectedHeaderIds(sheet, selection, target) ?? (saved.includes(target.axisId) ? [target.axisId] : []);
    return { kind: 'axis' as const, scope, ids };
  }
  const clicked = { sheetId: sheet.id, cell: { rowId: target.rowId, columnId: target.columnId } };
  const selected = selection?.mode === 'cells' ? validateFormattingSelection(sheet, selection) : undefined;
  const descriptor = selected?.valid && selected.selectedRows.includes(target.rowId) && selected.selectedColumns.includes(target.columnId)
    ? selected : validateFormattingSelection(sheet, { mode: 'cells', anchor: clicked, extent: clicked });
  return { kind: 'cells' as const, descriptor };
}

export function gridMenuFormatResetUnavailable(sheet: SheetDocument, selection: Selection | null, target: GridMenuTarget, property: keyof CellAppearance) {
  const projection = gridMenuFormattingTarget(sheet, selection, target);
  const overrides = sheet.presentation.formatOverrides;
  if (projection.kind === 'axis') {
    const local = projection.scope === 'row' ? overrides?.rows : overrides?.columns;
    return formattingResetUnavailable(projection.ids.length > 0, projection.ids.some((id) => local?.[id]?.[property] !== undefined));
  }
  return formattingResetUnavailable(projection.descriptor.valid, projection.descriptor.valid && summarizeFormatting(projection.descriptor, overrides)[property].hasLocalOverrides);
}

export function gridMenuFormatResetWrites(sheet: SheetDocument, selection: Selection | null, target: GridMenuTarget, property: keyof CellAppearance): readonly FormatWrite[] {
  const projection = gridMenuFormattingTarget(sheet, selection, target);
  if (projection.kind === 'axis') return projection.ids.map((targetId) => ({ scope: projection.scope, targetId, properties: { [property]: null } }));
  return projection.descriptor.valid ? materializeFormattingWrites(projection.descriptor, property, null) : [];
}
