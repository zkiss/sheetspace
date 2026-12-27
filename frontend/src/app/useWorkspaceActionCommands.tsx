import type { DemoWorkbookKind } from '@application/core/demoWorkbookKind';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { systemClipboard, type SystemClipboardContent } from './systemClipboard';
import type { WorkbookCommands } from '@application/react/useWorkbookController';
import type { CellSelection, CellTarget } from '@grid/cellInteractionContracts';
import type { SheetDocument, Workbook } from '@workbook/core/model';
import { MAX_SHEET_VISUAL_SCALE, MIN_SHEET_VISUAL_SCALE } from '@workbook/core/model';
import { AXIS_SIZE_LIMITS, DEFAULT_COLUMN_WIDTH, DEFAULT_ROW_HEIGHT } from '@workbook/core/axisSizePolicy';
import { NUMBER_FORMAT_PRECISION_LIMITS } from '@workbook/core/numberFormat';
import { materializeFormattingWrites } from '@workbook/read/formattingWrites';
import { NumberFormatControls } from '@workspace/NumberFormatControls';
import { ColourPicker } from '@workspace/ColourPicker';
import { appearanceControlState } from '@workspace/formattingControlState';
import { colourControlReadout } from '@workspace/colourControlReadout';
import { SheetModelControls } from '@workspace/SheetModelControls';
import { formattingActionWrites, numberFormatWithPrecision, type FormattingAction } from '@workspace/formattingActions';
import { formatControlState } from '@workspace/formattingControlState';
import type { FormattingSelectionProjection } from '@workspace/useFormattingSelection';
import type { useWorkspaceController } from '@workspace/useWorkspaceController';
import { MIN_SHEET_FRAME_HEIGHT, MIN_SHEET_FRAME_WIDTH } from '@workspace/workspaceGeometry';
import { CommandNumberForm, type CommandNumberField } from './CommandNumberForm';
import { RenameColumnForm } from './RenameColumnForm';
import { DeletePropertyForm } from './DeletePropertyForm';
import { columnRenameTarget, type RenameColumnTarget } from '@application/core/renameColumn';
import type { NavigationCommand, KeyboardContext } from './NavigationPalette';
import { projectSelection } from '@workbook/read/selection';
import { shortcutLabel } from '@shared/keyboard/keymap';
import { extractionSelection } from './extractionSelection';
import type { ExtractionRequest } from '@application/core/extractionPreparation';
import { extractionFeedback } from './extractionFeedback';
import { reorderSelection } from '@workbook/read/reorderSelection';
import { selectedHeaderIds } from '@workspace/gridMenuCommands';
import type { GridAxisMenuTarget } from '@workspace/workspaceContracts';

type Panel = { kind: 'format'; title: string } | { kind: 'colour'; title: string; property: 'textColor' | 'fillColor' } | { kind: 'model'; title: string; sheetId: string; initialAction?: 'unbind' }
  | { kind: 'rename-column'; title: string; target: RenameColumnTarget; initialName: string }
  | { kind: 'delete-property'; title: string; target: Extract<RenameColumnTarget, { kind: 'property' }>; selection: CellTarget; sheet: SheetDocument }
  | { kind: 'numbers'; title: string; fields: readonly CommandNumberField[]; apply: (values: number[]) => unknown };

export function useWorkspaceActionCommands({ commands, controller, sheet, workbook, activeCell, selection, formatting, referencesVisible,
  maximise, extraction, workspaceView,
  selectionSettlement, restoreSelection,
  canUndo, canRedo, canRetryFailedSaves, navigation, closePalette, openPanel, onCreateSheet, onLoadDemoWorkbook, onOpenDataModels, onOpenFunctions, onSortSheet, onRename, onDelete, onEdit, onClear,
  onSelectAxis, onSelectAll, onRowDeleted, onColumnDeleted, onToggleReferences, onFeedback, onCopy, onCut, onPaste, onCancelCut, hasPendingCut, clipboardAccess = systemClipboard }: {
  commands: WorkbookCommands;
  selectionSettlement?: Pick<ReturnType<typeof import('@grid/useCellEditing').useCellEditing>, 'queuedSelection' | 'beginSelectionSettlement' | 'ownsSelectionSettlement' | 'cancelSelectionSettlement' | 'reconcileSelectionPublication'>;
  restoreSelection?: (selection: CellSelection | null) => boolean;
  controller: ReturnType<typeof useWorkspaceController>;
  workspaceView?: { hasSheets: boolean; showAllSheets: () => void; minimapVisible: boolean; toggleMinimap: () => void };
  maximise?: { active: boolean; toggle: () => void; zoom: (factor: number) => void };
  extraction?: { request: (sheet: SheetDocument, selection: CellSelection) => ExtractionRequest | undefined; publication?: (request: ExtractionRequest, before: Workbook, after: Workbook) => void; onSuccess: (request: ExtractionRequest) => void; onAccepted?: (request: ExtractionRequest, target: SheetDocument) => void; onFailure?: (request?: ExtractionRequest) => void; managesOwnership?: boolean };
  sheet: SheetDocument | undefined; workbook: Workbook; activeCell: CellTarget | null; selection: CellSelection | null;
  formatting: FormattingSelectionProjection; referencesVisible: boolean;
  canUndo: boolean; canRedo: boolean; canRetryFailedSaves: boolean;
  navigation: { canGoBack: boolean; canGoForward: boolean; traverse: (direction: 'back' | 'forward') => boolean };
  closePalette: (restoreFocus?: boolean) => void; openPanel: () => void;
  onCreateSheet: () => void; onLoadDemoWorkbook?: (kind: DemoWorkbookKind) => void;
  onOpenDataModels?: (modelId?: string) => void; onRename: (sheet: SheetDocument) => void;
  onOpenFunctions?: () => void; onSortSheet?: (sheetId: string, preferredColumnId?: string) => void;
  onDelete: (sheet: SheetDocument) => void; onEdit: (target: CellTarget) => void; onClear: (target: CellTarget) => void;
  onSelectAxis: (axis: 'rows' | 'columns', target: CellTarget) => void; onSelectAll: (sheet: SheetDocument) => void;
  onRowDeleted: (sheet: SheetDocument, target: CellTarget) => void;
  onColumnDeleted: (sheet: SheetDocument, target: CellTarget) => void;
  onToggleReferences: () => void; onFeedback: (message: string) => void;
  onCopy: () => SystemClipboardContent | undefined; onCut: () => SystemClipboardContent | undefined;
  onPaste: (content: SystemClipboardContent) => void; onCancelCut: (marker?: string) => void; hasPendingCut: boolean;
  clipboardAccess?: typeof systemClipboard;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [renameBusy, setRenameBusy] = useState(false);
  const [extractionBusy, setExtractionBusy] = useState(false);
  const extractionPending = useRef(false);
  const clipboardOperation = useRef(0);
  const unconfirmedCut = useRef<{ marker: string; cancel: (marker: string) => void }>(undefined);
  function cancelUnconfirmedCut() {
    const cut = unconfirmedCut.current;
    unconfirmedCut.current = undefined;
    if (cut) cut.cancel(cut.marker);
  }
  const mounted = useRef(true);
  function invalidateClipboardOperation() {
    clipboardOperation.current += 1;
    cancelUnconfirmedCut();
    if (mounted.current) setClipboardBusy(false);
  }
  const selectionContext = JSON.stringify([sheet?.id, activeCell, selection]);
  const selectionRevision = useRef({ context: selectionContext, revision: 0 });
  if (selectionRevision.current.context !== selectionContext) {
    selectionRevision.current = { context: selectionContext, revision: selectionRevision.current.revision + 1 };
  }
  useEffect(() => () => { clipboardOperation.current += 1; cancelUnconfirmedCut(); }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  function show(next: Panel) { setPanel(next); openPanel(); }
  function failure(result: unknown) {
    return result && typeof result === 'object' && 'ok' in result && !result.ok
      ? `The command was not applied${'reason' in result ? `: ${String(result.reason)}` : ''}.` : undefined;
  }
  function deletionSettlement() {
    const revision = selectionRevision.current.revision;
    const original = selectionSettlement ? selectionSettlement.queuedSelection() : selection;
    const token = selectionSettlement?.beginSelectionSettlement();
    return {
      owned: () => mounted.current && (token && selectionSettlement
        ? selectionSettlement.ownsSelectionSettlement(token) : selectionRevision.current.revision === revision),
      retire: () => { if (token) selectionSettlement?.cancelSelectionSettlement(token); },
      restore: () => restoreSelection?.(original),
      publication: token && selectionSettlement
        ? (before: Workbook, after: Workbook) => selectionSettlement.reconcileSelectionPublication(token, before, after) : undefined,
    };
  }
  function run(action: () => unknown, restoreFocus = true) {
    return (context?: { restoreFocus?: boolean }) => { setPanel(null); closePalette(context?.restoreFocus ?? restoreFocus); const message = failure(action()); if (message) onFeedback(message); };
  }
  function numbers(title: string, fields: readonly CommandNumberField[], apply: (values: number[]) => unknown) {
    return () => show({ kind: 'numbers', title, fields, apply });
  }
  const noSheet = sheet ? undefined : 'Select a sheet first';
  const noCell = activeCell ? undefined : 'Select a cell first';
  const noClipboardSelection = noCell ?? (!sheet || (selection && !projectSelection(sheet, selection)?.rectangular) ? 'Select a rectangular range first' : undefined);
  const noFormat = formatting.descriptor.valid ? undefined : 'Select cells, rows, or columns first';
  const actions: NavigationCommand[] = [];
  const add = (id: string, label: string, group: string, action: NavigationCommand['run'], unavailable?: string, keyboardContext?: readonly KeyboardContext[]) => {
    actions.push({ id, label, group, run: action, unavailable, shortcut: shortcutLabel(id), keyboardContext });
  };

  if (onLoadDemoWorkbook) {
    add('load-demo-workbook', 'Load demo workbook: Studio profitability…', 'Workspace', run(() => onLoadDemoWorkbook('studio'), false));
    add('load-uk-tax-demo-workbook', 'Load demo workbook: UK Self Assessment…', 'Workspace', run(() => onLoadDemoWorkbook('uk-tax'), false));
  }
  add('new-sheet', 'New sheet…', 'Workspace', run(onCreateSheet, false));
  add('data-models', 'Data models…', 'Workspace', run(() => onOpenDataModels?.(), false), onOpenDataModels ? undefined : 'Data models unavailable');
  add('functions', 'Functions…', 'Workspace', run(() => onOpenFunctions?.(), false), onOpenFunctions ? undefined : 'Functions unavailable');
  add('toggle-references', referencesVisible ? 'Hide references' : 'Show references', 'Workspace', run(onToggleReferences));
  add('back', 'Back', 'Navigation', run(() => navigation.traverse('back'), false), navigation.canGoBack ? undefined : 'No previous location', ['navigation']);
  add('forward', 'Forward', 'Navigation', run(() => navigation.traverse('forward'), false), navigation.canGoForward ? undefined : 'No forward location', ['navigation']);
  add('undo', 'Undo', 'Editing', run(commands.undo), canUndo ? undefined : 'Nothing to undo');
  add('redo', 'Redo', 'Editing', run(commands.redo), canRedo ? undefined : 'Nothing to redo');
  add('retry-save', 'Retry failed saves', 'Workspace', run(commands.retryFailedSaves), canRetryFailedSaves ? undefined : 'No failed saves');
  add('maximise-sheet', maximise?.active ? 'Restore to workspace' : 'Maximise sheet', 'View', run(() => maximise?.toggle()), maximise && (maximise.active || sheet) ? undefined : 'Select a sheet first');
  add('zoom-in', 'Zoom in', 'View', run(() => maximise?.active ? maximise.zoom(1.2) : controller.zoomWorkspaceBy(1.2)));
  add('zoom-out', 'Zoom out', 'View', run(() => maximise?.active ? maximise.zoom(1 / 1.2) : controller.zoomWorkspaceBy(1 / 1.2)));
  const noWorkspaceView = maximise?.active ? 'Restore to workspace first' : !workspaceView?.hasSheets ? 'No sheets to show' : undefined;
  add('show-all-sheets', 'Show all sheets', 'View', run(() => workspaceView?.showAllSheets()), noWorkspaceView);
  add('toggle-minimap', workspaceView?.minimapVisible ? 'Hide minimap' : 'Show minimap', 'View', run(() => workspaceView?.toggleMinimap()), noWorkspaceView);

  if (!sheet?.modelId) {
    add('append-row', 'Append row', 'Sheet', run(() => sheet && commands.appendRow(sheet.id)), noSheet);
    add('append-column', 'Append column', 'Sheet', run(() => sheet && commands.appendColumn(sheet.id)), noSheet);
  }
  add('rename-sheet', 'Rename sheet…', 'Sheet', run(() => sheet && onRename(sheet), false), noSheet);
  const sortOrigin = selection?.anchor ?? activeCell;
  const sortColumn = sortOrigin?.sheetId === sheet?.id && selection?.mode !== 'rows' ? sortOrigin?.cell.columnId : undefined;
  add('sort-sheet', 'Sort sheet…', 'Sheet', run(() => sheet && onSortSheet?.(sheet.id, sortColumn), false), noSheet ?? (onSortSheet ? undefined : 'Sorting unavailable'));
  function deleteAxis(sheet: SheetDocument, axis: 'row' | 'column', cell: CellTarget, ids?: readonly string[]) {
    if (axis === 'column' && !ids) {
      const target = columnRenameTarget(workbook, sheet.id, cell.cell.columnId);
      if (target?.kind === 'property') {
        show({ kind: 'delete-property', title: 'Delete property', target, selection: cell, sheet });
        return;
      }
    }
    const settlement = deletionSettlement();
    const submission = ids ? commands.deleteAxes(sheet.id, axis, ids, settlement.publication)
      : axis === 'row' ? commands.deleteRow(sheet.id, cell.cell.rowId, settlement.publication)
        : commands.deleteColumn(sheet.id, cell.cell.columnId, settlement.publication);
    const message = failure(submission.result);
    if (message) { if (settlement.owned()) closePalette(); settlement.retire(); onFeedback(message); return; }
    closePalette(false);
    function reportFailure(error: string) {
      onFeedback(error);
      if (settlement.owned()) { settlement.restore(); closePalette(); }
    }
    void submission.completion.then((result) => {
      const error = failure(result);
      if (error) reportFailure(error);
      else if (settlement.owned()) (axis === 'row' ? onRowDeleted : onColumnDeleted)(sheet, cell);
      settlement.retire();
    }, () => {
      reportFailure('The command could not be saved.');
      settlement.retire();
    });
  }
  for (const axis of ['row', 'column'] as const) {
    const saved = sheet && activeCell?.sheetId === sheet.id
      && (axis === 'row' ? sheet.content.rows.includes(activeCell.cell.rowId) : sheet.content.columns.includes(activeCell.cell.columnId));
    add(`delete-${axis}`, `Delete ${axis}`, 'Sheet', () => {
      if (sheet && activeCell?.sheetId === sheet.id) deleteAxis(sheet, axis, activeCell);
    }, saved ? undefined : `Select a saved ${axis} first`);
  }
  function axisMenuDeletion(menuSheet: SheetDocument, target: GridAxisMenuTarget) {
    const { kind: axis, axisId } = target;
    const ids = target.deleteIds ?? [axisId];
    const multiple = ids.length > 1;
    const modelBatch = multiple && Boolean(menuSheet.modelId);
    function unavailable(current: SheetDocument, selected: CellSelection | null) {
      const members = selectedHeaderIds(current, selected, target);
      if (!members || members.length !== ids.length || ids.some((id) => !members.includes(id))) return 'Selection changed. Reopen the menu.';
      if (multiple && current.modelId) return `Select one ${axis} at a time on model sheets`;
      return undefined;
    }
    return {
      label: modelBatch ? `Delete ${axis}s one at a time on model sheets` : multiple ? `Delete ${ids.length} ${axis}s` : `Delete ${axis}`,
      unavailable: activeCell?.sheetId === menuSheet.id ? unavailable(menuSheet, selection) : `Select a saved ${axis} first`,
      run: () => {
        const current = commands.currentWorkbook().documents[menuSheet.id];
        if (!current || activeCell?.sheetId !== current.id) { onFeedback('Selection changed. Reopen the menu.'); return; }
        const selected = selectionSettlement ? selectionSettlement.queuedSelection() : selection;
        const reason = unavailable(current, selected);
        if (reason) { onFeedback(reason); return; }
        const cell = { ...activeCell.cell, ...(axis === 'row' ? { rowId: axisId } : { columnId: axisId }) };
        deleteAxis(current, axis, { sheetId: menuSheet.id, cell }, multiple ? ids : undefined);
      },
    };
  }
  const selectedColumns = sheet && selection && selection.mode !== 'rows' ? projectSelection(sheet, selection)?.columns : undefined;
  const columnId = selectedColumns?.length === 1 ? selectedColumns[0] : undefined;
  const renameTarget = sheet && columnId ? columnRenameTarget(workbook, sheet.id, columnId) : undefined;
  add('rename-column', 'Rename column…', 'Sheet', () => {
    if (!renameTarget || !sheet) return;
    show({ kind: 'rename-column', title: 'Rename column', target: renameTarget,
      initialName: renameTarget.kind === 'property' ? renameTarget.propertyName : sheet.columnNames?.[renameTarget.columnId] ?? '' });
  }, renameTarget ? undefined : 'Select one existing column first');
  add('delete-sheet', 'Delete sheet', 'Sheet', run(() => sheet && onDelete(sheet)), noSheet);
  for (const [direction, label] of [['top', 'Bring to front'], ['up', 'Bring forward'], ['down', 'Send backward'], ['bottom', 'Send to back']] as const) {
    add(`sheet-order-${direction}`, label, 'Sheet', run(() => sheet && commands.changeSheetZOrder(sheet.id, direction)), noSheet);
  }
  add('sheet-scale', 'Sheet display scale…', 'Sheet', numbers('Sheet display scale', [
    { label: 'Display scale (%)', value: (sheet?.frame.visualScale ?? 1) * 100, min: MIN_SHEET_VISUAL_SCALE * 100, max: MAX_SHEET_VISUAL_SCALE * 100 },
  ], ([scale]) => sheet && commands.setSheetVisualScale(sheet.id, scale! / 100)), noSheet);
  add('sheet-size', 'Resize sheet…', 'Sheet', numbers('Resize sheet', [
    { label: 'Width', value: sheet?.frame.size.width ?? 240, min: MIN_SHEET_FRAME_WIDTH },
    { label: 'Height', value: sheet?.frame.size.height ?? 160, min: MIN_SHEET_FRAME_HEIGHT },
  ], ([width, height]) => sheet && commands.resizeSheetFrame(sheet.id, sheet.frame.position, { width: width!, height: height! })), noSheet);
  add('sheet-position', 'Move sheet…', 'Sheet', numbers('Move sheet', [
    { label: 'X position', value: sheet?.frame.position.x ?? 0 }, { label: 'Y position', value: sheet?.frame.position.y ?? 0 },
  ], ([x, y]) => sheet && commands.moveSheetFrame(sheet.id, { x: x!, y: y! })), noSheet);
  add('bind-model', sheet?.modelId ? 'Rebind model…' : 'Bind model…', 'Data models', () => { if (sheet) show({ kind: 'model', title: 'Sheet model binding', sheetId: sheet.id }); }, noSheet);
  add('unbind-model', 'Unbind model…', 'Data models', () => { if (sheet) show({ kind: 'model', title: 'Unbind model', sheetId: sheet.id, initialAction: 'unbind' }); }, sheet?.modelId ? undefined : 'The selected sheet has no bound model');
  add('edit-model', 'Edit bound model…', 'Data models', run(() => onOpenDataModels?.(sheet?.modelId), false), sheet?.modelId && onOpenDataModels ? undefined : 'The selected sheet has no bound model');

  add('edit-cell', 'Edit or inspect cell formula', 'Selection', run(() => activeCell && onEdit(activeCell), false), noCell, ['grid-cells']);
  add('clear-cells', 'Clear cell contents', 'Selection', run(() => activeCell && onClear(activeCell)), noCell, ['grid-cells']);
  const selectedExtraction = sheet && extractionSelection(sheet, selection);
  const extractionUnavailable = !selectedExtraction ? 'Select saved cells, rows, or columns first'
    : sheet?.modelId || sheet?.modelColumnBindings || sheet?.modelFormulaBindings ? 'Extract from an unbound sheet instead'
      : !extraction ? 'Extraction is not available in this view' : extractionBusy ? 'Extraction is being saved' : undefined;
  add('extract-selection', 'Extract to new sheet', 'Selection', () => {
    if (extractionUnavailable || extractionPending.current || !sheet || !selection || !extraction) return;
    extractionPending.current = true;
    setExtractionBusy(true);
    const release = () => { extractionPending.current = false; if (mounted.current) setExtractionBusy(false); };
    const revision = selectionRevision.current.revision;
    let request: ExtractionRequest | undefined;
    let submission: ReturnType<typeof commands.extractSelection>;
    try {
      request = extraction.request(sheet, selection);
      if (!request) { release(); closePalette(); onFeedback('Select saved cells, rows, or columns first.'); return; }
      const requested = request;
      submission = commands.extractSelection(request, extraction.publication ? (before, after) => extraction.publication?.(requested, before, after) : undefined);
    } catch {
      release(); extraction.onFailure?.(request); closePalette(); onFeedback('The extraction could not be started.'); return;
    }
    const message = extractionFeedback(submission.result);
    if (message) { release(); extraction.onFailure?.(request); closePalette(); onFeedback(message); return; }
    if (submission.result.ok) extraction.onAccepted?.(request, submission.result.workbook.documents[request.targetSheetId]!);
    closePalette(false);
    void submission.completion.then((result) => {
      release();
      if (!mounted.current) return;
      const error = extractionFeedback(result);
      if (error) { extraction.onFailure?.(request); onFeedback(error); return; }
      if ((extraction.managesOwnership || selectionRevision.current.revision === revision) && commands.currentWorkbook().documents[request.targetSheetId]) {
        if (!extraction.managesOwnership) onCancelCut();
        extraction.onSuccess(request);
      }
    }, () => { release(); if (mounted.current) { extraction.onFailure?.(request); onFeedback('The extraction could not be saved.'); } });
  }, extractionUnavailable);
  async function clipboardAction(kind: 'copy' | 'cut' | 'paste') {
    if (noClipboardSelection) return;
    cancelUnconfirmedCut();
    const operation = ++clipboardOperation.current;
    const revision = selectionRevision.current.revision;
    setClipboardBusy(true);
    try {
      if (kind === 'paste') {
        const content = await clipboardAccess.read();
        if (clipboardOperation.current !== operation || selectionRevision.current.revision !== revision) return;
        onPaste(content);
      } else {
        const content = kind === 'copy' ? onCopy() : onCut();
        if (!content) return;
        if (kind === 'cut' && content.marker) unconfirmedCut.current = { marker: content.marker, cancel: onCancelCut };
        await clipboardAccess.write(content);
        if (clipboardOperation.current !== operation) return;
        if (selectionRevision.current.revision !== revision) { cancelUnconfirmedCut(); return; }
        if (kind === 'cut') unconfirmedCut.current = undefined;
      }
      setPanel(null); closePalette();
    } catch {
      if (clipboardOperation.current !== operation) return;
      if (kind === 'cut') cancelUnconfirmedCut();
      if (selectionRevision.current.revision !== revision) return;
      closePalette();
      onFeedback('Clipboard access failed. Use the keyboard clipboard shortcut or allow clipboard access in your browser.');
    } finally {
      if (clipboardOperation.current === operation) setClipboardBusy(false);
    }
  }
  add('copy', 'Copy selection', 'Editing', () => { void clipboardAction('copy'); }, noClipboardSelection ?? (clipboardAccess.canWrite() ? undefined : `Use ${shortcutLabel('copy', undefined, {})} in this browser`), ['native-clipboard']);
  add('cut', 'Cut selection', 'Editing', () => { void clipboardAction('cut'); }, noClipboardSelection ?? (clipboardAccess.canWrite() ? undefined : `Use ${shortcutLabel('cut', undefined, {})} in this browser`), ['native-clipboard']);
  add('paste', 'Paste', 'Editing', () => { void clipboardAction('paste'); }, noClipboardSelection ?? (clipboardAccess.canRead() ? undefined : `Use ${shortcutLabel('paste', undefined, {})} in this browser`), ['native-clipboard']);
  add('cancel-cut', 'Cancel cut', 'Editing', run(onCancelCut), hasPendingCut ? undefined : 'No pending cut');
  add('select-row', 'Select row', 'Selection', run(() => activeCell && onSelectAxis('rows', activeCell)), noCell);
  add('select-column', 'Select column', 'Selection', run(() => activeCell && onSelectAxis('columns', activeCell)), noCell);
  add('select-all', 'Select all cells', 'Selection', run(() => sheet && onSelectAll(sheet)), sheet?.content.rows.length && sheet.content.columns.length ? undefined : 'Select a nonempty sheet first');

  for (const [id, label, axis, direction] of [
    ['move-row-up', 'Move rows up', 'row', -1], ['move-row-down', 'Move rows down', 'row', 1],
    ['move-column-left', 'Move columns left', 'column', -1], ['move-column-right', 'Move columns right', 'column', 1],
  ] as const) {
    const ids = sheet ? reorderSelection(sheet, selection, activeCell, axis) : [];
    add(id, label, 'Selection', run(() => {
      const live = sheet && commands.currentWorkbook().documents[sheet.id];
      if (!live) return;
      const selected = reorderSelection(live, selection, activeCell, axis);
      if (selected.length) commands.shiftAxis(live.id, axis, selected, direction);
    }), ids.length ? undefined : 'Select a saved cell first', ['no-editing', 'native-grid']);
  }

  const format = (action: FormattingAction) => run(() => formatting.descriptor.valid
    && commands.writeNumberFormats(formatting.descriptor.sheetId, formattingActionWrites(formatting, action)));
  for (const [kind, label] of [['general', 'General number format'], ['number', 'Number format'], ['percent', 'Percent format']] as const) {
    add(`format-${kind}`, label, 'Formatting', format({ type: 'numberFormat', kind }), noFormat, ['no-editing', 'formatting', 'grid-focus']);
  }
  add('bold', 'Toggle bold', 'Formatting', format({ type: 'bold' }), noFormat, ['no-editing', 'formatting', 'grid-focus']);
  for (const [value, label] of [['left', 'Align left'], ['center', 'Align center'], ['right', 'Align right'], ['general', 'Automatic alignment']] as const) {
    add(`align-${value}`, label, 'Formatting', format({ type: 'alignment', value }), noFormat, ['no-editing', 'formatting', 'grid-focus']);
  }
  for (const [property, label] of [['numberFormat', 'Inherit number format'], ['fontWeight', 'Inherit bold setting'], ['horizontalAlignment', 'Inherit horizontal alignment'], ['textColor', 'Inherit text colour'], ['fillColor', 'Inherit fill colour']] as const) {
    add(`inherit-${property}`, label, 'Formatting', run(() => formatting.descriptor.valid && commands.writeNumberFormats(formatting.descriptor.sheetId,
      materializeFormattingWrites(formatting.descriptor, property, null))), noFormat, ['no-editing', 'formatting', 'grid-focus']);
  }
  add('text-colour', 'Text colour…', 'Formatting', () => show({ kind: 'colour', title: 'Text colour', property: 'textColor' }), noFormat, ['no-editing', 'formatting']);
  add('fill-colour', 'Fill colour…', 'Formatting', () => show({ kind: 'colour', title: 'Fill colour', property: 'fillColor' }), noFormat, ['no-editing', 'formatting']);
  add('format-selection', 'Format selection…', 'Formatting', () => show({ kind: 'format', title: 'Format selection' }), noFormat, ['no-editing', 'formatting']);
  const currentFormat = formatting.summary ? formatControlState(formatting.summary).format : null;
  add('precision', 'Number format precision…', 'Formatting', numbers('Number format precision', [
    { label: 'Decimal places', value: currentFormat && currentFormat.kind !== 'general' ? currentFormat.precision : 2, ...NUMBER_FORMAT_PRECISION_LIMITS, integer: true },
  ], ([precision]) => {
    const value = numberFormatWithPrecision(currentFormat, precision!);
    return value && formatting.descriptor.valid && commands.writeNumberFormats(formatting.descriptor.sheetId, materializeFormattingWrites(formatting.descriptor, 'numberFormat', value));
  }), noFormat ?? (currentFormat && currentFormat.kind !== 'general' ? undefined : 'Choose number or percent formatting first'), ['no-editing', 'formatting']);

  const projection = sheet && selection ? projectSelection(sheet, selection) : undefined;
  for (const axis of ['row', 'column'] as const) {
    const ids = (axis === 'row' ? projection?.rows : projection?.columns) ?? [];
    const value = axis === 'row' ? sheet?.presentation.rowHeights[ids[0]!] ?? DEFAULT_ROW_HEIGHT : sheet?.presentation.columnWidths[ids[0]!] ?? DEFAULT_COLUMN_WIDTH;
    const label = axis === 'row' ? 'Row height' : 'Column width';
    add(`size-${axis}`, `${label}…`, 'Selection', numbers(label, [{ label: `${label} (pixels)`, value, ...AXIS_SIZE_LIMITS[axis] }], ([size]) => sheet && commands.writeAxisSizes(sheet.id, ids.map((axisId) => ({ axis, axisId, size: size! })))), ids.length ? undefined : 'Select cells, rows, or columns first');
    add(`reset-size-${axis}`, `Reset ${label.toLowerCase()}`, 'Selection', run(() => sheet && commands.writeAxisSizes(sheet.id, ids.map((axisId) => ({ axis, axisId, size: null })))), ids.length ? undefined : 'Select cells, rows, or columns first');
  }

  let content: ReactNode;
  if (panel?.kind === 'colour' && formatting.summary && formatting.descriptor.valid) {
    const state = appearanceControlState(formatting.summary)[panel.property];
    const readout = colourControlReadout(state, selection?.mode ?? 'cells', panel.property === 'textColor' ? '#1f2933' : '#ffffff');
    const writeColour = (value: `#${string}` | 'automatic' | 'none' | null) => {
      const descriptor = formatting.descriptor;
      if (!descriptor.valid) return;
      const writes = panel.property === 'textColor'
        ? materializeFormattingWrites(descriptor, 'textColor', value === 'none' ? 'automatic' : value)
        : materializeFormattingWrites(descriptor, 'fillColor', value === 'automatic' ? 'none' : value);
      run(() => commands.writeNumberFormats(descriptor.sheetId, writes))();
    };
    content = <div className="number-format-controls"><ColourPicker key={panel.property} defaultOpen ariaLabel={panel.title} purpose={panel.property === 'textColor' ? 'text' : 'fill'} colour={readout.colour} customColours={formatting.customColours} disabled={false} status={readout.status} localOverrideState={state.localOverrideState} descriptionId="command-colour-state" defaultOptionLabel="No colour" onApply={writeColour} onApplyInherited={() => writeColour(null)} onApplyDefault={() => writeColour(panel.property === 'textColor' ? 'automatic' : 'none')} /><span id="command-colour-state">{panel.title} for the current selection</span></div>;
  }
  if (panel?.kind === 'format') content = <NumberFormatControls idPrefix="command-" projection={formatting} selection={selection} onWrite={(writes) => {
    if (!formatting.descriptor.valid || !writes.length) return;
    const message = failure(commands.writeNumberFormats(formatting.descriptor.sheetId, writes));
    if (message) onFeedback(message);
  }} />;
  if (panel?.kind === 'model') {
    const target = workbook.documents[panel.sheetId];
    if (target) content = <SheetModelControls key={`${target.id}:${panel.initialAction}`} models={Object.values(workbook.dataModels ?? {})} sheet={target} initialAction={panel.initialAction} onBind={commands.bindSheetToModel} onUnbind={commands.unbindSheetFromModel} onOpenDataModels={(id) => run(() => onOpenDataModels?.(id), false)()} />;
  }
  if (panel?.kind === 'delete-property') content = <DeletePropertyForm target={panel.target} onCancel={() => { setPanel(null); closePalette(); }} onApply={async () => {
    const current = columnRenameTarget(workbook, panel.target.sheetId, panel.target.columnId);
    const model = workbook.dataModels?.[panel.target.modelId];
    if (sheet?.id !== panel.target.sheetId || JSON.stringify(current) !== JSON.stringify(panel.target) || !model) return 'The selected property has changed. Close and try again.';
    const settlement = deletionSettlement();
    const submission = commands.replaceModelDeclaration({ ...model, columns: model.columns.filter((property) => property.id !== panel.target.propertyId) }, settlement.publication);
    setRenameBusy(true);
    let result;
    try { result = submission.result.ok ? await submission.completion : submission.result; }
    catch { if (settlement.owned()) settlement.restore(); settlement.retire(); return 'Could not delete the property: save failed.'; }
    finally { setRenameBusy(false); }
    if (!result.ok) { if (settlement.owned()) settlement.restore(); settlement.retire(); return `Could not delete the property: ${result.reason}.`; }
    setPanel(null);
    if (settlement.owned()) { closePalette(false); onColumnDeleted(panel.sheet, panel.selection); }
    settlement.retire();
    return undefined;
  }} />;
  if (panel?.kind === 'rename-column') content = <RenameColumnForm target={panel.target} initialName={panel.initialName} onCancel={() => { setPanel(null); closePalette(); }} onApply={async (name) => {
    const current = columnRenameTarget(workbook, panel.target.sheetId, panel.target.columnId);
    if (sheet?.id !== panel.target.sheetId || columnId !== panel.target.columnId || JSON.stringify(current) !== JSON.stringify(panel.target) ||
      (current?.kind === 'ordinary' && (workbook.documents[current.sheetId]?.columnNames?.[current.columnId] ?? '') !== panel.initialName)) return 'The selected column has changed. Close and try again.';
    const revision = selectionRevision.current.revision;
    const submission = commands.renameColumn(panel.target.sheetId, panel.target.columnId, name);
    setRenameBusy(true);
    let result;
    try { result = submission.result.ok ? await submission.completion : submission.result; }
    finally { setRenameBusy(false); }
    if (!result.ok) {
      if (result.reason === 'empty') return 'Enter a nonblank column name.';
      if (result.reason === 'duplicate') return 'That column name is already in use.';
      return `Could not rename the column: ${result.reason}.`;
    }
    setPanel(null); if (selectionRevision.current.revision === revision) closePalette();
    return undefined;
  }} />;
  if (panel?.kind === 'numbers') content = <CommandNumberForm key={panel.title} fields={panel.fields} onApply={(values) => {
    const message = failure(panel.apply(values));
    if (!message) { setPanel(null); closePalette(); }
    return message;
  }} />;
  return { axisMenuDeletion, commands: actions.sort((left, right) => (left.group ?? '').localeCompare(right.group ?? '')), busy: clipboardBusy, preventClose: renameBusy, panel: panel ? { title: panel.title, content } : undefined, invalidateClipboardOperation, resetPanel: () => { invalidateClipboardOperation(); setPanel(null); } };
}
