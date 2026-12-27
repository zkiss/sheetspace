import type { DemoWorkbookKind } from '@application/core/demoWorkbookKind';
import { FormEvent, useCallback, useRef, useState } from 'react';
import './App.css';
import type { WorkbookApi } from '@infrastructure/persistence/workbookApi';
import { SheetDocument, Workbook, WorkspacePosition } from '@workbook/core/model';
import {
  type PendingSheetCreation,
  type PendingSheetRename,
  type PresentationSnapshot,
} from './sheetDialogContracts';
import { CreateSheetDialog, RenameSheetDialog } from './SheetDialogs';
import { LoadDemoWorkbookDialog } from './LoadDemoWorkbookDialog';
import { DataModelDialog } from './DataModelDialog';
import { FunctionDialog } from './FunctionDialog';
import { StartupErrorScreen, StartupLoadingScreen } from './StartupScreen';
import { useCellEditing } from '@grid/useCellEditing';
import { useWorkbookController } from '@application/react/useWorkbookController';
import { Workspace } from './Workspace';
import { validationMessage } from './sheetValidationMessage';

type AppProps = {
  apiClient?: Partial<WorkbookApi>;
  initialWorkbook?: Workbook;
};

export function App({ apiClient, initialWorkbook }: AppProps = {}) {
  const [pendingCreation, setPendingCreation] = useState<PendingSheetCreation | null>(null);
  const presentation = useRef<PresentationSnapshot>({ canvas: true, generation: 0 });
  const handlePresentationChange = useCallback((snapshot: PresentationSnapshot) => { presentation.current = snapshot; }, []);
  const [pendingRename, setPendingRename] = useState<PendingSheetRename | null>(null);
  const [demoOpen, setDemoOpen] = useState<DemoWorkbookKind | null>(null);
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [functionsOpen, setFunctionsOpen] = useState(false);
  const [dataModelsOpen, setDataModelsOpen] = useState(false);
  const [dataModelEditId, setDataModelEditId] = useState<string | undefined>(undefined);
  const [dataModelPropertyId, setDataModelPropertyId] = useState<string | undefined>(undefined);
  const dataModelCloseFocus = useRef<(() => void) | undefined>(undefined);
  const [sheetName, setSheetName] = useState('');
  const [error, setError] = useState('');
  const { canRedo, canRetryFailedSaves, canUndo, commands, contentHistoryFeedback, creatingAxes, creatingFrames, entrySessions, formulaResults, hasPendingSaves, mutationFailure, recordDeletion, recordReplay, retryStartupLoad, saveStatus, startupLoad, workbook } =
    useWorkbookController({
      apiClient,
      initialWorkbook,
    });
  const {
    activeCell,
    cancelActiveEdit,
    clearCellContent,
    clearSelection,
    commitActiveEdit,
    commitEditAndNavigate,
    suspendActiveEdit,
    editingCell,
    extendSelection,
    focusSelection,
    settleSelectionGesture,
    focusCurrentSelection,
    interactionRevision,
    queuedSelection,
    beginSelectionSettlement,
    ownsSelectionSettlement,
    cancelSelectionSettlement,
    reconcileSelectionPublication,
    acknowledgeKeyboardFocusRequest,
    activateSheet,
    sheetSelectionTarget,
    cancelKeyboardFocusRequest,
    keyboardFocusRequest,
    navigateCell,
    navigateKeyboardCell,
    referenceSelection,
    selectionRange,
    selectionOwner,
    selectCell,
    selectAxis,
    selectReferenceTarget,
    restoreSelection,
    startEditingCell,
    updateEditingCellValue,
    updateEditingCellView,
  } = useCellEditing({
    commands,
    workbook,
    currentWorkbook: commands.currentWorkbook,
  });

  function openCreationDialog(position: WorkspacePosition, viewportScale: number, label: string, confirm: () => void) {
    setPendingCreation({ position, viewportScale, label, confirm });
    setSheetName('');
    setError('');
  }

  function openRenameDialog(sheet: SheetDocument) {
    setPendingRename({ sheetId: sheet.id, currentName: sheet.name });
    setSheetName(sheet.name);
    setError('');
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingCreation) {
      return;
    }

    const revision = interactionRevision();
    const presentationAtRequest = presentation.current;
    const result = commands.createSheet(sheetName, pendingCreation.position, pendingCreation.viewportScale, (sheet) => {
      if (interactionRevision() !== revision) return;
      // A later presentation ownership change hides the canvas the created sheet
      // was placed on, so keep the document without moving selection there.
      const current = presentation.current;
      if (!current.canvas || current.generation !== presentationAtRequest.generation) return;
      const rowId = sheet.content.rows[0];
      const columnId = sheet.content.columns[0];
      if (rowId && columnId) selectCell({ sheetId: sheet.id, cell: { rowId, columnId } });
    });

    if (!result.ok) {
      setError(validationMessage(result.reason));
      return;
    }

    pendingCreation.confirm();
    closeDialog();
  }

  function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingRename) {
      return;
    }

    const result = commands.renameSheet(pendingRename.sheetId, sheetName);
    if (!result.ok) {
      setError(validationMessage(result.reason));
      return;
    }

    closeDialog();
  }

  function closeDialog() {
    setPendingCreation(null);
    setPendingRename(null);
    setSheetName('');
    setError('');
  }

  function closeDemoDialog() {
    setDemoOpen(null);
    queueMicrotask(() => document.getElementById('command-palette-button')?.focus());
  }

  if (startupLoad.status === 'loading') {
    return <StartupLoadingScreen />;
  }

  if (startupLoad.status === 'error') {
    return <StartupErrorScreen message={startupLoad.message} onRetry={retryStartupLoad} />;
  }

  return (
    <main className="workspace-shell">
      <Workspace key={workspaceVersion}
        activeCell={activeCell}
        entrySessions={entrySessions}
        onActivateSheet={activateSheet}
        sheetSelectionTarget={sheetSelectionTarget}
        canRetryFailedSaves={canRetryFailedSaves}
        canUndo={canUndo}
        canRedo={canRedo}
        commands={commands}
        contentHistoryFeedback={contentHistoryFeedback}
        creatingAxes={creatingAxes}
        creatingFrames={creatingFrames}
        editingCell={editingCell}
        formulaResults={formulaResults}
        sheetDialogOpen={Boolean(pendingCreation || pendingRename || dataModelsOpen || functionsOpen || demoOpen)}
        keyboardFocusRequest={keyboardFocusRequest}
        onKeyboardFocusRequestConsumed={acknowledgeKeyboardFocusRequest}
        onKeyboardFocusRequestCancelled={cancelKeyboardFocusRequest}
        onCancelEdit={cancelActiveEdit}
        onClearCell={clearCellContent}
        onClearSelection={clearSelection}
        onCommitEdit={commitActiveEdit}
        onCommitEditAndNavigate={commitEditAndNavigate}
        onSuspendEdit={suspendActiveEdit}
        onCreateSheet={openCreationDialog}
        onEditValueChange={updateEditingCellValue}
        onUpdateEditView={updateEditingCellView}
        onNavigateCell={navigateCell}
        onNavigateKeyboardCell={navigateKeyboardCell}
        onOpenFunctions={() => setFunctionsOpen(true)}
        onLoadDemoWorkbook={setDemoOpen}
        onOpenDataModels={(modelId, propertyId, onClose) => { dataModelCloseFocus.current = onClose; setDataModelEditId(modelId); setDataModelPropertyId(propertyId); setDataModelsOpen(true); }}
        onOpenRenameDialog={openRenameDialog}
        onPresentationChange={handlePresentationChange}
        onRetryFailedSaves={commands.retryFailedSaves}
        onSelectCell={selectCell}
        onExtendSelection={extendSelection}
        onFocusSelection={focusSelection}
        onSettleSelectionGesture={settleSelectionGesture}
        onRestoreGridFocus={focusCurrentSelection}
        onSelectAxis={selectAxis}
        onSelectReferenceTarget={selectReferenceTarget}
        onRestoreSelection={restoreSelection}
        interactionRevision={interactionRevision}
        selectionSettlement={{ queuedSelection, beginSelectionSettlement, ownsSelectionSettlement, cancelSelectionSettlement, reconcileSelectionPublication }}
        onStartEdit={startEditingCell}
        referenceSelection={referenceSelection}
        selectionRange={selectionRange}
        selectionOwner={selectionOwner}
        saveStatus={saveStatus}
        workbook={workbook}
      />
      {mutationFailure ? <p className="form-error" role="alert">{({
        'pending-model-transition': 'Wait for the data model change to finish.',
        'pending-axis-creation': 'Wait for row or column creation to finish.',
        'pending-sheet-creation': 'Wait for sheet creation to finish.',
        'blocked-persistence-prerequisite': 'Retry earlier failed saves first.',
        'sorting-history-too-large': 'This change is too large to undo.',
        'stale-history': 'The workbook has changed since this step. Undo or redo would overwrite those changes.',
        'history-save-failed': 'Could not confirm the undo or redo. Retry failed saves if available.',
      })[mutationFailure]} Your change was not applied.</p> : null}
      {recordReplay.error ? <p className="form-error" role="alert">Undo or redo could not be completed: {recordReplay.error}</p> : null}
      {recordReplay.unresolved ? <div role="status">The previous undo or redo needs confirmation before another history action.
        <button type="button" disabled={recordReplay.pending} onClick={commands.undo}>Confirm previous undo or redo</button>
      </div> : null}
      {recordDeletion.error ? <p className="form-error" role="alert">Deletion could not be completed: {recordDeletion.error}</p> : null}
      {recordDeletion.pending || recordDeletion.unresolved ? <div role="status">
        {recordDeletion.pending ? 'Confirming deletion. ' : null}
        {recordDeletion.unresolved ? <>The previous deletion needs confirmation before further conflicting changes.
          <button type="button" disabled={recordDeletion.pending} onClick={commands.confirmRecordDeletion}>Confirm previous deletion</button>
        </> : null}
      </div> : null}

      {demoOpen ? <LoadDemoWorkbookDialog kind={demoOpen} load={(onLoaded) => commands.loadDemoWorkbook(demoOpen, onLoaded)} onCancel={closeDemoDialog} onLoaded={() => {
        cancelActiveEdit(); clearSelection();
        setWorkspaceVersion((version) => version + 1);
        closeDemoDialog();
      }} /> : null}
      {functionsOpen ? <FunctionDialog workbook={workbook} functions={workbook.functions ?? []} saveStatus={saveStatus} hasPendingSaves={hasPendingSaves} onClose={() => { setFunctionsOpen(false); queueMicrotask(() => document.getElementById('functions-button')?.focus()); }} onRetry={commands.retryFailedSaves} onSave={async (draft, previousName) => { const submission = commands.setFunction(draft, previousName); return submission.result.ok ? submission.completion : submission.result; }} onDelete={async (name) => { const submission = commands.deleteFunction(name); return submission.result.ok ? submission.completion : submission.result; }} /> : null}
      {dataModelsOpen ? (
        <DataModelDialog
          formulaResults={formulaResults}
          models={Object.values(workbook.dataModels ?? {})}
          initialModelId={dataModelEditId}
          initialPropertyId={dataModelPropertyId}
          onCancel={() => { setDataModelsOpen(false); setDataModelEditId(undefined); setDataModelPropertyId(undefined); const restore = dataModelCloseFocus.current; dataModelCloseFocus.current = undefined; (restore ?? (() => document.getElementById('data-models-button')?.focus()))(); }}
          onRetryFailedSaves={commands.retryFailedSaves}
          onSave={async (model, isNew) => {
            const submission = isNew && !workbook.dataModels?.[model.id]
              ? commands.addDataModel(model)
              : commands.replaceModelDeclaration(model);
            if (!submission.result.ok) return submission.result;
            const result = await submission.completion;
            if (result.ok) { setDataModelsOpen(false); setDataModelEditId(undefined); setDataModelPropertyId(undefined); const restore = dataModelCloseFocus.current; dataModelCloseFocus.current = undefined; (restore ?? (() => document.getElementById('data-models-button')?.focus()))(); }
            return result;
          }}
          workbook={workbook}
        />
      ) : null}

      {pendingCreation ? (
        <CreateSheetDialog
          error={error}
          pendingCreation={pendingCreation}
          sheetName={sheetName}
          onCancel={closeDialog}
          onNameChange={(name) => {
            setSheetName(name);
            setError('');
          }}
          onSubmit={handleSubmit}
        />
      ) : null}

      {pendingRename ? (
        <RenameSheetDialog
          error={error}
          pendingRename={pendingRename}
          sheetName={sheetName}
          onCancel={closeDialog}
          onNameChange={(name) => {
            setSheetName(name);
            setError('');
          }}
          onSubmit={handleRenameSubmit}
        />
      ) : null}
    </main>
  );
}
