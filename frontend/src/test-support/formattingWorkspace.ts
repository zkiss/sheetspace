import type { ComponentProps } from 'react';
import { vi } from 'vitest';
import type { WorkbookCommands } from '@application/react/useWorkbookController';
import type { SheetDocument } from '@workbook/core/model';
import type { FormattingSelection } from '@workbook/read/formattingSelection';
import { workbookWithSheets } from '@test-support/workbookFactories';
import type { Workspace } from '@app/Workspace';

/** Non-mutating commands isolate action-time reads from a post-write refresh. */
export function formattingCommands(): WorkbookCommands {
  return {
    confirmRecordDeletion: vi.fn(), setFunction: vi.fn(), deleteFunction: vi.fn(),
    loadDemoWorkbook: vi.fn(),
    currentWorkbook: () => workbookWithSheets([]),
    configureSorting: vi.fn(),
    gatherAxis: vi.fn(), shiftAxis: vi.fn(),
    extractSelection: vi.fn(),
    submitEntryDraft: vi.fn(), changeEntryField: vi.fn(), leaveEntryField: vi.fn(), dismissEntryFeedback: vi.fn(),
    addDataModel: vi.fn(),
    bindSheetToModel: vi.fn(), unbindSheetFromModel: vi.fn(), replaceModelDeclaration: vi.fn(), renameColumn: vi.fn(),
    writeNumberFormats: vi.fn(), writeAxisSizes: vi.fn(), appendColumn: vi.fn(), appendRow: vi.fn(), deleteRow: vi.fn(), deleteColumn: vi.fn(), deleteAxes: vi.fn(),
    changeSheetZOrder: vi.fn(), createSheet: vi.fn(), deleteSheet: vi.fn(), moveSheetFrame: vi.fn(),
    pasteCells: vi.fn(), pasteStoredCells: vi.fn(), moveCells: vi.fn(), moveStoredCells: vi.fn(), renameSheet: vi.fn(), retryFailedSaves: vi.fn(),
    undo: vi.fn(), redo: vi.fn(), resizeSheetFrame: vi.fn(), setSheetVisualScale: vi.fn(),
    updateCellContent: vi.fn(), writeCells: vi.fn(), writeStoredCells: vi.fn(),
  };
}

export function formattingWorkspaceProps(sheet: SheetDocument, selection: FormattingSelection): ComponentProps<typeof Workspace> {
  return {
    workbook: workbookWithSheets([sheet]), selectionRange: selection, activeCell: selection.anchor,
    commands: formattingCommands(), formulaResults: {}, contentHistoryFeedback: undefined,
    editingCell: null, keyboardFocusRequest: null, referenceSelection: null,
    canRetryFailedSaves: false, saveStatus: 'saved', creatingAxes: {}, creatingFrames: [],
    onKeyboardFocusRequestConsumed: vi.fn(), onKeyboardFocusRequestCancelled: vi.fn(),
    onCancelEdit: vi.fn(), onClearCell: vi.fn(), onClearSelection: vi.fn(), onActivateSheet: vi.fn(), sheetSelectionTarget: vi.fn(),
    onCommitEdit: vi.fn(), onCommitEditAndNavigate: vi.fn(), onCreateSheet: vi.fn(), onEditValueChange: vi.fn(),
    onNavigateCell: vi.fn(), onNavigateKeyboardCell: vi.fn(), onOpenRenameDialog: vi.fn(),
    onRetryFailedSaves: vi.fn(), onSelectCell: vi.fn(), onExtendSelection: vi.fn(), onFocusSelection: vi.fn(),
    onSettleSelectionGesture: vi.fn(), onRestoreGridFocus: vi.fn(() => null), onSelectAxis: vi.fn(),
    onSelectReferenceTarget: vi.fn(), onRestoreSelection: vi.fn(() => true), onStartEdit: vi.fn(),
  };
}
