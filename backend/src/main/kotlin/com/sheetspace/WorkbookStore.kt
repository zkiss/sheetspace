package com.sheetspace

data class ExpectedSheetRevision(
    val sheetId: String,
    val revision: Long,
)

class SheetRevisionConflict(
    val sheetId: String,
    val expectedRevision: Long,
    val actualRevision: Long,
) : RuntimeException("Sheet $sheetId revision conflict: expected $expectedRevision, actual $actualRevision")

data class CellWrite(
    val coordinate: CellCoordinate,
    val content: String,
)

data class SheetCellWrite(
    val sheetId: String,
    val rowId: String,
    val columnId: String,
    val raw: String,
)

data class SheetZOrderWrite(
    val expectedRevision: ExpectedSheetRevision,
    val zIndex: Int,
)

interface WorkbookStore {
    fun updateFunction(transform: (WorkbookState) -> FunctionMutationResult): WorkbookState = updateWorkbook { transform(it).workbook }
    fun admitFunction(request: PreparedFunctionMutation, transform: (WorkbookState) -> FunctionMutationResult): StoredFunctionMutation
    fun replayLifecycle(replay: PreparedLifecycleReplay): StoredLifecycleAdmission
    /** Validate calculated-cell changes against the current workbook in the transaction that saves them. */
    fun admitLifecycle(request: PreparedLifecycleAdmission, transform: (WorkbookState) -> WorkbookState): StoredLifecycleAdmission
    fun deleteRecord(request: PreparedRecordDeletion, transform: (WorkbookState) -> RecordAdmissionStages): StoredRecordAdmission
    fun replayDeletion(replay: PreparedDeletionReplay): StoredRecordAdmission
    fun replayRecord(replay: PreparedRecordReplay): StoredRecordAdmission
    fun admitRecord(sheetId: SheetId, rowId: RowId, fingerprint: String, transform: (WorkbookState) -> RecordAdmissionStages): StoredRecordAdmission
    fun loadManifest(): WorkbookManifest

    fun loadSheet(sheetId: SheetId): SheetDocument?

    fun loadWorkbookBundle(): WorkbookState

    fun loadDataModels(): Map<String, DataModel>

    fun saveWorkbook(workbook: WorkbookState)

    fun writeCells(expectedRevisions: List<ExpectedSheetRevision>, writes: List<SheetCellWrite>): List<SheetDocument>

    fun writePresentation(expectedRevision: ExpectedSheetRevision, writes: List<AxisSizeWrite>, formatWrites: List<FormatWrite> = emptyList()): SheetDocument

    fun updateSheetZOrder(writes: List<SheetZOrderWrite>): List<SheetDocument>

    fun updateWorkbook(
        expectedRevision: ExpectedSheetRevision? = null,
        transform: (WorkbookState) -> WorkbookState,
    ): WorkbookState
}
