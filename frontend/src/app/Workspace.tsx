import { consumeGesture, pinchWorkspaceZoom, wheelWorkspaceZoom } from '@workspace/workspaceZoomGesture';
import { presentationMotion } from '@workspace/presentationMotion';
import { cellWriteFailureMessage } from './commandFailureMessage';
import type { DemoWorkbookKind } from '@application/core/demoWorkbookKind';
import { FormulaEditorPanel } from '@application/react/FormulaEditorPanel';
/* eslint-disable max-lines -- Workspace remains the existing composition root; focused history ownership is extracted. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import { SheetDocument, Workbook, WorkspacePosition } from '@workbook/core/model';
import { cellKey, columnIndexToLabel } from '@workbook/core/address';
import { addressRangeOf, cellAddressOf, cellIdentityAt } from '@workbook/core/cellIdentity';
import { rectangularSelectionAddressRange, selectionEndpointAddressRange } from './workspaceSelection';
import { mappedExtractionSelection } from './extractionSelection';
import { cellRawContent, findSheetById, frameProjection, sheetsInOrder, tabularProjection } from '@workbook/read/queries';
import type { AxisMotionFront } from '@grid/gridAxisMotion';
import type { CreatingGridAxes } from '@application/core/gridAxisCreationState';
import type { SelectionGesture, CellTarget, CellNavigationDirection, CellEditSession, CellSelection, CellSelectionMode, ReferenceNavigationTarget } from '@grid/cellInteractionContracts';
import type { SaveStatus } from '@application/core/state';
import { cellKeyForTarget, type CellFocusRequest } from '@grid/cellInteraction';
import { ContextualReferenceLinks } from '@reference-navigation/ContextualReferenceLinks';
import { contextualReferences, projectReferenceGeometry } from '@reference-navigation/contextualReferenceProjection';
import { useReferenceViewports } from './useReferenceViewports';
import { inspectStoredFormula, navigableReferencesAtCaret } from '@reference-navigation/formulaInspection';
import { prepareCellInput } from '@application/core/cellInputPreparation';
import { formulaPanelReferenceValues } from './formulaPanelValues';
import { cellFormulaPreview } from './cellFormulaPreview';
import { workbookFormulaReferenceResolver } from '@workbook/formula/reference';
import { gridMenuCommandIds, selectedHeaderIds } from '@workspace/gridMenuCommands';
import { SheetContextMenu } from '@workspace/SheetContextMenu';
import { SheetSortingControls } from '@workspace/SheetSortingControls';
import { SheetFrame } from '@workspace/SheetFrame';
import { extractionStacking } from '@workspace/extractionStacking';
import { SheetOverview } from '@workspace/SheetOverview';
import { CreatingSheetFrame } from '@workspace/CreatingSheetFrame';
import type { CreatingSheetFrame as CreatingSheetFrameState } from '@application/core/sheetCreationState';
import { SheetGrid } from '@grid/SheetGrid';
import { useReferenceNavigation } from '@reference-navigation/useReferenceNavigation';
import { useWorkspaceNavigationHistory } from './useWorkspaceNavigationHistory';
import { createNavigationTransport } from './navigationTransport';
import { useSheetFrameInteractions } from '@workspace/useSheetFrameInteractions';
import type { WorkbookCommands } from '@application/react/useWorkbookController';
import { useWorkspaceController } from '@workspace/useWorkspaceController';
import { useMaximiseRuntime } from '@workspace/useMaximiseRuntime';
import { canvasPresentation, restoredViewport, type SheetPresentation } from '@workspace/maximiseGeometry';
import { paintSheetFramePresentation } from '@workspace/sheetFramePresentation';
import type { MaximiseState } from '@workspace/maximiseState';
import { displayedExtractionFramePosition, extractionOverlayPresentation } from './extractionGeometry';
import type { ExtractionHandoffResult } from './useExtractionHandoff';
import { WorkspaceSurface } from '@workspace/WorkspaceSurface';
import { WorkspaceMinimap } from '@workspace/WorkspaceMinimap';
import { isOwnedPortalTarget, eventTargetElement, isNativeContentTarget, gridMenuTarget } from '@workspace/workspaceEventPolicy';
import { WorkspaceToolbar } from '@workspace/WorkspaceToolbar';
import { WorkspaceContextMenu } from '@workspace/WorkspaceContextMenu';
import { NumberFormatControls } from '@workspace/NumberFormatControls';
import { useFormattingSelection } from '@workspace/useFormattingSelection';
import { mountedWorkspaceFrameIds } from '@workspace/workspaceFrameVirtualization';
import { displayedWorkspaceViewport } from '@workspace/workspaceViewportMotion';
import { useOwnedHistoryReveal } from './useOwnedHistoryReveal';
import { ClipboardPayloadStore } from '@grid/clipboardPayload';
import { useGridFocusLease } from './useGridFocusLease';
import { SheetModelControls } from '@workspace/SheetModelControls';
import { historyFeedbackForSheet, historyRevealCellKey } from './historyFeedbackForSheet';
import { useSelectionTransition } from './useSelectionTransition';
import { modelColumnPresentation, selectionIncludesCalculatedColumn } from './modelColumnPresentation';
import type { CellWriteResult } from '@application/core/userActions';
import { usageQueries, type UsageQueryResult } from '@calculation/usageQueries';
import { NavigationPalette, type NavigationCommand } from './NavigationPalette';
import { dispatchShortcut, matchesNativeClipboard, matchesShortcut, shortcutLabel } from '@shared/keyboard/keymap';
import { ErrorList } from './ErrorList';
import { ErrorReferencePreview } from './ErrorReferencePreview';
import type { ErrorReferenceHover } from './errorCellText';
import { workbookErrors } from './workbookErrors';
import { useWorkspaceActionCommands } from './useWorkspaceActionCommands';
import { extractionRequest } from './extractionRequest';
import { useExtractionHandoff } from './useExtractionHandoff';
import { useExtractionPaintCoverage } from './useExtractionPaintCoverage';
import type { CellRange } from '@workbook/core/address';
import { useSheetCreationRoute } from './useSheetCreationRoute';
import type { PresentationSnapshot } from './sheetDialogContracts';
import { clampWorkspaceZoom, workspaceRectForFrame } from '@workspace/workspaceGeometry';

const titleWithShortcut = (label: string, id: string) => {
  const hint = shortcutLabel(id);
  return hint ? `${label} (${hint})` : label;
};

export function Workspace({
  activeCell,
  canRetryFailedSaves,
  canUndo = false,
  canRedo = false,
  commands,
  contentHistoryFeedback,
  editingCell,
  entrySessions,
  formulaResults,
  keyboardFocusRequest,
  onKeyboardFocusRequestConsumed,
  onKeyboardFocusRequestCancelled,
  onCancelEdit,
  onClearCell,
  onClearSelection,
  onActivateSheet,
  sheetSelectionTarget,
  onCommitEdit,
  onCommitEditAndNavigate,
  onDiscardEdit,
  onCreateSheet,
  onEditValueChange,
  onUpdateEditView,
  onNavigateCell,
  onNavigateKeyboardCell,
  onOpenDataModels,
  onOpenFunctions, onLoadDemoWorkbook,
  onOpenRenameDialog,
  onPresentationChange,
  onRetryFailedSaves,
  onSelectCell,
  onExtendSelection,
  onFocusSelection,
  onSettleSelectionGesture,
  onRestoreGridFocus,
  onSelectAxis,
  onSelectReferenceTarget,
  onRestoreSelection,
  onStartEdit,
  referenceSelection,
  selectionRange,
  selectionOwner,
  interactionRevision,
  selectionSettlement,
  saveStatus,
  sheetDialogOpen = false,
  creatingAxes,
  creatingFrames,
  workbook,
}: {
  activeCell: CellTarget | null;
  canRetryFailedSaves: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  commands: WorkbookCommands;
  contentHistoryFeedback: import('@application/react/useWorkbookController').ContentHistoryFeedback | undefined;
  editingCell: CellEditSession | null;
  entrySessions?: Readonly<Record<string, import('@application/core/modelEntrySession').EntrySessionState>>;
  formulaResults: FormulaEvaluationSnapshot;
  keyboardFocusRequest: CellFocusRequest | null;
  onKeyboardFocusRequestConsumed: (requestId: number) => void;
  onKeyboardFocusRequestCancelled: (requestId: number) => void;
  onCancelEdit: () => void;
  onClearCell: (target: CellTarget) => CellWriteResult | undefined;
  onClearSelection: () => void;
  onActivateSheet: (sheetId: string, requestFocus?: boolean) => CellTarget | undefined;
  sheetSelectionTarget: (sheetId: string) => CellTarget | undefined;
  onCommitEdit: (session?: CellEditSession) => CellWriteResult | undefined;
  onCommitEditAndNavigate: (session: CellEditSession, request: Pick<import('@grid/cellInteractionContracts').CellNavigationRequest, 'key' | 'shift'>) => CellWriteResult | undefined;
  onDiscardEdit?: (session: CellEditSession) => void;
  onCreateSheet: (position: WorkspacePosition, viewportScale: number, label: string, confirm: () => void) => void;
  onEditValueChange: (value: string) => void;
  onUpdateEditView?: (selection: { start: number; end: number }, scrollTop: number) => void;
  onNavigateCell: (target: CellTarget, direction: CellNavigationDirection) => void;
  onNavigateKeyboardCell: (target: CellTarget, request: import('@grid/cellInteractionContracts').CellNavigationRequest) => boolean;
  onOpenFunctions?: () => void; onLoadDemoWorkbook?: (kind: DemoWorkbookKind) => void;
  onOpenDataModels?: (modelId?: string, propertyId?: string, onClose?: () => void) => void;
  onOpenRenameDialog: (sheet: SheetDocument) => void;
  onPresentationChange?: (snapshot: PresentationSnapshot) => void;
  onRetryFailedSaves: () => void;
  onSelectCell: (target: CellTarget, gesture?: SelectionGesture) => void;
  onExtendSelection: (target: CellTarget, gesture?: SelectionGesture) => void;
  onFocusSelection: (target: CellTarget, gesture?: SelectionGesture) => void;
  onSettleSelectionGesture: (owner: symbol) => void;
  onRestoreGridFocus: () => number | null;
  onSelectAxis: (mode: Exclude<CellSelectionMode, 'cells'>, target: CellTarget, extend: boolean, gesture?: SelectionGesture, intent?: 'plain' | 'extend' | 'toggle') => void;
  onSelectReferenceTarget: (target: ReferenceNavigationTarget) => void;
  onRestoreSelection: (selection: CellSelection | null) => boolean;
  onStartEdit: (target: CellTarget, initialValue?: string) => void;
  referenceSelection: ReferenceNavigationTarget | null;
  selectionRange: CellSelection | null;
  selectionOwner?: symbol | null;
  interactionRevision?: () => number;
  selectionSettlement?: Pick<ReturnType<typeof import('@grid/useCellEditing').useCellEditing>, 'queuedSelection' | 'beginSelectionSettlement' | 'ownsSelectionSettlement' | 'cancelSelectionSettlement' | 'reconcileSelectionPublication'>;
  saveStatus: SaveStatus;
  sheetDialogOpen?: boolean;
  creatingFrames: CreatingSheetFrameState[];
  creatingAxes: Readonly<Record<string, CreatingGridAxes>>;
  workbook: Workbook;
}) {
  const clipboard = useRef(new ClipboardPayloadStore());
  const [, setClipboardRevision] = useState(0);
  const [calculatedCellFeedback, setCalculatedCellFeedback] = useState('');
  const [navigationFeedback, setNavigationFeedback] = useState('');
  const [entrySheetId, setEntrySheetId] = useState<string | null>(null);
  useEffect(() => { if (activeCell) setEntrySheetId(null); }, [activeCell]);
  const [referenceLinksVisible, setReferenceLinksVisible] = useState(false);
  const [minimapVisible, setMinimapVisible] = useState(false);
  const startupFitDone = useRef(false);
  const [workspaceMenu, setWorkspaceMenu] = useState<{ x: number; y: number } | null>(null);
  const selectionTransition = useSelectionTransition(activeCell);
  const [hoveredReferenceSpan, setHoveredReferenceSpan] = useState<{ start: number; end: number } | null>(null);
  const [modifierReferenceSpan, setModifierReferenceSpan] = useState<{ start: number; end: number } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [axisShift, setAxisShift] = useState<(AxisMotionFront & { sheetId: string })>();
  const [sorting, setSorting] = useState<{ sheetId: string; preferredColumnId?: string } | null>(null);
  const sortingSheet = sorting ? workbook.documents[sorting.sheetId] : undefined;
  const openSort = (sheetId: string, preferredColumnId?: string) => setSorting({ sheetId, preferredColumnId });
  const [errorsOpen, setErrorsOpen] = useState(false);
  const [errorReferenceHover, setErrorReferenceHover] = useState<ErrorReferenceHover>(null);
  const [errorsFocusRequest, setErrorsFocusRequest] = useState(0);
  const closeErrors = useCallback(() => { setErrorsOpen(false); setErrorReferenceHover(null); onRestoreGridFocus(); }, [onRestoreGridFocus]);
  const toggleErrors = useCallback(() => {
    if (errorsOpen) closeErrors();
    else { setErrorsOpen(true); setErrorsFocusRequest((value) => value + 1); }
  }, [closeErrors, errorsOpen]);
  const errors = useMemo(() => workbookErrors(workbook, formulaResults), [workbook, formulaResults]);
  const [paletteChoices, setPaletteChoices] = useState<NavigationCommand[] | null>(null);
  const [rowPickerOpen, setRowPickerOpen] = useState(false);
  const [paletteView, setPaletteView] = useState(0);
  const paletteInvoker = useRef<HTMLElement | null>(null);
  const propertyDefinitionInvoker = useRef<HTMLElement | null>(null);
  const keyboardCommandsRef = useRef<readonly NavigationCommand[]>([]);
  const [gridInteractionSheetIds, setGridInteractionSheetIds] = useState<ReadonlySet<string>>(() => new Set());
  const previewTarget = editingCell?.target;
  const previewDraft = editingCell?.draft;
  const formulaPreview = useMemo(() => previewTarget && previewDraft?.startsWith('=')
    ? cellFormulaPreview(workbook, previewTarget, previewDraft, formulaResults)
    : undefined, [workbook, previewTarget, previewDraft, formulaResults]);
  const sheets = useMemo(() => sheetsInOrder(workbook), [workbook]);
  const extractionExit = useRef<(token: number, result: ExtractionHandoffResult) => void>(() => {});
  const extractionHandoff = useExtractionHandoff(sheets.map((sheet) => sheet.id), (token, result) => extractionExit.current(token, result));
  const extractionSource = extractionHandoff.handoff?.source;
  const gridContent = useMemo(() => new Map(sheets.map((liveSheet) => {
    const sheet = extractionSource?.id === liveSheet.id ? extractionSource : liveSheet;
    return [sheet.id, { tabular: tabularProjection(sheet), ...modelColumnPresentation(sheet, workbook.dataModels) }] as const;
  })), [sheets, extractionSource, workbook.dataModels]);
  const [extractionPresentation, setExtractionPresentation] = useState<{ token: number; sourceId: string; targetId: string; sample: SheetPresentation; maximised: boolean; accepted: boolean } | null>(null);
  const extractionOwner = useRef<typeof extractionPresentation>(null);
  const extractionLease = useRef<ReturnType<ReturnType<typeof useMaximiseRuntime>['ownedCanvasRestore']> | null>(null);
  const extractionAnimation = useRef<number>(undefined);
  const extractionMotion = useRef<ReturnType<typeof presentationMotion> | undefined>(undefined);
  const extractionSample = useRef<SheetPresentation | undefined>(undefined);
  const extractionGuard = useRef<{ sourceFrame: string; targetFrame?: string; size: string; viewport: string; identity: number; settling: boolean } | null>(null);
  const extractionFormulaSnapshot = useRef(formulaResults);
  const extractionTokens = useRef(new WeakMap<object, number>());
  const extractionRange = useRef<{ token: number; range: CellRange } | null>(null);
  const extractionScroll = useRef<{ token: number; position: { left: number; top: number } } | null>(null);
  const extractionSelectionOwner = useRef<{ token: number; lease?: ReturnType<NonNullable<typeof selectionSettlement>['beginSelectionSettlement']>; selection: CellSelection; revision: number; saved: boolean; presented: boolean; paletteClosed: boolean; viewport?: string; identity?: number; frame?: string; size?: string } | null>(null);
  const ownsExtractionSelection = (owner: NonNullable<typeof extractionSelectionOwner.current>) => owner.lease && selectionSettlement
    ? selectionSettlement.ownsSelectionSettlement(owner.lease) : (interactionRevision?.() ?? 0) === owner.revision;
  const clearExtractionSelection = () => {
    const owner = extractionSelectionOwner.current;
    if (owner?.lease) selectionSettlement?.cancelSelectionSettlement(owner.lease);
    extractionSelectionOwner.current = null;
  };
  const extractionCuts = useRef(new WeakMap<object, NonNullable<typeof clipboard.current.pendingCutSource>>());
  const completeExtractionSelection = useRef<(token: number) => void>(() => {});
  const tryExtractionSelection = useRef<(token: number) => void>(() => {});
  const activeSheetId = entrySheetId ?? activeCell?.sheetId;
  const selectedSheet = activeSheetId ? findSheetById(workbook, activeSheetId) : undefined;
  const dataModels = Object.values(workbook.dataModels ?? {});
  const selectedCellKey = selectedSheet ? cellKeyForTarget(selectedSheet, activeCell) : null;
  const selectedRaw = selectedSheet && selectedCellKey
    ? cellRawContent(selectedSheet, selectedCellKey)
    : undefined;
  const editingCellKey = selectedSheet && editingCell ? cellKeyForTarget(selectedSheet, editingCell.target) : null;
  const inspectedRaw = editingCell && editingCell.target.sheetId === selectedSheet?.id
    ? editingCell.draft.startsWith('=') ? prepareCellInput(editingCell.draft, workbook, selectedSheet.id, editingCellKey ? cellRawContent(selectedSheet, editingCellKey) : undefined) : undefined
    : selectedRaw;
  const formulaInspection = selectedSheet && inspectedRaw?.startsWith('=')
    ? inspectStoredFormula(inspectedRaw, workbook, selectedSheet)
    : undefined;
  // A sheet dialog takes ownership from all background transient sessions.
  const interactionsEnabled = !sheetDialogOpen && !commandPaletteOpen && !sorting;
  const formattingProjection = useFormattingSelection(selectedSheet, selectionRange);
  const cancelNavigationBeforeUserMovement = useRef<() => void>(() => {});
  const panViewportNeedsRender = useRef<(viewport: import('@workspace/workspaceContracts').WorkspaceViewport) => boolean>(() => true);
  const [maximiseActive, setMaximiseActive] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const changed = () => setReducedMotion(media.matches);
    media.addEventListener?.('change', changed);
    return () => media.removeEventListener?.('change', changed);
  }, []);
  const workspaceController = useWorkspaceController({
    onBeforeUserMovement: () => cancelNavigationBeforeUserMovement.current(),
    shouldRenderPanViewport: (viewport) => panViewportNeedsRender.current(viewport),
    onClearSelection,
    onCreateSheet,
    interactionsEnabled: interactionsEnabled && !maximiseActive,
    commandsEnabled: !sheetDialogOpen,
    sheetMenusEnabled: interactionsEnabled,
  });
  const paintOwner = extractionHandoff.handoff;
  useExtractionPaintCoverage(workspaceController.workspaceSurfaceRef,
    paintOwner && extractionRange.current?.token === paintOwner.token
      ? { token: paintOwner.token, source: paintOwner.source, targetId: paintOwner.targetId, range: extractionRange.current.range, ready: paintOwner.ready }
      : null, extractionHandoff.targetReady, extractionHandoff.targetNotReady, extractionHandoff.empty, workspaceController.viewport, extractionHandoff.registerCoverage);
  const paintMaximisedPresentation = (sample: SheetPresentation, state: MaximiseState) => {
    const surface = workspaceController.workspaceSurfaceRef.current;
    if (!surface || !state.sheetId) return;
    const article = surface.querySelector<HTMLElement>(`article.sheet-frame[data-sheet-id="${CSS.escape(state.sheetId)}"]`);
    if (!article) return;
    // Read the plane so the first painted frame matches the viewport the
    // handoff just committed, even before React renders it.
    const viewport = displayedWorkspaceViewport(workspaceController.workspacePlaneRef.current, true) ?? workspaceController.viewport;
    paintSheetFramePresentation(article, sample, viewport);
  };
  const maximise = useMaximiseRuntime(workspaceController, workspaceController.workspaceSurfaceSize, reducedMotion, (id) => Boolean(findSheetById(workbook, id)), (id) => {
    const sheet = findSheetById(workbook, id);
    return sheet && frameProjection(sheet);
  }, paintMaximisedPresentation);
  useLayoutEffect(() => {
    const sample = maximise.currentPresentation();
    if (sample) paintMaximisedPresentation(sample, maximise.currentState());
  });
  const extractionInputs = useRef({ workbook, workspaceController, maximise, reducedMotion, sheetDialogOpen, commandPaletteOpen, interactionRevision, onRestoreGridFocus });
  extractionInputs.current = { workbook, workspaceController, maximise, reducedMotion, sheetDialogOpen, commandPaletteOpen, interactionRevision, onRestoreGridFocus };
  const paintExtraction = (operation: NonNullable<typeof extractionPresentation>, sample: SheetPresentation) => {
    const controller = extractionInputs.current.workspaceController;
    const article = controller.workspaceSurfaceRef.current?.querySelector<HTMLElement>(
      `article.sheet-frame[data-sheet-id="${CSS.escape(operation.targetId)}"]`);
    if (article?.dataset.presented === 'true') paintSheetFramePresentation(article, sample, controller.viewport);
  };
  const abortExtractionPresentation = () => {
    const owner = extractionOwner.current;
    if (owner && extractionMotion.current) paintExtraction(owner, owner.sample);
    extractionMotion.current = undefined;
    extractionSample.current = undefined;
    if (owner && extractionSelectionOwner.current?.token === owner.token && !extractionSelectionOwner.current.presented) clearExtractionSelection();
    extractionOwner.current = null;
    extractionGuard.current = null;
    if (extractionAnimation.current !== undefined) cancelAnimationFrame(extractionAnimation.current);
    extractionAnimation.current = undefined;
    extractionLease.current?.cancel();
    extractionLease.current = null;
    setExtractionPresentation(null);
  };
  const extractionValid = (operation: NonNullable<typeof extractionPresentation>) => {
    const inputs = extractionInputs.current;
    const guard = extractionGuard.current;
    const source = findSheetById(inputs.workbook, operation.sourceId);
    const target = findSheetById(inputs.workbook, operation.targetId);
    return extractionOwner.current === operation && operation.accepted && guard && source && target && guard.targetFrame
      && JSON.stringify({ position: source.frame.position, size: source.frame.size, visualScale: source.frame.visualScale }) === guard.sourceFrame
      && JSON.stringify(frameProjection(target)) === guard.targetFrame
      && ((extractionLease.current && !guard.settling) || JSON.stringify(inputs.workspaceController.viewport) === guard.viewport
        || JSON.stringify(inputs.workspaceController.workspaceSurfaceSize) !== guard.size)
      && (extractionLease.current ? extractionLease.current.owned() : inputs.maximise.currentState().identity === guard.identity
        || (operation.maximised && inputs.maximise.currentState().sheetId === operation.sourceId
          && ['maximised', 'entering'].includes(inputs.maximise.currentState().mode)
          && JSON.stringify(inputs.workspaceController.workspaceSurfaceSize) !== guard.size));
  };
  extractionExit.current = (token, result) => {
    const operation = extractionOwner.current;
    if (!operation || operation.token !== token) return;
    if (result === 'aborted') { abortExtractionPresentation(); return; }
    if (!extractionValid(operation)) { abortExtractionPresentation(); return; }
    const settle = () => {
      if (extractionOwner.current !== operation) return;
      const inputs = extractionInputs.current;
      const target = findSheetById(inputs.workbook, operation.targetId);
      if (!target || !extractionValid(operation)) { abortExtractionPresentation(); return; }
      const end = canvasPresentation(frameProjection(target), inputs.workspaceController.viewport);
      if (extractionGuard.current) {
        extractionGuard.current.settling = true;
        extractionGuard.current.viewport = JSON.stringify(inputs.workspaceController.viewport);
      }
      if (result === 'empty' || inputs.reducedMotion) { completeExtractionSelection.current(token); abortExtractionPresentation(); return; }
      extractionMotion.current = presentationMotion(operation.sample, end, performance.now(), 240);
      const tick = (now: number) => {
        if (extractionOwner.current !== operation) return;
        if (!extractionValid(operation)) { abortExtractionPresentation(); return; }
        const inputs = extractionInputs.current;
        let motion = extractionMotion.current!;
        const destination = canvasPresentation(frameProjection(findSheetById(inputs.workbook, operation.targetId)!), inputs.workspaceController.viewport);
        const sample = motion.sample(now);
        // Keep the displayed frame continuous if a valid geometry replan occurs.
        if (JSON.stringify(destination) !== JSON.stringify(motion.to)) {
          motion = presentationMotion(sample.presentation, destination, now, motion.duration, sample);
          extractionMotion.current = motion;
        }
        if (inputs.reducedMotion || now >= motion.start + motion.duration) {
          completeExtractionSelection.current(token);
          abortExtractionPresentation();
          return;
        }
        extractionSample.current = sample.presentation;
        paintExtraction(operation, sample.presentation);
        extractionAnimation.current = requestAnimationFrame(tick);
      };
      extractionAnimation.current = requestAnimationFrame(tick);
    };
    if (!operation.maximised) { settle(); return; }
    const lease = extractionInputs.current.maximise.ownedCanvasRestore();
    extractionLease.current = lease;
    void lease.completion.then((outcome) => {
      if (extractionOwner.current !== operation) return;
      if (outcome === 'settled' && extractionValid(operation)) extractionAnimation.current = requestAnimationFrame(settle);
      else abortExtractionPresentation();
    });
  };
  useLayoutEffect(() => {
    const operation = extractionOwner.current;
    const invalid = operation?.accepted && !extractionValid(operation);
    if (operation && invalid) {
      extractionHandoff.cancel(operation.token);
      abortExtractionPresentation();
    } else if (operation) {
      const guard = extractionGuard.current;
      if (guard) {
        const size = JSON.stringify(workspaceController.workspaceSurfaceSize);
        if (guard.size !== size) guard.viewport = JSON.stringify(workspaceController.viewport);
        guard.size = size;
        if (!extractionLease.current) guard.identity = maximise.currentState().identity;
      }
      if (extractionMotion.current && reducedMotion) {
        completeExtractionSelection.current(operation.token);
        abortExtractionPresentation();
      } else if (extractionSample.current) paintExtraction(operation, extractionSample.current);
    }
  });
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const owner = extractionSelectionOwner.current;
      if (!owner?.paletteClosed || !(event.target instanceof Element)) return;
      if (event.target === document.body || event.target === document.documentElement) return;
      const source = extractionOwner.current?.sourceId;
      const frame = event.target.closest<HTMLElement>('article.sheet-frame[data-sheet-id]');
      if (!source || frame?.dataset.sheetId !== source) clearExtractionSelection();
    };
    document.addEventListener('focusin', onFocus, true);
    return () => document.removeEventListener('focusin', onFocus, true);
  });
  useEffect(() => () => { if (extractionAnimation.current !== undefined) cancelAnimationFrame(extractionAnimation.current); extractionLease.current?.cancel(); extractionOwner.current = null; }, []);
  const modeActive = maximise.state.mode !== 'canvas';
  const { closeSheetMenu } = workspaceController;
  useLayoutEffect(closeSheetMenu, [closeSheetMenu, maximise.state.mode, maximise.state.sheetId]);
  useEffect(() => setMaximiseActive(modeActive), [modeActive]);
  // Publish in the commit that changes ownership so a creation result that
  // resolves later cannot select against a superseded presentation.
  useLayoutEffect(() => {
    onPresentationChange?.({ canvas: maximise.state.mode === 'canvas', generation: maximise.state.identity });
  }, [maximise.state.identity, maximise.state.mode, onPresentationChange]);
  const createSheet = useSheetCreationRoute({
    ensureCanvas: maximise.ensureCanvas,
    openCreationDialog: workspaceController.createSheetAtViewportCenter,
    presentationActive: modeActive,
  });
  const zoomMaximised = useRef(maximise.zoom);
  const startMaximisedZoomGesture = useRef(maximise.startZoomGesture);
  startMaximisedZoomGesture.current = maximise.startZoomGesture;
  const zoomMaximisedView = (factor: number) => { cancelNavigationBeforeUserMovement.current(); maximise.zoom(factor); };
  zoomMaximised.current = zoomMaximisedView;
  useEffect(() => {
    const surface = workspaceController.workspaceSurfaceRef.current;
    if (!surface || !modeActive || !interactionsEnabled) return;
    const wheel = (event: WheelEvent) => wheelWorkspaceZoom(event, surface, (factor) => zoomMaximised.current(factor));
    const pinch = pinchWorkspaceZoom(surface, () => {
      cancelNavigationBeforeUserMovement.current();
      return startMaximisedZoomGesture.current();
    });
    const gesture = pinch.handle;
    const cancelPinch = () => pinch.cancel();
    const visibility = () => { if (document.hidden) cancelPinch(); };
    const keyDown = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && pinch.active() && matchesShortcut(event, 'cancel')) {
        consumeGesture(event);
        pinch.cancel();
      }
    };
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('blur', cancelPinch);
    document.addEventListener('visibilitychange', visibility);
    const portalWheel = (event: WheelEvent) => { if (isOwnedPortalTarget(event.target, surface)) wheel(event); };
    const portalGesture = (event: Event) => { if (isOwnedPortalTarget(event.target, surface)) gesture(event); };
    surface.addEventListener('wheel', wheel, { capture: true, passive: false });
    document.addEventListener('wheel', portalWheel, { capture: true, passive: false });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      surface.addEventListener(type, gesture, { capture: true, passive: false });
      document.addEventListener(type, portalGesture, { capture: true, passive: false });
    }
    return () => {
      window.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('blur', cancelPinch);
      document.removeEventListener('visibilitychange', visibility);
      pinch.cancel();
      surface.removeEventListener('wheel', wheel, true);
      document.removeEventListener('wheel', portalWheel, true);
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
        surface.removeEventListener(type, gesture, true);
        document.removeEventListener(type, portalGesture, true);
      }
    };
  }, [modeActive, interactionsEnabled, workspaceController.workspaceSurfaceRef]);
  const displayedFrames = useRef(new Map<string, ReturnType<typeof frameProjection>>());
  function liveFrame(id: string, fallback: ReturnType<typeof frameProjection>) {
    const article = workspaceController.workspaceSurfaceRef.current?.querySelector<HTMLElement>(`article.sheet-frame[data-sheet-id="${CSS.escape(id)}"]`);
    if (!article) return fallback;
    const { positionX, positionY, frameWidth, frameHeight } = article.dataset;
    const values = [positionX, positionY, frameWidth, frameHeight].map(Number);
    if ([positionX, positionY, frameWidth, frameHeight].some((value) => value === undefined) || values.some((value) => !Number.isFinite(value))) return fallback;
    return { ...fallback, position: { x: values[0], y: values[1] }, size: { width: values[2], height: values[3] } };
  }
  const transportInputs = useRef({ maximise, workspaceController, workbook });
  transportInputs.current = { maximise, workspaceController, workbook };
  const transport = useMemo(() => createNavigationTransport({
    currentState: () => transportInputs.current.maximise.currentState(),
    ensureCanvas: () => transportInputs.current.maximise.ensureCanvas(),
    ensureMaximised: (id) => transportInputs.current.maximise.ensureMaximised(id),
    enter: (id, saved, displayed, programmatic) => transportInputs.current.maximise.enter(id, saved, displayed, programmatic),
    claimPresentation: () => transportInputs.current.maximise.claimPresentation(),
  }, {
    prepareViewportRetarget: () => transportInputs.current.workspaceController.prepareViewportRetarget(),
    navigateToTarget: (target, options) => transportInputs.current.workspaceController.navigateToTarget(target, options),
    restoreViewport: (viewport, settled, cancelled) => transportInputs.current.workspaceController.restoreViewport(viewport, settled, cancelled),
  }, (id) => Boolean(findSheetById(transportInputs.current.workbook, id)), (id) => {
    const sheet = findSheetById(transportInputs.current.workbook, id);
    if (!sheet) return undefined;
    const saved = frameProjection(sheet);
    return { saved, displayed: displayedFrames.current.get(id) ?? saved };
  }), []);
  useEffect(() => { transport.activate(); return () => transport.deactivate(); }, [transport]);
  useEffect(() => transport.reconcile(), [transport, workbook]);
  const restoreIntent = useRef<(() => boolean) | null>(null);
  const [focusedRestore, setFocusedRestore] = useState(false);
  function clearRestoreIntent() {
    restoreIntent.current = null;
    setFocusedRestore(false);
  }
  function focusMaximise() {
    if (maximise.currentState().mode === 'canvas') { cancelNavigationBeforeUserMovement.current(); return; }
    const ownsPresentation = maximise.adoptPresentation();
    const navigationGeneration = navigationHistory.ownershipGeneration();
    cancelNavigationBeforeUserMovement.current();
    if (!document.activeElement?.hasAttribute('data-workspace-presentation-action')) return;
    restoreIntent.current = () => ownsPresentation() && navigationHistory.ownershipGeneration() === navigationGeneration;
    setFocusedRestore(true);
  }
  function activateMaximise() {
    const intent = restoreIntent.current;
    if (!intent) { toggleMaximise(); return; }
    clearRestoreIntent();
    if (!intent()) return;
    void maximise.restoreToCanvas();
    cancelNavigationBeforeUserMovement.current();
  }
  function toggleMaximise() {
    if (modeActive) void maximise.restoreToCanvas();
    cancelNavigationBeforeUserMovement.current();
    if (!modeActive && selectedSheet) {
      const saved = frameProjection(selectedSheet);
      const displayed = liveFrame(selectedSheet.id, displayedFrames.current.get(selectedSheet.id) ?? saved);
      cancelSheetFrameScale();
      maximise.enter(selectedSheet.id, saved, displayed);
    }
  }
  const navigationKeyboardEnabled = interactionsEnabled && !workspaceController.pendingSheetMenu;
  const { acknowledgeGridRestore, cancelNavigationRestore, history: navigationHistory, historyRestoreForSheet, navigationRestoreForSheet, navigationRequestForSheet, ownsGridRestore, pendingNavigationSheetId, registerScrollContainer, recordUserGridMovement, startContentNavigation, startExplicitNavigation, startExplicitSheetNavigation } = useWorkspaceNavigationHistory({
    onHistoryTraversal: () => clearNavigationHighlight(),
    onRestoreSelection, onUnavailableTarget: () => setNavigationFeedback('The saved navigation target is no longer available.'), restoreViewport: workspaceController.restoreViewport,
    restoreDestination: (id, viewport, onSettled, onFailure) => transport.restore(id, viewport, { onSettled, onFailure }),
    stageDestination: transport.stageDestination, prepareViewportRetarget: workspaceController.prepareViewportRetarget,
    targetAvailable: (target) => {
      const sheet = findSheetById(workbook, target.kind === 'range' ? target.sheetId : target.target.sheetId);
      return Boolean(sheet && (target.kind === 'range' ? addressRangeOf(sheet.content, target.range)
        : target.target.cell && cellAddressOf(sheet.content, target.target.cell)));
    },
    selection: selectionRange, viewport: workspaceController.viewport,
  });
  const beginGridSelectionNavigation = (gesture?: SelectionGesture) => {
    const displayed = gesture?.start ? displayedWorkspaceViewport(workspaceController.workspacePlaneRef.current) : undefined;
    cancelNavigationBeforeUserMovement.current();
    if (gesture?.start) navigationHistory.beginSelectionMovement('click', gesture.owner, displayed);
  };
  const beginGridNavigationStroke = () => {
    const displayed = displayedWorkspaceViewport(workspaceController.workspacePlaneRef.current);
    cancelNavigationBeforeUserMovement.current();
    navigationHistory.beginSelectionMovement('stroke', undefined, displayed);
  };
  const contentReveal = useOwnedHistoryReveal({
    feedback: contentHistoryFeedback, editing: editingCell !== null, sheets, creatingAxes,
    controller: workspaceController, stageDestination: transport.stageDestination,
    acquire: startContentNavigation,
    reveal: ({ sheetId, target, outsideViewport }, callbacks, resolveDestination) => transport.content(sheetId, target, outsideViewport, callbacks, resolveDestination && (() => {
      const latest = resolveDestination();
      return latest ? { target: latest.target } : undefined;
    })),
    onPresentedCell: ({ sheetId, rowId, columnId }) => {
      const target = { sheetId, cell: { rowId, columnId } };
      onSelectCell(target);
      onFocusSelection(target);
    },
  });
  const historyFeedbackBySheet = useMemo(() => new Map(contentHistoryFeedback?.affected.sheetIds.map((id) =>
    [id, historyFeedbackForSheet(contentHistoryFeedback, id)]) ?? []), [contentHistoryFeedback]);
  const historyRevealBySheet = useMemo(() => new Map(contentReveal.feedback ? Object.values(workbook.documents).map((sheet) =>
    [sheet.id, historyRevealCellKey(contentReveal.feedback!, sheet)]) : []), [contentReveal.feedback, workbook.documents]);
  cancelNavigationBeforeUserMovement.current = () => {
    clearExtractionSelection();
    const operation = extractionOwner.current;
    if (operation) { extractionHandoff.cancel(operation.token); abortExtractionPresentation(); }
    if (restoreIntent.current) restoreIntent.current = () => false;
    cancelNavigationRestore();
    transport.cancel();
  };
  useLayoutEffect(() => { if (sheetDialogOpen) cancelNavigationBeforeUserMovement.current(); }, [sheetDialogOpen]);
  const pendingNavigation = useRef(false);
  pendingNavigation.current = Boolean(pendingNavigationSheetId) || contentReveal.pending;
  useEffect(() => {
    const retireOnExternalFocus = (event: FocusEvent) => {
      if (!transport.activeDestination() && !pendingNavigation.current) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // This control has already adopted presentation and retired navigation in onFocus.
      if (target.hasAttribute('data-workspace-presentation-action')) return;
      if (target.closest('[data-navigation-intent]')) return;
      if (target.closest('[data-workspace-sheet-frame]') && !target.closest('input, textarea, select, [contenteditable="true"], [data-workspace-sheet-editor]')) return;
      cancelNavigationBeforeUserMovement.current();
    };
    document.addEventListener('focusin', retireOnExternalFocus);
    return () => document.removeEventListener('focusin', retireOnExternalFocus);
  }, [transport]);
  const lastViewport = useRef(workspaceController.viewport);
  useEffect(() => {
    if (lastViewport.current !== workspaceController.viewport) {
      lastViewport.current = workspaceController.viewport;
      // Viewport effects do not establish movement provenance. A restored or
      // animated viewport may commit after its restore transaction completes;
      // only the controller can identify a gesture that should enter history.
      if (workspaceController.consumeViewportMovementIsUser()) navigationHistory.recordUserMovement();
    }
  }, [navigationHistory, workspaceController]);
  const {
    clearNavigationHighlight,
    navigateReference,
    navigateTarget,
    navigationHighlight,
    navigationHighlightIdentity,
    navigationMotion,
  } = useReferenceNavigation({
    navigateToTarget: workspaceController.navigateToTarget,
    navigateDestination: (id, target, options, resolveTarget) => transport.target(id, target, options, { onSettled: options.onSettled ?? (() => {}), onFailure: options.onFailure ?? (() => {}) }, resolveTarget),
    onSelectReferenceTarget,
    onExplicitNavigation: navigationHistory.explicitNavigation,
    startNavigation: startExplicitNavigation,
    workbook,
  });
  const closeCommandPalette = useCallback((restoreInvoker = true) => {
    setCommandPaletteOpen(false);
    setPaletteChoices(null);
    setRowPickerOpen(false);
    if (restoreInvoker) queueMicrotask(() => {
      if (paletteInvoker.current?.isConnected) paletteInvoker.current.focus();
      else onRestoreGridFocus();
    });
  }, [onRestoreGridFocus]);
  const navigateCellTarget = useCallback((target: CellTarget) => {
    const sheet = findSheetById(workbook, target.sheetId);
    if (!sheet || !navigateTarget({ kind: 'cell', target }, sheet)) setNavigationFeedback('The navigation target is no longer available.');
  }, [navigateTarget, workbook]);
  const navigateEmptySheet = useCallback((sheet: SheetDocument) => {
    startExplicitSheetNavigation(sheet.id, onClearSelection, (onSettled, onFailure) => transport.target(sheet.id, workspaceRectForFrame(sheet.frame), {
      naturalScale: clampWorkspaceZoom(1 / sheet.frame.visualScale),
    }, { onSettled, onFailure }, () => {
      const current = findSheetById(transportInputs.current.workbook, sheet.id);
      if (!current) return undefined;
      return { target: workspaceRectForFrame(current.frame), options: { naturalScale: clampWorkspaceZoom(1 / current.frame.visualScale) } };
    }));
  }, [onClearSelection, startExplicitSheetNavigation, transport]);
  const openChoices = useCallback((choices: NavigationCommand[]) => {
    setRowPickerOpen(false);
    setPaletteChoices(choices);
    setPaletteView((view) => view + 1);
    setCommandPaletteOpen(true);
  }, []);
  const propertyForActiveCell = useCallback(() => {
    if (!activeCell || !selectedSheet?.modelId) return undefined;
    const model = workbook.dataModels?.[selectedSheet.modelId];
    return model?.columns.find((property) => selectedSheet.modelColumnBindings?.[property.id] === activeCell.cell.columnId);
  }, [activeCell, selectedSheet, workbook.dataModels]);
  const propertyForReference = useCallback((reference: NonNullable<typeof formulaInspection>['references'][number]) => {
    const identity = reference.target.kind === 'cell' ? reference.target.identity : reference.target.range?.start;
    const sheet = findSheetById(workbook, reference.target.sheetId);
    if (!identity || !sheet?.modelId) return undefined;
    const property = workbook.dataModels?.[sheet.modelId]?.columns
      .find((column) => sheet.modelColumnBindings?.[column.id] === identity.columnId);
    return property ? { modelId: sheet.modelId, propertyId: property.id, name: property.name } : undefined;
  }, [workbook]);
  const propertyReferenceChoices = useCallback(() => {
    const caret = editingCell?.selection?.start;
    const references = formulaInspection?.references.filter((reference) => reference.navigable) ?? [];
    const atCaret = caret === undefined ? references : references.filter((reference) => caret >= reference.displaySpan.start && caret <= reference.displaySpan.end);
    const candidates = (atCaret.length ? atCaret : references).flatMap((reference) => {
      const property = propertyForReference(reference);
      return property ? [{ reference, property }] : [];
    });
    return [...new Map(candidates.map((candidate) => [`${candidate.property.modelId}:${candidate.property.propertyId}`, candidate])).values()];
  }, [editingCell, formulaInspection, propertyForReference]);
  const openPropertyDefinitionFor = useCallback((modelId: string, propertyId: string) => {
    const invoker = commandPaletteOpen ? paletteInvoker.current : propertyDefinitionInvoker.current;
    closeCommandPalette(false);
    onOpenDataModels?.(modelId, propertyId, () => {
      if (invoker?.isConnected) invoker.focus();
      else onRestoreGridFocus();
    });
  }, [closeCommandPalette, commandPaletteOpen, onOpenDataModels, onRestoreGridFocus]);
  const openPropertyDefinition = useCallback(() => {
    const property = propertyForActiveCell();
    if (property && selectedSheet?.modelId) { openPropertyDefinitionFor(selectedSheet.modelId, property.id); return; }
    const candidates = propertyReferenceChoices();
    if (candidates.length === 1) { openPropertyDefinitionFor(candidates[0]!.property.modelId, candidates[0]!.property.propertyId); return; }
    if (candidates.length > 1) {
      openChoices(candidates.map(({ property: candidate }) => ({
        id: `definition:${candidate.modelId}:${candidate.propertyId}`,
        label: `Go to property definition: ${candidate.name}`,
        group: 'Property references',
        run: () => openPropertyDefinitionFor(candidate.modelId, candidate.propertyId),
      })));
      return;
    }
    setNavigationFeedback('Select a named property or property reference first.');
  }, [openChoices, openPropertyDefinitionFor, propertyForActiveCell, propertyReferenceChoices, selectedSheet]);
  const usageChoices = useCallback((label: string, usages: UsageQueryResult) => {
    if (!usages.available) return [{ id: `${label}:unavailable`, label: 'Unavailable', group: label, unavailable: 'The selected target is unavailable.', run: () => {} }];
    const entries = (title: string, targets: readonly CellTarget[]) => targets.map((target) => {
      const sheet = findSheetById(workbook, target.sheetId);
      const column = sheet ? modelColumnPresentation(sheet, workbook.dataModels).columnLabels.get(target.cell.columnId) : undefined;
      const row = sheet ? sheet.content.rows.indexOf(target.cell.rowId) + 1 : 0;
      return {
      id: `${label}:${title}:${target.sheetId}:${target.cell.rowId}:${target.cell.columnId}`, group: `${label} — ${title}`, label: `${sheet?.name ?? 'Deleted sheet'}: ${column ?? 'Column'}${row > 0 ? `, row ${row}` : ''}`,
       run: () => { navigateCellTarget(target); closeCommandPalette(false); },
    }; });
    const choices = entries('Direct usages', usages.directUsages);
    return choices.length ? choices : [{ id: `${label}:empty`, label: 'No results', group: label, unavailable: 'No direct usages.', run: () => {} }];
  }, [closeCommandPalette, navigateCellTarget, workbook]);
  const openUsages = useCallback(() => {
    if (!activeCell) { setNavigationFeedback('Select a cell or named property first.'); return; }
    const property = propertyForActiveCell();
    const query = usageQueries(workbook);
    const cell = usageChoices('Cell usages', query.forCell(activeCell));
    const propertyChoices = property && selectedSheet?.modelId
      ? usageChoices(`Model property usages: ${property.name}`, query.forProperty({ modelId: selectedSheet.modelId, propertyId: property.id })) : [];
    openChoices([...cell, ...propertyChoices]);
  }, [activeCell, openChoices, propertyForActiveCell, selectedSheet, usageChoices, workbook]);
  const navigableReferencesForFollow = useCallback(() => {
    const caret = editingCell?.selection?.start;
    return navigableReferencesAtCaret(formulaInspection, caret);
  }, [editingCell, formulaInspection]);
  const openReferenceChoices = useCallback(() => {
    const choices = navigableReferencesForFollow();
    if (choices.length === 0) { setNavigationFeedback('No resolvable reference is available.'); return; }
    if (choices.length === 1) {
      if (navigateReference(choices[0]!) && commandPaletteOpen) closeCommandPalette(false);
      return;
    }
    openChoices(choices.map((reference, index) => ({ id: `reference:${index}`, label: `Follow reference: ${reference.text}`, run: () => { if (navigateReference(reference)) closeCommandPalette(false); } })));
  }, [closeCommandPalette, commandPaletteOpen, navigateReference, navigableReferencesForFollow, openChoices]);
  const openSheetChoices = useCallback(() => {
    openChoices(sheets.map((sheet) => {
      const first = cellIdentityAt(sheet.content, { columnIndex: 0, rowIndex: 0 });
      return {
        id: `sheet:${sheet.id}`,
        group: 'Sheets',
        label: sheet.name,
        run: () => {
          const remembered = sheetSelectionTarget(sheet.id);
          if (remembered) navigateCellTarget(remembered);
          else if (first) navigateCellTarget({ sheetId: sheet.id, cell: first });
          else navigateEmptySheet(sheet);
          closeCommandPalette(false);
        },
      };
    }));
  }, [closeCommandPalette, navigateCellTarget, navigateEmptySheet, sheetSelectionTarget, openChoices, sheets]);
  const openColumnChoices = useCallback(() => {
    if (!selectedSheet || selectedSheet.content.columns.length === 0) return;
    const labels = modelColumnPresentation(selectedSheet, workbook.dataModels).columnLabels;
    openChoices(selectedSheet.content.columns.map((columnId, index) => ({
      id: `column:${columnId}`,
      label: labels.get(columnId) ?? columnIndexToLabel(index),
      group: 'Columns',
      run: () => {
        const rowId = activeCell && selectedSheet.content.rows.includes(activeCell.cell.rowId) ? activeCell.cell.rowId : selectedSheet.content.rows[0];
        if (columnId && rowId) { navigateCellTarget({ sheetId: selectedSheet.id, cell: { rowId, columnId } }); closeCommandPalette(false); }
      },
    })));
  }, [activeCell, closeCommandPalette, navigateCellTarget, openChoices, selectedSheet, workbook.dataModels]);
  const paletteCommands = useMemo<NavigationCommand[]>(() => {
    const result: NavigationCommand[] = [];
    result.unshift({ id: 'errors', label: 'Toggle error list', shortcut: shortcutLabel('errors'), keyboardContext: ['navigation', 'no-editing'], run: () => { closeCommandPalette(false); toggleErrors(); } });
    result.unshift({ id: 'row', label: 'Go to row…', shortcut: shortcutLabel('row'), keyboardContext: ['navigation'], unavailable: selectedSheet?.content.rows.length ? undefined : 'No current sheet rows', run: () => {
      setPaletteChoices(null);
      setRowPickerOpen(true);
      setPaletteView((view) => view + 1);
      setCommandPaletteOpen(true);
    } });
    result.unshift({ id: 'column', label: 'Go to column…', shortcut: shortcutLabel('column'), keyboardContext: ['navigation'], unavailable: selectedSheet?.content.columns.length && selectedSheet.content.rows.length ? undefined : 'No current sheet columns', run: openColumnChoices });
    result.unshift({ id: 'definition', label: 'Go to property definition', shortcut: shortcutLabel('definition'), keyboardContext: ['navigation'], unavailable: propertyForActiveCell() || propertyReferenceChoices().length ? undefined : 'Select a named property or property reference first', run: openPropertyDefinition });
    result.unshift({ id: 'sheet', label: 'Go to sheet…', shortcut: shortcutLabel('sheet'), keyboardContext: ['navigation'], unavailable: sheets.length ? undefined : 'No sheets available', run: openSheetChoices });
    result.unshift({ id: 'reference', label: 'Follow reference', shortcut: shortcutLabel('reference'), keyboardContext: ['navigation'], unavailable: navigableReferencesForFollow().length ? undefined : 'No resolvable reference', run: openReferenceChoices });
    result.unshift({ id: 'usages', label: 'Find usages', shortcut: shortcutLabel('usages'), keyboardContext: ['navigation'], unavailable: activeCell ? undefined : 'Select a cell first', run: openUsages });
    return result;
  }, [activeCell, closeCommandPalette, navigableReferencesForFollow, openColumnChoices, toggleErrors, openPropertyDefinition, openReferenceChoices, openSheetChoices, openUsages, propertyForActiveCell, propertyReferenceChoices, selectedSheet, sheets]);
  const {
    cancelSheetFrameDrag,
    cancelSheetFrameResize,
    cancelSheetFrameScale,
    frameLayoutPreview,
    frameScalePreview,
    handleSheetFrameDragMove,
    handleSheetFrameDragStart,
    handleSheetFrameResizeMove,
    handleSheetFrameResizeStart,
    interactionPinnedSheetId,
    stopSheetFrameDrag,
    stopSheetFrameResize,
  } = useSheetFrameInteractions({
    commands,
    interactionsEnabled: interactionsEnabled && !modeActive,
    viewportScale: workspaceController.viewport.scale,
    workbook,
  });
  const gridFocus = useGridFocusLease({
    activeCell, keyboardFocusRequest, onKeyboardFocusRequestCancelled,
    onKeyboardFocusRequestConsumed, onRestoreGridFocus,
    interactionPinnedSheetId: interactionPinnedSheetId ?? undefined, sheetIds: sheets.map((sheet) => sheet.id),
  });
  const { beginPendingGridFocus, gridFocusLease, handleDetailedBodyAvailable,
    handleDetailedFocusDisplaced, handleDetailedNativeFocus,
    handleDetailedNativeFocusReleased, handleKeyboardFocusRequestConsumed, ownsKeyboardFocusRequest, pinsFocusedFrame } = gridFocus;
  tryExtractionSelection.current = (token) => {
    const owner = extractionSelectionOwner.current;
    if (!owner || owner.token !== token || !owner.saved || !owner.presented) return;
    const owned = ownsExtractionSelection(owner);
    clearExtractionSelection();
    if (!owned || sheetDialogOpen || commandPaletteOpen
      || !commands.currentWorkbook().documents[owner.selection.anchor.sheetId]
      || JSON.stringify(frameProjection(commands.currentWorkbook().documents[owner.selection.anchor.sheetId]!)) !== owner.frame
      || JSON.stringify(workspaceController.workspaceSurfaceSize) !== owner.size
      || JSON.stringify(workspaceController.viewport) !== owner.viewport || maximise.currentState().identity !== owner.identity) return;
    if (onRestoreSelection(owner.selection)) beginPendingGridFocus(owner.selection.extent);
  };
  completeExtractionSelection.current = (token) => {
    const owner = extractionSelectionOwner.current;
    if (!owner || owner.token !== token) return;
    owner.presented = true;
    owner.viewport = JSON.stringify(extractionInputs.current.workspaceController.viewport);
    owner.identity = extractionInputs.current.maximise.currentState().identity;
    owner.size = JSON.stringify(extractionInputs.current.workspaceController.workspaceSurfaceSize);
    const target = extractionInputs.current.workbook.documents[owner.selection.anchor.sheetId];
    owner.frame = target && JSON.stringify(frameProjection(target));
    tryExtractionSelection.current(token);
  };
  useLayoutEffect(() => {
    const owner = extractionSelectionOwner.current;
    if (owner && !commandPaletteOpen) owner.paletteClosed = true;
    if (owner && (!ownsExtractionSelection(owner) || sheetDialogOpen
      || (owner.paletteClosed && commandPaletteOpen)
      || (owner.presented && (!workbook.documents[owner.selection.anchor.sheetId]
        || JSON.stringify(frameProjection(workbook.documents[owner.selection.anchor.sheetId]!)) !== owner.frame
        || JSON.stringify(workspaceController.workspaceSurfaceSize) !== owner.size
        || JSON.stringify(workspaceController.viewport) !== owner.viewport || maximise.currentState().identity !== owner.identity)))) clearExtractionSelection();
  });
  const projectedFrames = sheets.map((sheet) => {
    const frame = frameProjection(sheet);
    const layout = frameLayoutPreview?.sheetId === sheet.id
      ? { ...frame, position: frameLayoutPreview.position, size: frameLayoutPreview.size }
      : frame;
    return frameScalePreview?.sheetId === sheet.id
      ? { ...layout, position: frameScalePreview.position, visualScale: frameScalePreview.visualScale }
      : layout;
  });
  useLayoutEffect(() => {
    const size = workspaceController.workspaceSurfaceSize;
    const surface = workspaceController.workspaceSurfaceRef.current;
    if (startupFitDone.current || !size || size.width <= 0 || size.height <= 0 || !surface?.clientWidth || !surface.clientHeight) return;
    startupFitDone.current = true;
    if (projectedFrames.length) workspaceController.showAllSheets(projectedFrames, false);
  });
  const showAllSheetsUnavailable = modeActive ? 'Restore to workspace first' : !projectedFrames.length ? 'No sheets to show' : undefined;
  const showAllSheets = () => {
    if (!showAllSheetsUnavailable) workspaceController.showAllSheets(projectedFrames, true, () => [...displayedFrames.current.values()]);
  };
  const projectedFramesById = new Map(projectedFrames.map((frame) => [frame.id, frame]));
  const extractionSlots = extractionHandoff.handoff
    ? extractionStacking(projectedFrames, extractionHandoff.handoff.source.id)
    : undefined;
  const maximiseZIndex = maximise.state.sheetId ? 1 + Math.max(
    projectedFrames.reduce((top, frame) => Math.max(top, extractionSlots?.slots.get(frame.id) ?? frame.zIndex), 0),
    creatingFrames.reduce((top, frame) => Math.max(top, frame.zIndex), 0),
  ) : undefined;
  displayedFrames.current = projectedFramesById;
  const referenceSurfaceSize = useMemo(() => workspaceController.workspaceSurfaceSize ?? { width: 0, height: 0 }, [workspaceController.workspaceSurfaceSize]);
  const frameVisibilityOptions = {
    frames: projectedFrames,
    pins: {
      editingSheetId: editingCell?.target.sheetId,
      gridInteractionSheetIds,
      interactionSheetId: interactionPinnedSheetId,
      pendingFocusSheetId: pinsFocusedFrame(gridFocusLease) ? gridFocusLease?.sheetId : undefined,
      referenceSheetId: referenceSelection?.kind === 'cell' ? referenceSelection.target.sheetId : referenceSelection?.sheetId,
      historySheetIds: [pendingNavigationSheetId, contentReveal.pendingSheetId, selectionTransition?.from.sheetId, ...(contentHistoryFeedback?.affected.sheetIds ?? [])].filter((id): id is string => Boolean(id)),
    },
    surfaceSize: workspaceController.workspaceSurfaceSize,
  };
  const restorePeerIds = useRef<ReadonlySet<string>>(new Set());
  const mountedSheetIds = new Set(mountedWorkspaceFrameIds({ ...frameVisibilityOptions, viewport: workspaceController.displayedViewport }));
  if (maximise.state.mode === 'restoring') {
    for (const id of restorePeerIds.current) mountedSheetIds.add(id);
    for (const id of mountedWorkspaceFrameIds({ ...frameVisibilityOptions, viewport: workspaceController.viewport })) mountedSheetIds.add(id);
    restorePeerIds.current = new Set(mountedSheetIds);
  } else restorePeerIds.current = new Set(mountedSheetIds);
  if (extractionHandoff.handoff) {
    mountedSheetIds.add(extractionHandoff.handoff.source.id);
    mountedSheetIds.add(extractionHandoff.handoff.targetId);
  }
  if (extractionPresentation) { mountedSheetIds.add(extractionPresentation.sourceId); mountedSheetIds.add(extractionPresentation.targetId); }
  if (maximise.state.sheetId) mountedSheetIds.add(maximise.state.sheetId);
  panViewportNeedsRender.current = (viewport) => {
    const next = mountedWorkspaceFrameIds({ ...frameVisibilityOptions, viewport });
    return (maximise.state.mode !== 'restoring' && next.size !== mountedSheetIds.size)
      || [...next].some((id) => !mountedSheetIds.has(id));
  };
  const { referenceGridViewports, reportReferenceViewport, reportReferenceRenderingMode } = useReferenceViewports(
    maximise.state.mode !== 'canvas' || interactionPinnedSheetId !== null,
  );
  const contextualReferenceItems = useMemo(() => formulaInspection ? contextualReferences(formulaInspection.references).map((contextual) => ({
    contextual,
    geometry: projectReferenceGeometry({ reference: contextual.reference, workbook, frames: projectedFrames, gridViewports: referenceGridViewports, workspaceViewport: workspaceController.viewport, surfaceSize: referenceSurfaceSize }),
  })) : [], [formulaInspection, projectedFrames, referenceGridViewports, workbook, workspaceController.viewport, referenceSurfaceSize]);
  const formulaReferenceColors = useMemo(() => new Map(contextualReferenceItems.flatMap(({ contextual }) => (
    contextual.color ? [[contextual.reference.sourceSpan.start, contextual.color] as const] : []
  ))), [contextualReferenceItems]);
  const contextualSourceGeometry = useMemo(() => {
    if (!activeCell || !selectedSheet || !formulaInspection) return { kind: 'unavailable' as const, reason: 'broken' as const };
    const identity = cellIdentityAt(selectedSheet.content, cellKeyForTarget(selectedSheet, activeCell) ?? '');
    if (!identity) return { kind: 'unavailable' as const, reason: 'broken' as const };
    return projectReferenceGeometry({ reference: { kind: 'reference', text: '', sourceSpan: { start: 0, end: 0 }, displaySpan: { start: 0, end: 0 }, target: { kind: 'cell', sheetId: selectedSheet.id, identity }, broken: false, navigable: true }, workbook, frames: projectedFrames, gridViewports: referenceGridViewports, workspaceViewport: workspaceController.viewport, surfaceSize: referenceSurfaceSize });
  }, [activeCell, formulaInspection, projectedFrames, referenceGridViewports, referenceSurfaceSize, selectedSheet, workbook, workspaceController.viewport]);
  const handleGridPointerInteractionChange = useCallback((sheetId: string, active: boolean) => {
    if (active) cancelNavigationBeforeUserMovement.current();
    setGridInteractionSheetIds((current) => {
      if (current.has(sheetId) === active) return current;
      const next = new Set(current);
      if (active) next.add(sheetId);
      else next.delete(sheetId);
      return next;
    });
  }, []);
  function handleOpenRenameDialog(sheet: SheetDocument) {
    workspaceController.closeSheetMenu();
    onOpenRenameDialog(sheet);
  }
  const sheetMenu = workspaceController.pendingSheetMenu;
  const menuSheet = sheetMenu ? workbook.documents[sheetMenu.sheetId] : undefined;
  function copyGridSelection() {
    const selection = selectionRange ?? (activeCell
      ? { mode: 'cells' as const, anchor: activeCell, extent: activeCell }
      : undefined);
    if (!selection) return undefined;
    const hadPendingCut = clipboard.current.pendingCutSource !== undefined;
    const copied = clipboard.current.copy(workbook, selection);
    if (hadPendingCut && !clipboard.current.pendingCutSource) setClipboardRevision((revision) => revision + 1);
    return copied.ok ? copied.value : undefined;
  }
  function cutGridSelection() {
    const selection = selectionRange ?? (activeCell
      ? { mode: 'cells' as const, anchor: activeCell, extent: activeCell }
      : undefined);
    if (!selection) return undefined;
    const selected = findSheetById(workbook, selection.anchor.sheetId);
    if (!selected || !rectangularSelectionAddressRange(selected, selection)) return undefined;
    if (selectionIncludesCalculatedColumn(workbook, selection)) {
      cancelPendingCut();
      reportCellWriteFailure('calculated-cell-write');
      return undefined;
    }
    const cut = clipboard.current.cut(workbook, selection);
    if (cut.ok) setClipboardRevision((revision) => revision + 1);
    return cut.ok ? cut.value : undefined;
  }
  function cancelPendingCut(marker?: string) {
    clipboard.current.cancelCut(marker);
    setClipboardRevision((revision) => revision + 1);
  }
  function pasteGridSelection(clipboardData: { text: string; marker?: string }) {
    if (!activeCell) return;
    const destination = findSheetById(workbook, activeCell.sheetId);
    if (!destination) return;
    const range = selectionRange && rectangularSelectionAddressRange(destination, selectionRange);
    if (selectionRange && !range) return;
    const destinationKey = range ? cellKey(range.start) : cellKeyForTarget(destination, activeCell);
    if (!destinationKey) return;
    const hadPendingCut = clipboard.current.pendingCutSource !== undefined;
    const parsed = clipboard.current.parse(workbook, clipboardData);
    if (hadPendingCut && !clipboard.current.pendingCutSource) setClipboardRevision((revision) => revision + 1);
    if (parsed.ok && parsed.value.kind === 'cut') {
      const moved = commands.moveStoredCells(destination.id, destinationKey, parsed.value.source);
      if (!moved.ok) reportCellWriteFailure(moved.reason);
      if (moved.ok || moved.reason === 'stale-move-source' || moved.reason === 'invalid-move-source' || moved.reason === 'calculated-cell-write') cancelPendingCut();
    } else {
      const pasted = commands.pasteStoredCells(destination.id, destinationKey, parsed);
      if (!pasted.ok) reportCellWriteFailure(pasted.reason);
    }
  }
  function reportCellWriteFailure(reason: Parameters<typeof cellWriteFailureMessage>[0]) {
    const message = cellWriteFailureMessage(reason);
    if (message) setCalculatedCellFeedback(message);
  }

  function reportWriteOutcome(outcome: CellWriteResult | undefined) {
    // The editor already displays validation returned with the draft. Do not duplicate it as a clipboard error.
    if (outcome && !outcome.ok && !(outcome.reason === 'invalid-temporal-value' && outcome.message)) reportCellWriteFailure(outcome.reason);
  }
  const deleteSheet = (sheetId: string) => {
    if (editingCell?.target.sheetId === sheetId) onCancelEdit();
    return commands.deleteSheet(sheetId);
  };
  const bindingMounted = useRef(true);
  const bindingTokens = useRef(new Set<ReturnType<NonNullable<typeof selectionSettlement>['beginSelectionSettlement']>>());
  const bindingSettlement = useRef(selectionSettlement);
  bindingSettlement.current = selectionSettlement;
  useEffect(() => { const tokens = bindingTokens.current; bindingMounted.current = true; return () => {
    bindingMounted.current = false;
    tokens.forEach((token) => bindingSettlement.current?.cancelSelectionSettlement(token));
    tokens.clear();
  }; }, []);
  function bindingSubmission(submit: (publication?: (before: Workbook, after: Workbook) => void) => ReturnType<typeof commands.bindSheetToModel>) {
    const original = selectionSettlement?.queuedSelection();
    const token = selectionSettlement?.beginSelectionSettlement();
    if (token) bindingTokens.current.add(token);
    const retire = () => { if (token) { bindingTokens.current.delete(token); selectionSettlement?.cancelSelectionSettlement(token); } };
    const publication = token && selectionSettlement
      ? (before: Workbook, after: Workbook) => selectionSettlement.reconcileSelectionPublication(token, before, after) : undefined;
    let submission: ReturnType<typeof commands.bindSheetToModel>;
    try { submission = submit(publication); } catch (error) {
      retire();
      throw error;
    }
    if (!submission.result.ok) {
      retire();
      return submission;
    }
    const settle = (failed: boolean) => {
      if (token && selectionSettlement) {
        if (failed && bindingMounted.current && selectionSettlement.ownsSelectionSettlement(token)) onRestoreSelection(original ?? null);
        retire();
      }
    };
    return { ...submission, completion: submission.completion.then((result) => { settle(!result.ok); return result; }, (error) => { settle(true); throw error; }) };
  }
  const bindSheetToModel: typeof commands.bindSheetToModel = (sheetId, modelId) => bindingSubmission((publication) => commands.bindSheetToModel(sheetId, modelId, publication));
  const unbindSheetFromModel: typeof commands.unbindSheetFromModel = (sheetId) => bindingSubmission((publication) => commands.unbindSheetFromModel(sheetId, publication));
  const workspaceActions = useWorkspaceActionCommands({
    commands: { ...commands, bindSheetToModel, unbindSheetFromModel, shiftAxis: (sheetId, axis, ids, direction) => {
      const result = commands.shiftAxis(sheetId, axis, ids, direction);
      if (result.status === 'changed') setAxisShift({ sheetId, axis, ids });
      return result;
    } }, controller: workspaceController, sheet: selectedSheet, workbook, activeCell, selection: selectionRange,
    selectionSettlement, restoreSelection: onRestoreSelection,
    maximise: { active: modeActive, toggle: toggleMaximise, zoom: zoomMaximisedView },
    workspaceView: { hasSheets: projectedFrames.length > 0, showAllSheets, showAllSheetsUnavailable,
      minimapVisible, toggleMinimap: () => setMinimapVisible((visible) => !visible) },
    extraction: {
      managesOwnership: true,
      request: (sheet, selection) => {
        cancelNavigationBeforeUserMovement.current();
        const viewport = referenceGridViewports[sheet.id];
        const body = workspaceController.workspaceSurfaceRef.current?.querySelector<HTMLElement>(
          `[data-workspace-sheet-frame][data-sheet-id="${CSS.escape(sheet.id)}"] .sheet-frame-body`,
        );
        const scroll = { x: body?.scrollLeft ?? viewport?.scrollLeft ?? 0, y: body?.scrollTop ?? viewport?.scrollTop ?? 0 };
        const request = extractionRequest(workbook, sheet, selection, scroll, projectedFramesById.get(sheet.id)?.position);
        const range = rectangularSelectionAddressRange(sheet, selection);
        const surface = workspaceController.workspaceSurfaceRef.current;
        const sourceFrame = projectedFramesById.get(sheet.id) ?? frameProjection(sheet);
        const presentedNow = maximise.currentState().sheetId === sheet.id ? maximise.currentPresentation() : undefined;
        const presented = presentedNow ?? canvasPresentation(sourceFrame, displayedWorkspaceViewport(workspaceController.workspacePlaneRef.current, true) ?? workspaceController.displayedViewport);
        const bodyBounds = body?.getBoundingClientRect(), surfaceBounds = surface?.getBoundingClientRect();
        const displayed = bodyBounds && surfaceBounds && bodyBounds.width > 0 && bodyBounds.height > 0
          ? { ...presented, body: { left: bodyBounds.left - surfaceBounds.left, top: bodyBounds.top - surfaceBounds.top, width: bodyBounds.width, height: bodyBounds.height } }
          : presented;
        const maximised = maximise.currentState().mode !== 'canvas' && maximise.currentState().sheetId === sheet.id;
        const finalViewport = maximised && workspaceController.workspaceSurfaceSize
          ? restoredViewport(frameProjection(sheet), workspaceController.workspaceSurfaceSize) : workspaceController.viewport;
        if (request && range) {
          request.frame.position = displayedExtractionFramePosition(sheet, range.start, scroll, displayed, finalViewport, request.frame.size);
          extractionFormulaSnapshot.current = formulaResults;
          const token = extractionHandoff.begin(sheet, request.targetSheetId);
          const mapped = mappedExtractionSelection(sheet, selection, request);
          clearExtractionSelection();
          extractionSelectionOwner.current = mapped ? { token, lease: selectionSettlement?.beginSelectionSettlement(), selection: mapped, revision: interactionRevision?.() ?? 0, saved: false, presented: false, paletteClosed: !commandPaletteOpen } : null;
          if (clipboard.current.pendingCutSource) extractionCuts.current.set(request, clipboard.current.pendingCutSource);
          const operation = { token, sourceId: sheet.id, targetId: request.targetSheetId, sample: extractionOverlayPresentation(sheet, range.start, scroll, displayed, request.frame.size), maximised, accepted: false };
          extractionOwner.current = operation;
          extractionGuard.current = { sourceFrame: JSON.stringify({ position: sheet.frame.position, size: sheet.frame.size, visualScale: sheet.frame.visualScale }), size: JSON.stringify(workspaceController.workspaceSurfaceSize), viewport: JSON.stringify(workspaceController.viewport), identity: maximise.currentState().identity, settling: false };
          setExtractionPresentation(operation);
          extractionScroll.current = { token, position: { left: body?.scrollLeft ?? viewport?.scrollLeft ?? 0, top: body?.scrollTop ?? viewport?.scrollTop ?? 0 } };
          extractionRange.current = range ? { token, range } : null;
          extractionTokens.current.set(request, token);
        }
        return request;
      },
      publication: (request, before, after) => {
        const owner = extractionSelectionOwner.current;
        if (owner && owner.token === extractionTokens.current.get(request) && owner.lease) selectionSettlement?.reconcileSelectionPublication(owner.lease, before, after);
      },
      onAccepted: (request, target) => {
        const token = extractionTokens.current.get(request);
        if (token !== undefined) {
          if (extractionOwner.current?.token === token && extractionGuard.current) {
            extractionGuard.current.targetFrame = JSON.stringify(frameProjection(target));
            extractionOwner.current.accepted = true;
          }
          extractionHandoff.accepted(token);
        }
      },
      onFailure: (request) => {
        const token = request && extractionTokens.current.get(request);
        if (token !== undefined) {
          const owner = extractionSelectionOwner.current;
          const inputs = extractionInputs.current;
          if (owner?.token === token && ownsExtractionSelection(owner) && !inputs.sheetDialogOpen && !inputs.commandPaletteOpen
            && commands.currentWorkbook().documents[request!.sourceSheetId]) inputs.onRestoreGridFocus();
          if (extractionSelectionOwner.current?.token === token) clearExtractionSelection();
          extractionHandoff.cancel(token);
          if (extractionOwner.current?.token === token) abortExtractionPresentation();
        }
      },
      onSuccess: (request) => {
        const cut = extractionCuts.current.get(request);
        if (cut && clipboard.current.pendingCutSource === cut) cancelPendingCut();
        const token = extractionTokens.current.get(request);
        if (token === undefined || extractionSelectionOwner.current?.token !== token) return;
        extractionSelectionOwner.current.saved = true;
        tryExtractionSelection.current(token);
      },
    },
    onCreateSheet: createSheet,
    formatting: formattingProjection, referencesVisible: referenceLinksVisible, canUndo, canRedo, canRetryFailedSaves,
    navigation: navigationHistory, closePalette: closeCommandPalette,
    openPanel: () => { setPaletteChoices(null); setRowPickerOpen(false); setPaletteView((view) => view + 1); setCommandPaletteOpen(true); },
    onOpenDataModels, onOpenFunctions, onLoadDemoWorkbook, onSortSheet: openSort, onRename: handleOpenRenameDialog,
    onDelete: (sheet) => deleteSheet(sheet.id),
    onEdit: onStartEdit,
    onSelectAxis: (axis, target) => onSelectAxis(axis, target, false),
    onRowDeleted: (sheet, target) => {
      const index = sheet.content.rows.indexOf(target.cell.rowId);
      const live = commands.currentWorkbook().documents[sheet.id];
      if (!live) return;
      const remaining = live.content.rows;
      const rowId = remaining[Math.min(index, remaining.length - 1)];
      const columnId = live.content.columns.includes(target.cell.columnId) ? target.cell.columnId : live.content.columns[0];
      if (rowId && columnId) {
        const next = { sheetId: sheet.id, cell: { columnId, rowId } };
        onSelectCell(next);
        onFocusSelection(next);
      } else {
        onClearSelection();
        const revision = interactionRevision?.();
        requestAnimationFrame(() => {
          if (!bindingMounted.current || (interactionRevision && interactionRevision() !== revision) || extractionInputs.current.sheetDialogOpen || extractionInputs.current.commandPaletteOpen) return;
          const frame = document.querySelector<HTMLElement>(`[data-workspace-sheet-frame][data-sheet-id="${CSS.escape(sheet.id)}"]`);
          (frame?.querySelector<HTMLElement>('.model-entry-cell') ?? frame?.querySelector<HTMLElement>('.sheet-grid'))?.focus();
        });
      }
    },
    onColumnDeleted: (sheet, target) => {
      const index = sheet.content.columns.indexOf(target.cell.columnId);
      const live = commands.currentWorkbook().documents[sheet.id];
      if (!live) return;
      const remaining = live.content.columns;
      const columnId = remaining[Math.min(index, remaining.length - 1)];
      const rowId = live.content.rows.includes(target.cell.rowId) ? target.cell.rowId : live.content.rows[0];
      if (columnId && rowId) {
        const next = { sheetId: sheet.id, cell: { columnId, rowId } };
        onSelectCell(next);
        onFocusSelection(next);
      } else {
        onClearSelection();
        const revision = interactionRevision?.();
        requestAnimationFrame(() => {
          if (!bindingMounted.current || (interactionRevision && interactionRevision() !== revision) || extractionInputs.current.sheetDialogOpen || extractionInputs.current.commandPaletteOpen) return;
          document.querySelector<HTMLElement>(`[data-workspace-sheet-frame][data-sheet-id="${CSS.escape(sheet.id)}"] .sheet-grid`)?.focus();
        });
      }
    },
    onSelectAll: (sheet) => {
      const first = cellIdentityAt(sheet.content, { rowIndex: 0, columnIndex: 0 });
      const last = cellIdentityAt(sheet.content, { rowIndex: sheet.content.rows.length - 1, columnIndex: sheet.content.columns.length - 1 });
      if (first && last) { onSelectCell({ sheetId: sheet.id, cell: first }); onExtendSelection({ sheetId: sheet.id, cell: last }); }
    },
    onToggleReferences: () => setReferenceLinksVisible((visible) => !visible), onFeedback: setNavigationFeedback,
    onCopy: copyGridSelection, onCut: cutGridSelection, onPaste: pasteGridSelection, onCancelCut: cancelPendingCut,
    hasPendingCut: clipboard.current.pendingCutSource !== undefined,
  });
  const commandPaletteCommand: NavigationCommand = { id: 'command-palette', label: 'Command palette', group: 'Workspace', keyboardContext: ['navigation'], run: () => { setCommandPaletteOpen(true); } };
  const keyboardCommands = [commandPaletteCommand, ...paletteCommands, ...workspaceActions.commands];
  keyboardCommandsRef.current = keyboardCommands;
  const allPaletteCommands = [...paletteCommands.map((command) => ({ ...command, group: 'Navigation' })), ...workspaceActions.commands]
    .sort((left, right) => left.group === right.group ? 0 : left.group === 'Navigation' ? -1 : right.group === 'Navigation' ? 1 : (left.group ?? '').localeCompare(right.group ?? ''));
  useEffect(() => {
    function handleKeydown(event: KeyboardEvent) {
      if (event.defaultPrevented || !interactionsEnabled) return;
      const target = eventTargetElement(event.target);
      if (isNativeContentTarget(target)) return;
      const surface = workspaceController.workspaceSurfaceRef.current;
      if (target && surface && isOwnedPortalTarget(target, surface)) return;
      const eligible = keyboardCommandsRef.current.filter((command) => (command.keyboardContext ?? []).every((context) => {
        switch (context) {
          case 'navigation': return navigationKeyboardEnabled;
          case 'no-editing': return editingCell === null;
          case 'grid-cells': return !!target?.closest('[data-cell-key][data-active-cell="true"]');
          case 'native-clipboard': return editingCell === null && !matchesNativeClipboard(event, command.id);
          case 'formatting': return true;
          case 'grid-focus': return true;
          case 'native-grid': return gridFocusLease?.phase === 'native-owned' && gridFocusLease.sheetId === activeCell?.sheetId
            && target === document.activeElement && !!target?.closest('[data-cell-key][data-active-cell="true"]');
        }
      }));
      const dispatched = eligible.find((command) => !command.unavailable && matchesShortcut(event, command.id));
      if (dispatched && target instanceof HTMLElement) {
        paletteInvoker.current = target;
        propertyDefinitionInvoker.current = target;
      }
      const restoreGridFocus = dispatched?.keyboardContext?.includes('grid-focus') ?? false;
      if (dispatchShortcut(event, eligible, restoreGridFocus || dispatched?.keyboardContext?.includes('native-grid') ? { restoreFocus: false } : undefined)) {
        event.preventDefault();
        if (restoreGridFocus) onRestoreGridFocus();
        return;
      }
      if (eligible.some((command) => command.keyboardContext?.includes('formatting') && matchesShortcut(event, command.id))) event.preventDefault();
    }
    function handleGridTypingShortcut(event: KeyboardEvent) {
      const target = eventTargetElement(event.target);
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || !target?.matches('[data-cell-key][data-active-cell="true"]')) return;
      handleKeydown(event);
    }
    window.addEventListener('keydown', handleGridTypingShortcut, true);
    window.addEventListener('keydown', handleKeydown);
    return () => {
      window.removeEventListener('keydown', handleGridTypingShortcut, true);
      window.removeEventListener('keydown', handleKeydown);
    };
  }, [activeCell?.sheetId, editingCell, gridFocusLease, interactionsEnabled, navigationKeyboardEnabled, onRestoreGridFocus, workspaceController]);
  return (
    <>
      {sortingSheet && <SheetSortingControls
        key={sortingSheet.id}
        sheet={sortingSheet}
        preferredColumnId={sorting?.preferredColumnId}
        labels={modelColumnPresentation(sortingSheet, workbook.dataModels).columnLabels}
        onApply={commands.configureSorting}
        onClose={() => { setSorting(null); onRestoreGridFocus(); }}
      />}
      <WorkspaceToolbar
        canMaximise={Boolean(selectedSheet) || modeActive}
        titles={{
          back: titleWithShortcut('Back', 'back'),
          forward: titleWithShortcut('Forward', 'forward'),
          commandPalette: titleWithShortcut('Command palette', 'command-palette'),
          errorsList: `${errors.length} workbook ${errors.length === 1 ? 'error' : 'errors'} · ${titleWithShortcut(errorsOpen ? 'Hide error list' : 'Show error list', 'errors')}`,
        }}
        maximised={modeActive || focusedRestore}
        onToggleMaximise={activateMaximise}
        onFocusMaximise={focusMaximise}
        onBlurMaximise={clearRestoreIntent}
        referencesVisible={referenceLinksVisible}
        formatControls={<NumberFormatControls
            disabled={!interactionsEnabled}
            onWrite={(writes) => {
              if (!selectedSheet || writes.length === 0) return;
              workspaceActions.executeAndReport(() => commands.writeNumberFormats(selectedSheet.id, writes));
              onRestoreGridFocus();
            }}
            projection={formattingProjection}
            selection={selectionRange}
          />}
        onCreateSheet={createSheet}
        canShowAllSheets={interactionsEnabled && !showAllSheetsUnavailable}
        onShowAllSheets={showAllSheets}
        canGoBack={navigationHistory.canGoBack}
        canGoForward={navigationHistory.canGoForward}
        onGoBack={() => navigationHistory.traverse('back')}
        onGoForward={() => navigationHistory.traverse('forward')}
        onOpenDataModels={onOpenDataModels}
        onOpenFunctions={onOpenFunctions}
        onOpenCommandPalette={() => { paletteInvoker.current = document.activeElement as HTMLElement; setCommandPaletteOpen(true); }}
        onToggleReferences={() => setReferenceLinksVisible((visible) => !visible)}
        onRetryFailedSaves={onRetryFailedSaves}
        saveStatus={saveStatus}
        canRetryFailedSaves={canRetryFailedSaves}
        errorCount={errors.length}
        errorsDisabled={!interactionsEnabled}
        errorsOpen={errorsOpen}
        onOpenErrors={toggleErrors}
      />
      <ErrorList errors={errors} open={errorsOpen && !sheetDialogOpen} focusRequest={errorsFocusRequest} onReferenceHover={setErrorReferenceHover} onClose={closeErrors} onNavigate={(target) => {
        const sheet = findSheetById(workbook, target.sheetId);
        if (sheet && sheet.content.rows.includes(target.cell.rowId) && sheet.content.columns.includes(target.cell.columnId)) navigateTarget({ kind: 'cell', target }, sheet);
      }} onActivate={(error) => {
        const current = errors.find((item) => item.key === error.key);
        const sheet = current && findSheetById(workbook, current.sheetId);
        if (current && sheet) navigateTarget({ kind: 'cell', target: { sheetId: current.sheetId, cell: current.cell } }, sheet);
      }} />
      {errorsOpen && !sheetDialogOpen && !modeActive && errorReferenceHover ? <ErrorReferencePreview hover={errorReferenceHover} surface={workspaceController.workspaceSurfaceRef.current}
        geometry={projectReferenceGeometry({ reference: errorReferenceHover.reference, workbook, frames: projectedFrames, gridViewports: referenceGridViewports, workspaceViewport: workspaceController.viewport, surfaceSize: referenceSurfaceSize })}
        onNavigate={navigateReference} /> : null}
      {calculatedCellFeedback ? <p className="form-error" role="alert">{calculatedCellFeedback}</p> : null}
      {navigationFeedback ? <p className="form-error" role="alert">{navigationFeedback}</p> : null}
       {commandPaletteOpen ? <NavigationPalette key={paletteView} panel={workspaceActions.panel} commands={(paletteChoices ?? allPaletteCommands).map((command) => workspaceActions.busy ? { ...command, unavailable: 'Waiting for clipboard access' } : command)} onClose={() => { if (!workspaceActions.preventClose) { workspaceActions.resetPanel(); closeCommandPalette(); } }} rowPicker={rowPickerOpen && selectedSheet ? {
         sheetName: selectedSheet.name,
         rowCount: selectedSheet.content.rows.length,
         onNavigate: (row) => {
           const columnId = activeCell && selectedSheet.content.columns.includes(activeCell.cell.columnId) ? activeCell.cell.columnId : selectedSheet.content.columns[0];
           const rowId = selectedSheet.content.rows[row - 1];
           if (columnId && rowId) { navigateCellTarget({ sheetId: selectedSheet.id, cell: { rowId, columnId } }); closeCommandPalette(false); }
         },
       } : undefined} /> : null}
      <WorkspaceSurface
        concealBackground={maximise.state.mode === 'maximised'}
        concealPeers={maximise.state.mode === 'maximised'}
        contextMenu={sheetMenu && menuSheet ? (
          <SheetContextMenu
            key={menuSheet.id}
            menu={sheetMenu}
            gridActions={sheetMenu.target && gridMenuCommandIds(sheetMenu.target).flatMap((id) => {
              const target = sheetMenu.target;
              const action = target && target.kind !== 'cell' && id === `delete-${target.kind}`
                ? workspaceActions.axisMenuDeletion(menuSheet, target)
                : (target && workspaceActions.gridMenuFormattingReset(id, menuSheet, target)) ?? workspaceActions.commands.find((item) => item.id === id);
              if (!action) return [];
              return [{ ...action, id, unavailable: menuSheet.id === selectedSheet?.id ? action.unavailable : 'Select cells on this sheet first',
                run: () => {
                  workspaceController.closeSheetMenu();
                  if (id === 'edit-cell' && target?.kind === 'cell') onStartEdit({ sheetId: menuSheet.id, cell: { rowId: target.rowId, columnId: target.columnId } });
                  else action.run();
                } }];
            })}
            extraction={(() => {
              const action = workspaceActions.commands.find((item) => item.id === 'extract-selection')!;
              return { unavailable: menuSheet.id === selectedSheet?.id ? action.unavailable : 'Select cells on this sheet first', run: () => { workspaceController.closeSheetMenu(); action.run(); } };
            })()}
            onSort={() => { openSort(menuSheet.id, sheetMenu.target?.kind === 'column' ? sheetMenu.target.axisId : undefined); workspaceController.closeSheetMenu(); }}
            modelControls={<SheetModelControls key={menuSheet.id} models={dataModels} onBind={bindSheetToModel} onOpenDataModels={(modelId) => { workspaceController.closeSheetMenu(); onOpenDataModels?.(modelId); }} onUnbind={unbindSheetFromModel} sheet={menuSheet} />}
            onAppendColumn={(sheetId) => {
              workspaceController.closeSheetMenu();
              workspaceActions.executeAndReport(() => commands.appendColumn(sheetId));
            }}
            onAppendRow={(sheetId) => {
              workspaceController.closeSheetMenu();
              workspaceActions.executeAndReport(() => commands.appendRow(sheetId));
            }}
            onChangeZOrder={(sheetId, direction) => {
              workspaceController.closeSheetMenu();
              workspaceActions.executeAndReport(() => commands.changeSheetZOrder(sheetId, direction));
            }}
            onDelete={(sheetId) => {
              workspaceController.closeSheetMenu();
              workspaceActions.executeAndReport(() => deleteSheet(sheetId));
            }}
            onRename={handleOpenRenameDialog}
            onSetScale={(sheetId, visualScale) => {
              workspaceController.closeSheetMenu();
              workspaceActions.executeAndReport(() => commands.setSheetVisualScale(sheetId, visualScale));
            }}
            sheet={menuSheet}
          />
        ) : undefined}
        hasSheets={sheets.length + creatingFrames.length > 0}
        isPanningWorkspace={workspaceController.isPanningWorkspace}
        navigationMotion={(navigationMotion || workspaceController.navigationMotion) && !workspaceController.navigationInterrupted && !workspaceController.isPanningWorkspace}
        onCreateSheet={createSheet}
        onContextMenu={(event) => {
          const alreadyPrevented = event.defaultPrevented;
          workspaceController.handleWorkspaceContextMenu(event);
          if (!alreadyPrevented && event.defaultPrevented && interactionsEnabled && !modeActive) setWorkspaceMenu({ x: event.clientX, y: event.clientY });
        }}
        overlay={(
          <>
            {workspaceMenu && interactionsEnabled && !modeActive && <WorkspaceContextMenu position={workspaceMenu} disabled={Boolean(showAllSheetsUnavailable)} onClose={() => setWorkspaceMenu(null)} onShowAllSheets={showAllSheets} />}
            {minimapVisible && projectedFrames.length > 0 ? <WorkspaceMinimap onHide={() => setMinimapVisible(false)} frames={projectedFrames} surface={workspaceController.workspaceSurfaceSize} viewport={workspaceController.viewport} surfaceRef={workspaceController.workspaceSurfaceRef} concealed={modeActive} disabled={!interactionsEnabled || modeActive || Boolean(workspaceController.pendingSheetMenu)} begin={workspaceController.beginMinimapNavigation} move={workspaceController.moveMinimapViewport} finish={workspaceController.endMinimapNavigation} /> : null}
            {formulaInspection && !modeActive ? <ContextualReferenceLinks editorActive={Boolean(editingCell)} hoveredSourceSpan={hoveredReferenceSpan} pulseSourceSpan={modifierReferenceSpan} onNavigate={navigateReference} references={contextualReferenceItems} source={contextualSourceGeometry} surfaceSize={referenceSurfaceSize} visible={referenceLinksVisible} /> : null}
          </>
        )}
        viewport={workspaceController.viewport}
        workspaceSurfaceRef={workspaceController.workspaceSurfaceRef}
        workspacePlaneRef={workspaceController.workspacePlaneRef}
      >
        {sheets.map((liveSheet) => {
          const sheet = extractionSource?.id === liveSheet.id ? extractionSource : liveSheet;
          if (!mountedSheetIds.has(sheet.id)) return null;
          const frame = projectedFramesById.get(sheet.id)!;
          const { tabular, calculatedColumnIds, columnLabels } = gridContent.get(sheet.id)!;
          const model = sheet.modelId ? workbook.dataModels?.[sheet.modelId] : undefined;
          const entrySession = entrySessions?.[sheet.id];
          const entryModel = model && { ...model, columns: tabular.columns.flatMap((columnId) => {
            const column = model.columns.find((item) => sheet.modelColumnBindings?.[item.id] === columnId);
            return column ? [column] : [];
          }) };
          const creatingSheetAxes = creatingAxes[sheet.id];
          const sheetEditingCell = editingCell?.target.sheetId === sheet.id ? editingCell : null;
          const formulaResolver = workbookFormulaReferenceResolver(workbook, sheet.id);
          const presentingReferenceRange = referenceSelection?.kind === 'range' && referenceSelection.sheetId === sheet.id;
          const selectedRange = presentingReferenceRange
            ? addressRangeOf(sheet.content, referenceSelection.range)
            : selectionRange?.anchor.sheetId === sheet.id
            ? selectionEndpointAddressRange(sheet, selectionRange)
            : undefined;
          const highlightTarget = navigationHighlight?.kind === 'cell'
            ? navigationHighlight.target
            : null;
          const navigationHighlightRange = navigationHighlight?.kind === 'range'
            && navigationHighlight.sheetId === sheet.id
            ? addressRangeOf(sheet.content, navigationHighlight.range)
            : undefined;
          const navigationRequest = navigationRequestForSheet(sheet.id);
          const gridPresentationReady = (maximise.state.mode === 'canvas' && !transport.activeStaged())
            || (maximise.state.mode === 'maximised' && maximise.state.sheetId === sheet.id);
          const navigationRequestTarget = navigationRequest?.target.kind === 'cell'
            ? navigationRequest.target.target
            : null;
          const navigationRequestRange = navigationRequest?.target.kind === 'range'
            ? addressRangeOf(sheet.content, navigationRequest.target.range)
            : undefined;
          const pendingCutCells = clipboard.current.pendingCutSource?.sheetId === sheet.id
            ? new Set(clipboard.current.pendingCutSource.cells.flatMap((row) => row.map((cell) => {
                const address = cellAddressOf(sheet.content, cell.identity);
                return address && cellKey(address);
              })).filter((key): key is string => Boolean(key)))
            : undefined;
          return (
            <SheetFrame
              modelName={model?.name}
              extractionHandoff={extractionHandoff.handoff?.targetId === sheet.id}
              extractionSource={extractionHandoff.handoff?.source.id === sheet.id}
              extractionReady={extractionHandoff.handoff?.ready}
              extractionWaitingZIndex={extractionSlots?.waiting}
              presentationZIndex={maximise.state.sheetId === sheet.id ? maximiseZIndex : extractionSlots?.slots.get(sheet.id)}
              columnCount={tabular.columns.length + (creatingSheetAxes?.columns.length ?? 0)}
              frame={frame}
              presentation={extractionPresentation?.targetId === sheet.id ? { sample: extractionPresentation.sample, viewport: workspaceController.viewport } : maximise.state.sheetId === sheet.id && maximise.presentation ? { sample: maximise.currentPresentation() ?? maximise.presentation, viewport: displayedWorkspaceViewport(workspaceController.workspacePlaneRef.current, true) ?? workspaceController.viewport } : undefined}
              isActiveSheet={activeSheetId === sheet.id}
              isNavigationReveal={navigationHighlight?.kind === 'cell'
                ? navigationHighlight.target.sheetId === sheet.id
                : navigationHighlight?.sheetId === sheet.id}
              retainDetailedBody={Boolean(
                sheetEditingCell
                || interactionPinnedSheetId === sheet.id
                || gridInteractionSheetIds.has(sheet.id)
                || pendingNavigationSheetId === sheet.id
                || contentReveal.pendingSheetId === sheet.id
                || (gridFocusLease?.phase === 'request-active' && gridFocusLease.sheetId === sheet.id),
              )}
              onDetailedFocusDisplaced={() => handleDetailedFocusDisplaced(sheet.id)}
              onDetailedBodyAvailable={() => handleDetailedBodyAvailable(sheet.id)}
              onDetailedNativeFocusReleased={() => handleDetailedNativeFocusReleased(sheet.id)}
              onRenderingModeChange={reportReferenceRenderingMode}
              overview={(
                <SheetOverview
                  isActive={activeSheetId === sheet.id}
                  onSelect={() => {
                    const target = onActivateSheet(sheet.id, false);
                    if (target) beginPendingGridFocus(target);
                  }}
                  sheet={tabular}
                />
              )}
              key={sheet.id}
              onOpenSheetMenu={(sheetId, event) => {
                if (!interactionsEnabled || (modeActive && (maximise.state.mode !== 'maximised' || maximise.state.sheetId !== sheetId))) {
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                let target = gridMenuTarget(event.target);
                if (target) {
                  const current = activeCell?.sheetId === sheetId ? activeCell.cell : undefined;
                  const rowId = target.kind === 'cell' ? target.rowId : target.kind === 'row' ? target.axisId : current?.rowId ?? sheet.content.rows[0];
                  const columnId = target.kind === 'cell' ? target.columnId : target.kind === 'column' ? target.axisId : current?.columnId ?? sheet.content.columns[0];
                  const selectedIds = target.kind === 'cell' ? undefined
                    : selectedHeaderIds(sheet, selectionSettlement ? selectionSettlement.queuedSelection() : selectionRange, target);
                  if (rowId && columnId) {
                    const next = { sheetId, cell: { rowId, columnId } };
                    if (target.kind === 'cell' ? !target.selected || !current : !selectedIds) {
                      cancelNavigationBeforeUserMovement.current();
                      if (target.kind === 'cell') onSelectCell(next);
                      else onSelectAxis(target.kind === 'row' ? 'rows' : 'columns', next, false);
                    }
                  }
                  if (target.kind !== 'cell') target = { ...target, deleteIds: selectedIds ?? [target.axisId] };
                }
                setWorkspaceMenu(null);
                workspaceController.openSheetMenu(sheetId, event, target);
              }}
              onMaximise={interactionsEnabled && !modeActive && sheet.id !== paintOwner?.source.id && sheet.id !== paintOwner?.targetId && sheet.id !== extractionPresentation?.targetId ? (keyboard) => {
                const saved = frameProjection(sheet);
                const displayed = liveFrame(sheet.id, displayedFrames.current.get(sheet.id) ?? saved);
                cancelNavigationBeforeUserMovement.current();
                cancelSheetFrameScale();
                onActivateSheet(sheet.id, false);
                maximise.enter(sheet.id, saved, displayed);
                if (keyboard) requestAnimationFrame(() => {
                  if (maximise.currentState().sheetId === sheet.id && document.activeElement === document.body) {
                    document.querySelector<HTMLButtonElement>('.workspace-toolbar [aria-label="Restore to workspace"]')?.focus({ preventScroll: true });
                  }
                });
              } : undefined}
              onResizeCancel={cancelSheetFrameResize}
              onResizeMove={handleSheetFrameResizeMove}
              onResizeStart={(id, direction, event) => {
                if (id !== paintOwner?.source.id && id !== paintOwner?.targetId && id !== extractionPresentation?.targetId) handleSheetFrameResizeStart(id, direction, event);
              }}
              onResizeStop={stopSheetFrameResize}
              onSheetFrameDragCancel={cancelSheetFrameDrag}
              onSheetFrameInteraction={workspaceController.closeSheetMenu}
              onSheetFrameDragMove={handleSheetFrameDragMove}
              onSheetFrameDragStart={(id, event) => {
                if (id !== paintOwner?.source.id && id !== paintOwner?.targetId && id !== extractionPresentation?.targetId) handleSheetFrameDragStart(id, event);
              }}
              onSheetFrameDragStop={stopSheetFrameDrag}
              onSelectSheet={() => {
                const target = onActivateSheet(sheet.id);
                if (!target && entryModel && tabular.rows.length === 0) {
                  document.querySelector<HTMLElement>(`[data-workspace-sheet-frame][data-sheet-id="${CSS.escape(sheet.id)}"] .model-entry-cell`)?.focus();
                }
              }}
              rowCount={tabular.rows.length + (creatingSheetAxes?.rows.length ?? 0)}
              viewportScale={workspaceController.viewport.scale}
            >
              {(scrollContainerRef) => (
                  <SheetGrid
                    entryRow={entryModel && entrySession ? { model: entryModel, session: entrySession, onEntryFocus: () => { setEntrySheetId(sheet.id); onClearSelection(); }, commands: {
                      change: (id, raw) => commands.changeEntryField(sheet.id, id, raw),
                      leave: (id) => commands.leaveEntryField(sheet.id, id),
                      dismiss: (id) => commands.dismissEntryFeedback(sheet.id, id),
                      submit: () => commands.submitEntryDraft(sheet.id),
                    } } : undefined}
                    interactionsEnabled={interactionsEnabled && extractionHandoff.handoff?.source.id !== sheet.id}
                    revealEnabled={extractionHandoff.handoff?.source.id !== sheet.id && extractionHandoff.handoff?.targetId !== sheet.id && extractionPresentation?.targetId !== sheet.id && gridPresentationReady && (!contentReveal.pending || contentReveal.ready)}
                    requireMeasuredViewport={modeActive}
                    ownsGridRestore={ownsGridRestore}
                    activeCellKey={cellKeyForTarget(sheet, activeCell)}
                    selectionTransition={selectionTransition}
                    activeSheetId={activeSheetId ?? null}
                    selectionOwner={selectionOwner}
                    creatingAxes={creatingSheetAxes}
                    presentation={sheet.presentation}
                    pendingCutCells={pendingCutCells}
                    columnLabels={columnLabels}
                    sorting={sheet.sorting}
                    sortingDialogOpen={sortingSheet?.id === sheet.id}
                    axisShift={axisShift?.sheetId === sheet.id ? axisShift : undefined}
                    calculatedColumnIds={calculatedColumnIds}
                    logicalSelection={presentingReferenceRange ? undefined : selectionRange}
                    onWriteAxisSizes={(writes) => commands.writeAxisSizes(sheet.id, writes)}
                    allowColumnGather={sheet.modelId === undefined}
                    modelId={sheet.modelId}
                    onGatherAxis={(axis, ids, gap) => commands.gatherAxis(sheet.id, axis, ids, gap)}
                    onPointerInteractionChange={handleGridPointerInteractionChange}
                    onScrollContainerAvailable={(element) => registerScrollContainer(sheet.id, element)}
                    onReferenceViewport={reportReferenceViewport}
                    onUserViewportMovement={() => { recordUserGridMovement(); cancelNavigationBeforeUserMovement.current(); }}
                    historyRestore={gridPresentationReady ? historyRestoreForSheet(sheet.id) : undefined}
                    navigationRestoreGeneration={gridPresentationReady && !navigationRequest ? navigationRestoreForSheet(sheet.id) : undefined}
                    navigationRequestGeneration={gridPresentationReady ? navigationRequest?.generation : undefined}
                    navigationRequestCellKey={cellKeyForTarget(sheet, navigationRequestTarget)}
                    navigationRequestRange={navigationRequestRange}
                    onNavigationSettled={(generation) => acknowledgeGridRestore(sheet.id, generation)}
                    onNativeFocusTarget={handleDetailedNativeFocus}
                    cellInteraction={{
                      clear: (target) => { cancelNavigationBeforeUserMovement.current(); reportWriteOutcome(onClearCell(target)); },
                      navigate: (target, direction) => { beginGridNavigationStroke(); onNavigateCell(target, direction); },
                      navigateKeyboard: (...args) => { beginGridNavigationStroke(); return onNavigateKeyboardCell(...args); },
                      select: (target, gesture) => { beginGridSelectionNavigation(gesture); onSelectCell(target, gesture); },
                      extend: (target, gesture) => { beginGridSelectionNavigation(gesture); onExtendSelection(target, gesture); },
                      focusSelection: onFocusSelection,
                      focusCurrentSelection: onRestoreGridFocus,
                      settleSelectionGesture: (owner) => { onSettleSelectionGesture(owner); navigationHistory.finishSelectionMovement(owner); },
                      startEditing: (...args) => { cancelNavigationBeforeUserMovement.current(); onStartEdit(...args); },
                    }}
                    editingCell={sheetEditingCell}
                    editorInteraction={{
                      FormulaEditor: FormulaEditorPanel,
                      cancel: onCancelEdit,
                      commit: (session, restoreFocus) => {
                        const outcome = onCommitEdit(session);
                        reportWriteOutcome(outcome);
                        if (restoreFocus && (!outcome || outcome.ok)) onRestoreGridFocus();
                        return outcome;
                      },
                      commitAndNavigate: (session, request) => {
                        const outcome = onCommitEditAndNavigate(session, request);
                        reportWriteOutcome(outcome);
                        return outcome;
                      },
                       leave: onDiscardEdit, updateValue: onEditValueChange, updateView: onUpdateEditView,
                      formulaContext: {
                        resolver: formulaResolver,
                        sheetNames: sheets.map((entry) => entry.name),
                        customFunctions: workbook.functions,
                    propertyNames: [...columnLabels.values()],
                        referenceValues: (identity) => formulaPanelReferenceValues(identity, formulaResolver, formulaResults),
                        formulaPreview: sheetEditingCell ? formulaPreview : undefined,
                        inspectionReferences: sheetEditingCell ? formulaInspection?.references : undefined,
                        referenceColors: formulaReferenceColors,
                        onReferenceHover: setHoveredReferenceSpan,
                        onReferenceModifierHover: setModifierReferenceSpan,
                        onReferenceNavigate: navigateReference,
                      },
                    }}
                    formulaResults={extractionHandoff.handoff?.source.id === sheet.id ? extractionFormulaSnapshot.current : formulaResults}
                    keyboardFocusRequest={gridPresentationReady && keyboardFocusRequest?.target.sheetId === sheet.id
                      ? {
                          id: keyboardFocusRequest.id,
                          targetKey: cellKeyForTarget(sheet, keyboardFocusRequest.target),
                        }
                      : null}
                    ownsKeyboardFocusRequest={ownsKeyboardFocusRequest}
                    onKeyboardFocusRequestConsumed={handleKeyboardFocusRequestConsumed}
                    navigationHighlightCellKey={cellKeyForTarget(sheet, highlightTarget)}
                    navigationHighlightRange={navigationHighlightRange}
                    navigationHighlightIdentity={navigationHighlightIdentity}
                    historyFeedback={historyFeedbackBySheet.get(sheet.id)}
                    historyRevealCellKey={historyRevealBySheet.get(sheet.id)}
                    historyRevealReady={extractionHandoff.handoff?.source.id !== sheet.id && extractionHandoff.handoff?.targetId !== sheet.id && extractionPresentation?.targetId !== sheet.id && gridPresentationReady && contentReveal.ready}
                    historyFeedbackIdentity={contentReveal.feedback?.identity}
                    canRevealHistory={contentReveal.canReveal}
                    onHistoryRevealConsumed={contentReveal.consume}
                    scrollContainerRef={scrollContainerRef}
                    ownedScroll={extractionHandoff.handoff?.source.id === sheet.id && extractionScroll.current?.token === extractionHandoff.handoff.token ? extractionScroll.current.position : undefined}
                    selectedRange={selectedRange}
                    selectionMode={selectionRange?.anchor.sheetId === sheet.id ? selectionRange.mode : undefined}
                    onSelectAxis={(...args) => { cancelNavigationBeforeUserMovement.current(); onSelectAxis(...args); }}
                    clipboardInteraction={{
                      copy: () => { workspaceActions.invalidateClipboardOperation(); return copyGridSelection(); },
                      cut: () => { workspaceActions.invalidateClipboardOperation(); return cutGridSelection(); },
                      paste: (content) => { workspaceActions.invalidateClipboardOperation(); pasteGridSelection(content); },
                      cancelCut: () => { workspaceActions.invalidateClipboardOperation(); cancelPendingCut(); },
                    }}
                    sheet={tabular}
                  />
              )}
            </SheetFrame>
          );
        })}
        {creatingFrames.map((frame) => <CreatingSheetFrame frame={frame} key={frame.operationKey} />)}
      </WorkspaceSurface>
    </>
  );
}
