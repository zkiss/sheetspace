import type { DemoWorkbookKind } from '@application/core/demoWorkbookKind';
import type { AxisSizeWrite, FormatWrite, SheetDocument, MutationResult, SheetFrameSize, SheetZOrderDirection, Workbook, WorkspacePosition, ValidationResult, DataModel } from '@workbook/core/model';
import { cellKey, type CellKey } from '@workbook/core/address';
import { cellAddressOf } from '@workbook/core/cellIdentity';
import { findSheetById } from '@workbook/read/queries';
import { decodeCellTextLiteral } from '@workbook/core/cellLiteral';
import type { FormulaEvaluationSnapshot } from '@calculation/formulaValue';
import type { CalculationRequest } from '@calculation/workbookCalculation';
import type { AffectedWorkbookEntities, CellPersistenceWrite, CellWriteResult, MovePreparationFailureReason, PastePreparationFailureReason, WorkbookOperationFailureReason, WorkbookOperationResult } from '@application/core/userActions';
import type { ClipboardParseResult } from '@application/core/clipboardPayload';
import type { ModelMutationResult } from '@workbook/mutations/dataModel';
import type { EntrySessionState } from '@application/core/modelEntrySession';
import { renameColumn } from '@application/core/renameColumn';
import type { CreatingSheetFrame } from '@application/core/sheetCreationState';
import type { CreatingGridAxes } from '@application/core/gridAxisCreationState';
import { useSavedSheetAutosave } from './useSavedSheetAutosave';
import { useStartupWorkbookLoad } from './useStartupWorkbookLoad';
import type { ReorderAxis, ReorderResult } from '@workbook/mutations/reorderAxis';

export type LifecyclePublication = (before: Workbook, after: Workbook, phase: 'optimistic' | 'rollback') => void;

export type WorkbookCommands = {
  currentWorkbook: () => Workbook;
  loadDemoWorkbook: (kind: DemoWorkbookKind, onLoaded: () => void) => DemoWorkbookSubmission;
  setFunction: (declaration: import('@application/core/functionCommands').FunctionDeclaration, previousName?: string) => FunctionSubmission;
  deleteFunction: (name: string) => FunctionSubmission;
  configureSorting: (sheetId: string, criteria: readonly import('@workbook/core/model').SortCriterion[]) => SortingSubmission;
  gatherAxis: (sheetId: string, axis: ReorderAxis, ids: readonly string[], gap: number) => ReorderCommandResult;
  shiftAxis: (sheetId: string, axis: ReorderAxis, ids: readonly string[], direction: -1 | 1) => ReorderCommandResult;
  extractSelection: (request: import('@application/core/extractionPreparation').ExtractionRequest, publication?: LifecyclePublication) => ExtractionSubmission;
  submitEntryDraft: (sheetId: string) => Promise<{ firstInvalid?: string; result?: import('@application/core/modelEntrySession').EntryConfirmation }>;
  changeEntryField: (sheetId: string, propertyId: string, raw: string) => void;
  leaveEntryField: (sheetId: string, propertyId: string) => void;
  dismissEntryFeedback: (sheetId: string, propertyId: string) => void;
  bindSheetToModel: (sheetId: string, modelId: string, publication?: LifecyclePublication) => DataModelCommandSubmission;
  unbindSheetFromModel: (sheetId: string, publication?: LifecyclePublication) => DataModelCommandSubmission;
  addDataModel: (model: DataModel) => DataModelCommandSubmission;
  replaceModelDeclaration: (model: DataModel, publication?: LifecyclePublication) => DataModelCommandSubmission;
  renameColumn: (sheetId: string, columnId: string, name: string) => RenameColumnSubmission;
  writeNumberFormats: (sheetId: string, writes: readonly FormatWrite[]) => WorkbookOperationResult;
  writeAxisSizes: (sheetId: string, writes: readonly AxisSizeWrite[]) => WorkbookOperationResult;
  appendColumn: (sheetId: string) => void;
  appendRow: (sheetId: string) => void;
  deleteRow: (sheetId: string, rowId: string, publication?: LifecyclePublication) => Readonly<{ result: ReturnType<typeof import('@application/core/deleteRow').deleteRow> | TransitionFailure; completion: Promise<ReturnType<typeof import('@application/core/deleteRow').deleteRow> | TransitionFailure> }>;
  deleteColumn: (sheetId: string, columnId: string, publication?: LifecyclePublication) => Readonly<{ result: ReturnType<typeof import('@application/core/deleteColumn').deleteColumn> | TransitionFailure; completion: Promise<ReturnType<typeof import('@application/core/deleteColumn').deleteColumn> | TransitionFailure> }>;
  deleteAxes: (sheetId: string, axis: 'row' | 'column', ids: readonly string[], publication?: LifecyclePublication) => Readonly<{
    result: ReturnType<typeof import('@application/core/deleteRow').deleteRows> | ReturnType<typeof import('@application/core/deleteColumn').deleteColumns> | TransitionFailure;
    completion: Promise<ReturnType<WorkbookCommands['deleteAxes']>['result']>;
  }>;
  changeSheetZOrder: (sheetId: string, direction: SheetZOrderDirection) => WorkbookOperationResult;
  createSheet: (name: string, position: WorkspacePosition, viewportScale?: number, onCreated?: (sheet: SheetDocument) => void) => ValidationResult | { ok: false; reason: 'pending-model-transition' };
  deleteSheet: (sheetId: string) => WorkbookOperationResult;
  moveSheetFrame: (sheetId: string, position: WorkspacePosition) => WorkbookOperationResult;
  pasteCells: (sheetId: string, destination: CellKey, clipboard: ClipboardParseResult) => PasteCellsResult;
  pasteStoredCells: (sheetId: string, destination: CellKey, clipboard: ClipboardParseResult) => PasteCellsResult;
  moveStoredCells: (sheetId: string, destination: CellKey, source: import('@application/core/clipboardPayload').ClipboardSourceSnapshot) => MoveCellsResult;
  moveCells: (sheetId: string, destination: CellKey, source: import('@application/core/clipboardPayload').ClipboardSourceSnapshot) => MoveCellsResult;
  renameSheet: (sheetId: string, name: string) => RenameSheetResult;
  retryFailedSaves: () => void;
  confirmRecordDeletion: () => void;
  undo: () => void;
  redo: () => void;
  resizeSheetFrame: (sheetId: string, position: WorkspacePosition, frameSize: SheetFrameSize) => WorkbookOperationResult;
  setSheetVisualScale: (sheetId: string, visualScale: number) => WorkbookOperationResult;
  updateCellContent: (sheetId: string, cellKey: CellKey, raw: string) => CellWriteResult;
  writeCells: (writes: readonly { sheetId: string; rowId: string; columnId: string; raw: string }[]) => CellWriteResult; writeStoredCells: WorkbookCommands['writeCells'];
};

export type FunctionResult = import('@application/core/functionCommands').FunctionCommandResult | TransitionFailure;
export type FunctionSubmission = Readonly<{ result: FunctionResult; completion: Promise<FunctionResult> }>;

export type RenameSheetResult = MutationResult<Workbook> | TransitionFailure | { ok: false; reason: 'sorting-history-too-large' };

export type SortingResult = { ok: true; value: Workbook; changed: boolean } | TransitionFailure | { ok: false; reason: 'invalid-sorting' | 'sorting-history-too-large' };
export type SortingSubmission = Readonly<{ result: SortingResult; completion: Promise<SortingResult> }>;

export type ExtractionCommandResult = import('@application/core/extractSelection').ExtractionResult | TransitionFailure | { ok: false; reason: 'extraction-history-too-large' };
export type ReorderCommandResult = ReorderResult | { status: 'rejected'; workbook: Workbook; reason: TransitionFailure['reason'] | 'order-history-too-large' | 'sorting-history-too-large' };
export type ExtractionSubmission = Readonly<{ result: ExtractionCommandResult; completion: Promise<ExtractionCommandResult> }>;
export type ExtractionReplayFailure = Extract<import('@application/core/extractionHistory').ExtractionReplayResult, { ok: false }>['reason'] | TransitionFailure['reason'];

export type ModelCommandResult = ModelMutationResult | { ok: false; reason: 'pending-axis-creation' | 'pending-sheet-creation' | 'pending-model-transition' | 'blocked-persistence-prerequisite' | 'persistence-failed' | 'sorting-history-too-large' };
export type DataModelCommandSubmission = Readonly<{ result: ModelCommandResult; completion: Promise<ModelCommandResult> }>;
export type TransitionFailure = Exclude<ModelCommandResult, ModelMutationResult>;
export type DemoWorkbookSubmission = Readonly<{ completion: Promise<{ ok: true; value: Workbook } | TransitionFailure> }>;
export type RenameColumnResult = ReturnType<typeof renameColumn> | TransitionFailure;
export type RenameColumnSubmission = Readonly<{ result: RenameColumnResult; completion: Promise<RenameColumnResult> }>;

export type PasteCellsResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: PastePreparationFailureReason | WorkbookOperationFailureReason };
export type MoveCellsResult = { ok: true; changed: boolean } | { ok: false; reason: MovePreparationFailureReason | WorkbookOperationFailureReason };

export type ContentHistoryCellSnapshot = Readonly<{ sheetId: string; rowId: string; columnId: string; raw: string | null; display: string | null }>;

export type ContentHistoryFeedback = Readonly<{
  identity: string;
  affected: AffectedWorkbookEntities;
  before: readonly ContentHistoryCellSnapshot[];
  after: readonly ContentHistoryCellSnapshot[];
}>;

export type WorkbookController = {
  entrySessions: Readonly<Record<string, EntrySessionState>>;
  commands: WorkbookCommands;
  canRetryFailedSaves: boolean;
  canUndo: boolean;
  canRedo: boolean;
  contentHistoryFeedback: ContentHistoryFeedback | undefined;
  extractionReplayFailure: ExtractionReplayFailure | undefined;
  orderReplayFailure: 'pending-model-transition' | 'pending-axis-creation' | 'order-conflict' | undefined;
  recordReplay: Readonly<{ pending: boolean; unresolved: boolean; error?: string }>;
  recordDeletion: Readonly<{ pending: boolean; unresolved: boolean; error?: string }>;
  mutationFailure: 'pending-model-transition' | 'pending-axis-creation' | 'pending-sheet-creation' | 'blocked-persistence-prerequisite' | 'sorting-history-too-large' | 'stale-history' | 'history-save-failed' | undefined;
  formulaResults: FormulaEvaluationSnapshot;
  retryStartupLoad: () => void;
  creatingFrames: CreatingSheetFrame[];
  creatingAxes: Readonly<Record<string, CreatingGridAxes>>;
  hasPendingSaves: boolean;
  saveStatus: ReturnType<typeof useSavedSheetAutosave>['saveStatus'];
  startupLoad: ReturnType<typeof useStartupWorkbookLoad>['startupLoad'];
  workbook: Workbook;
};

export type WorkbookControllerState = {
  workbook: Workbook;
  calculationRequest: CalculationRequest;
};

export function contentHistorySnapshot(
  writes: readonly CellPersistenceWrite[],
  raw: 'beforeRaw' | 'afterRaw',
  workbook?: Workbook,
  formulaResults?: FormulaEvaluationSnapshot,
): readonly ContentHistoryCellSnapshot[] {
  return Object.freeze(writes.map((write) => {
    const sheet = workbook && findSheetById(workbook, write.sheetId);
    const address = sheet && cellAddressOf(sheet.content, write);
    const value = write[raw];
    const ordinaryValue = value === null ? null : decodeCellTextLiteral(value) ?? value;
    return Object.freeze({
      sheetId: write.sheetId,
      rowId: write.rowId,
      columnId: write.columnId,
      raw: value,
      display: address ? formulaResults?.[write.sheetId]?.[cellKey(address)]?.display ?? ordinaryValue : ordinaryValue,
    });
  }));
}

export function contentHistoryAffectedSnapshot(affected: AffectedWorkbookEntities): AffectedWorkbookEntities {
  return Object.freeze({
    sheetIds: Object.freeze([...affected.sheetIds]),
    cells: Object.freeze(affected.cells.map(({ sheetId, cell }) => Object.freeze({
      sheetId,
      cell: Object.freeze({ ...cell }),
    }))),
  });
}
