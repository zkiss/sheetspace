package com.sheetspace

enum class WorkbookApplicationError {
    SHEET_NOT_FOUND,
    SHEET_NAME_REQUIRED,
    SHEET_NAME_DUPLICATE,
    SHEET_UPDATE_REQUIRED,
    INVALID_SHEET_POSITION,
    INVALID_SHEET_FRAME_SIZE,
    INVALID_SHEET_VISUAL_SCALE,
    INVALID_SHEET_Z_INDEX,
    SHEET_Z_ORDER_UPDATE_REQUIRED,
    DUPLICATE_SHEET_Z_ORDER_UPDATE,
    EMPTY_CELL_PATCH,
    DUPLICATE_CELL_WRITE,
    DUPLICATE_SHEET_REVISION,
    INVALID_CELL_COORDINATE,
    INVALID_CELL_PATCH,
    CALCULATED_CELL_WRITE,
    INVALID_SHEET_PRESENTATION,
    INVALID_MODEL_LIFECYCLE,
    MODEL_LIFECYCLE_CONFLICT,
    BOUND_SHEET_STRUCTURE,
    INVALID_MODEL_RECORD,
    INVALID_AXIS_ORDER,
    INVALID_SORTING,
    INVALID_FUNCTION,
}

class WorkbookApplicationException(
    val error: WorkbookApplicationError,
    val sheetId: String? = null,
) : RuntimeException("Workbook operation rejected: $error")

interface WorkbookApplication {
    fun admitFunctionWrite(request: FunctionWriteRequest): FunctionMutationResponse
    fun admitFunctionDelete(request: FunctionDeleteRequest): FunctionMutationResponse
    fun deleteScopedRecord(sheetId: String, rowId: String, request: ScopedRecordDeletionRequest): ScopedRecordResponse
    fun admitScopedRecord(sheetId: String, request: ScopedRecordAdmissionRequest): ScopedRecordResponse
    fun reorderAxis(sheetId: String, expectedRevision: Long, axis: String, order: List<String>): SheetDocument
    fun saveScopedLifecycle(request: ScopedLifecycleRequest): ScopedLifecycleResponse
    fun loadWorkbookBundle(): WorkbookState

    fun loadSheet(sheetId: String): SheetDocument

    fun createSheet(command: CreateSheetCommand): SheetDocument

    fun createSheetWithReceipt(command: CreateSheetCommand): SheetCreationResult

    fun updateSheet(sheetId: String, expectedRevision: Long, command: UpdateSheetCommand): SheetDocument

    fun writePresentation(sheetId: String, expectedRevision: Long, writes: List<AxisSizeWrite>, formatWrites: List<FormatWrite> = emptyList()): SheetDocument

    fun updateSheetZOrder(updates: List<SheetZOrderUpdate>): List<SheetDocument>


    /** Ordinary content editing; a target owned by a calculated property is rejected before any write. */
    fun writeCells(command: CellPatchCommand): List<SheetDocument>

    fun appendRow(sheetId: String, expectedRevision: Long): RowAppendResult

    fun appendColumn(sheetId: String, expectedRevision: Long): ColumnAppendResult


}

class DefaultWorkbookApplication(
    private val store: WorkbookStore,
) : WorkbookApplication {
    private val functionMutations = FunctionMutations(store)
    override fun admitFunctionWrite(request: FunctionWriteRequest) = functionMutations.admitFunctionWrite(request)
    override fun admitFunctionDelete(request: FunctionDeleteRequest) = functionMutations.admitFunctionDelete(request)
    override fun reorderAxis(sheetId: String, expectedRevision: Long, axis: String, order: List<String>): SheetDocument =
        updateExistingSheet(sheetId, expectedRevision) { workbook, sheet ->
            val content = sheet.tabularContent
            val existing = when (axis) {
                "row" -> content.rows.map(RowId::value)
                "column" -> {
                    if (sheet.modelId != null) throw WorkbookApplicationException(WorkbookApplicationError.BOUND_SHEET_STRUCTURE)
                    content.columns.map(ColumnId::value)
                }
                else -> throw WorkbookApplicationException(WorkbookApplicationError.INVALID_AXIS_ORDER)
            }
            if (order.size != existing.size || order.toSet() != existing.toSet()) {
                throw WorkbookApplicationException(WorkbookApplicationError.INVALID_AXIS_ORDER)
            }
            if (order == existing) return@updateExistingSheet workbook
            val updated = if (axis == "row") {
                TabularContent(order.map(::RowId), content.columns, content.cellContents)
            } else {
                TabularContent(content.rows, order.map(::ColumnId), content.cellContents)
            }
            workbook.replaceSheet(sheet.copy(content = updated))
        }
    override fun saveScopedLifecycle(request: ScopedLifecycleRequest): ScopedLifecycleResponse {
        val result = store.mutateLifecycle { current -> applyScopedLifecycle(current, request) }
        return ScopedLifecycleResponse(
            sheets = (request.documents.map { it.id } + request.sheetDeltas.map { it.sheetId }).map { id -> SheetRevisionResponse(id, result.documents.getValue(SheetId(id)).revision) },
            deletedSheetIds = request.deletedSheetIds,
            modelRevisions = request.dataModels.associate { it.id to result.modelRevisions.getValue(it.id) },
            deletedModelIds = request.deletedModelIds,
            membershipRevision = if (request.sheetIds == null) null else result.manifest.revision,
            functionRevisions = if (request.functions == null) null else result.functionRevisions,
        )
    }
    override fun loadWorkbookBundle(): WorkbookState = store.loadWorkbookBundle()

    override fun loadSheet(sheetId: String): SheetDocument =
        store.loadSheet(SheetId(sheetId))
            ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND)

    override fun createSheet(command: CreateSheetCommand): SheetDocument {
        val result = createSheetWithReceipt(command)
        return result.workbook.documents.getValue(result.sheetId)
    }

    override fun createSheetWithReceipt(command: CreateSheetCommand): SheetCreationResult {
        validateFrameCommand(command.position, command.frameSize, command.visualScale, command.zIndex)

        lateinit var createdSheet: SheetDocument
        val updated = store.updateWorkbook { workbook ->
            if (command.expectedMembershipRevision != workbook.manifest.revision) {
                throw WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT)
            }
            createdSheet = when (
                val result = createSheetDocument(
                    name = command.name,
                    existingSheets = workbook.documents.values,
                    position = command.position,
                    frameSize = command.frameSize,
                    visualScale = command.visualScale,
                    zIndex = command.zIndex,
                )
            ) {
                is SheetNameResult.Valid -> result.value
                is SheetNameResult.Invalid -> throw WorkbookApplicationException(result.reason.applicationError)
            }
            workbook.addSheet(createdSheet)
        }
        return SheetCreationResult(createdSheet.id, updated)
    }

    override fun updateSheet(
        sheetId: String,
        expectedRevision: Long,
        command: UpdateSheetCommand,
    ): SheetDocument {
        loadSheet(sheetId)
        if (
            command.name == null &&
            command.position == null &&
            command.frameSize == null &&
            command.visualScale == null
        ) {
            throw WorkbookApplicationException(WorkbookApplicationError.SHEET_UPDATE_REQUIRED)
        }
        validateOptionalFrameCommand(command.position, command.frameSize, command.visualScale)

        return updateExistingSheet(sheetId, expectedRevision) { workbook, current ->
            val renamed = if (command.name == null) {
                current
            } else {
                when (
                    val result = validateSheetName(
                        command.name,
                        workbook.documents.values,
                        current.id,
                    )
                ) {
                    is SheetNameResult.Valid -> current.rename(result.value)
                    is SheetNameResult.Invalid -> throw WorkbookApplicationException(result.reason.applicationError)
                }
            }
            workbook.replaceSheet(
                renamed.updateFrame { frame ->
                    frame.update(
                        position = command.position,
                        size = command.frameSize,
                        visualScale = command.visualScale,
                    )
                },
            )
        }
    }

    override fun writePresentation(sheetId: String, expectedRevision: Long, writes: List<AxisSizeWrite>, formatWrites: List<FormatWrite>): SheetDocument {
        loadSheet(sheetId)
        return store.writePresentation(ExpectedSheetRevision(sheetId, expectedRevision), writes, formatWrites)
    }

    override fun updateSheetZOrder(updates: List<SheetZOrderUpdate>): List<SheetDocument> {
        if (updates.isEmpty()) throw WorkbookApplicationException(WorkbookApplicationError.SHEET_Z_ORDER_UPDATE_REQUIRED)
        if (updates.map(SheetZOrderUpdate::sheetId).distinct().size != updates.size) {
            throw WorkbookApplicationException(WorkbookApplicationError.DUPLICATE_SHEET_Z_ORDER_UPDATE)
        }
        updates.forEach { update ->
            loadSheet(update.sheetId)
            if (update.zIndex < 1) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_Z_INDEX)
        }
        return store.updateSheetZOrder(
            updates.map { update ->
                SheetZOrderWrite(
                    expectedRevision = ExpectedSheetRevision(update.sheetId, update.expectedRevision),
                    zIndex = update.zIndex,
                )
            },
        )
    }

    override fun writeCells(command: CellPatchCommand): List<SheetDocument> {
        validateCellPatch(command)
        val sheetsById = command.cells.map(SheetCellWrite::sheetId).distinct().associateWith { sheetId -> loadSheet(sheetId) }
        command.cells.forEach { write ->
            val sheet = sheetsById.getValue(write.sheetId)
            if (RowId(write.rowId) !in sheet.tabularContent.rows || ColumnId(write.columnId) !in sheet.tabularContent.columns) {
                throw WorkbookApplicationException(WorkbookApplicationError.INVALID_CELL_COORDINATE)
            }
        }
        command.expectedRevisions.forEach { expected -> loadSheet(expected.sheetId) }
        val dataModels = store.loadDataModels()
        command.cells.forEach { write ->
            val sheet = sheetsById.getValue(write.sheetId)
            if (ColumnId(write.columnId) in calculatedModelColumns(sheet, dataModels)) {
                throw WorkbookApplicationException(WorkbookApplicationError.CALCULATED_CELL_WRITE)
            }
        }
        return store.writeCells(command.expectedRevisions, command.cells)
    }

    override fun appendRow(sheetId: String, expectedRevision: Long): RowAppendResult {
        val sheet = updateExistingSheet(sheetId, expectedRevision) { workbook, current ->
            if (current.modelId != null) throw WorkbookApplicationException(WorkbookApplicationError.BOUND_SHEET_STRUCTURE)
            val appended = current.updateTabularContent(TabularContent::appendRow)
            val provisional = workbook.replaceSheet(appended)
            provisional.replaceSheet(materializeCalculatedRow(provisional, appended, appended.tabularContent.rows.last()))
        }
        return RowAppendResult(sheet, sheet.tabularContent.rows.last())
    }

    override fun appendColumn(sheetId: String, expectedRevision: Long): ColumnAppendResult {
        val sheet = updateExistingSheet(sheetId, expectedRevision) { workbook, current ->
            if (current.modelId != null) throw WorkbookApplicationException(WorkbookApplicationError.BOUND_SHEET_STRUCTURE)
            workbook.replaceSheet(current.updateTabularContent(TabularContent::appendColumn))
        }
        return ColumnAppendResult(sheet, sheet.tabularContent.columns.last())
    }

    override fun admitScopedRecord(sheetId: String, request: ScopedRecordAdmissionRequest): ScopedRecordResponse {
        val id = SheetId(recordIdentity(sheetId))
        val row = RowId(recordIdentity(request.rowId))
        val values = request.values.entries.associate { recordIdentity(it.key) to it.value }
        if (values.size != request.values.size) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
        val orders = normalizeRecordOrders(request.rowOrders)
        lateinit var before: WorkbookState
        val after = store.mutateRecord { current ->
            before = current
            val sheet = current.findSheet(id) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND, id.value)
            val model = requireRecordScope(current, sheet, orders, request.guards)
            applyRecordAdmission(current, sheet, model, row, values, orders)
        }
        return scopedRecordResponse(before, after, id, row, true)
    }

    override fun deleteScopedRecord(sheetId: String, rowId: String, request: ScopedRecordDeletionRequest): ScopedRecordResponse {
        val id = SheetId(recordIdentity(sheetId))
        val row = RowId(recordIdentity(rowId))
        val orders = normalizeRecordOrders(request.rowOrders)
        lateinit var before: WorkbookState
        val after = store.mutateRecord { current ->
            before = current
            val sheet = current.findSheet(id) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND, id.value)
            requireRecordScope(current, sheet, orders, request.guards)
            deleteRecordState(current, id, row, orders)
        }
        return scopedRecordResponse(before, after, id, row, false)
    }

    private fun updateExistingSheet(
        sheetId: String,
        expectedRevision: Long,
        transform: (WorkbookState, SheetDocument) -> WorkbookState,
    ): SheetDocument {
        val id = SheetId(sheetId)
        val updated = store.updateWorkbook(ExpectedSheetRevision(sheetId, expectedRevision)) { workbook ->
            val current = workbook.findSheet(id)
                ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND)
            transform(workbook, current)
        }
        return updated.documents.getValue(id)
    }
}

private fun validateCellPatch(command: CellPatchCommand) {
    if (command.cells.isEmpty()) throw WorkbookApplicationException(WorkbookApplicationError.EMPTY_CELL_PATCH)
    if (command.cells.any { write ->
            write.sheetId.toUuidBytesOrNull() == null ||
                write.rowId.toUuidBytesOrNull() == null ||
                write.columnId.toUuidBytesOrNull() == null
        }
    ) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_CELL_PATCH)
    if (command.expectedRevisions.any { it.sheetId.toUuidBytesOrNull() == null || it.revision < 0 }) {
        throw WorkbookApplicationException(WorkbookApplicationError.INVALID_CELL_PATCH)
    }
    if (command.cells.map { Triple(it.sheetId, it.rowId, it.columnId) }.distinct().size != command.cells.size) {
        throw WorkbookApplicationException(WorkbookApplicationError.DUPLICATE_CELL_WRITE)
    }
    if (command.expectedRevisions.map(ExpectedSheetRevision::sheetId).distinct().size != command.expectedRevisions.size) {
        throw WorkbookApplicationException(WorkbookApplicationError.DUPLICATE_SHEET_REVISION)
    }
    val touchedSheetIds = command.cells.map(SheetCellWrite::sheetId).distinct()
    if (command.expectedRevisions.map(ExpectedSheetRevision::sheetId).toSet() != touchedSheetIds.toSet()) {
        throw WorkbookApplicationException(WorkbookApplicationError.INVALID_CELL_PATCH)
    }
}

internal fun isValidDataModel(model: DataModel): Boolean {
    if (model.id.toUuidBytesOrNull() == null || model.name.isBlank()) return false
    if (model.columns.map(ModelColumn::id).distinct().size != model.columns.size) return false
    if (model.columns.map { it.name.trim() }.distinct().size != model.columns.size) return false
    return model.columns.all { column ->
        column.id.toUuidBytesOrNull() != null && column.name.isNotBlank() &&
            (column !is CalculatedModelColumn || column.formula.isNotBlank())
    }
}

private fun validateFrameCommand(
    position: WorkspacePosition,
    frameSize: SheetFrameSize,
    visualScale: Double,
    zIndex: Int?,
) {
    if (!position.isValid()) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_POSITION)
    if (!frameSize.isValid()) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_FRAME_SIZE)
    if (!isValidSheetVisualScale(visualScale)) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_VISUAL_SCALE)
    if (zIndex != null && zIndex < 1) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_Z_INDEX)
}

private fun validateOptionalFrameCommand(
    position: WorkspacePosition?,
    frameSize: SheetFrameSize?,
    visualScale: Double?,
) {
    if (position?.isValid() == false) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_POSITION)
    if (frameSize?.isValid() == false) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_FRAME_SIZE)
    if (visualScale != null && !isValidSheetVisualScale(visualScale)) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_VISUAL_SCALE)
}

private val SheetNameError.applicationError: WorkbookApplicationError
    get() = when (this) {
        SheetNameError.EMPTY -> WorkbookApplicationError.SHEET_NAME_REQUIRED
        SheetNameError.DUPLICATE -> WorkbookApplicationError.SHEET_NAME_DUPLICATE
    }
