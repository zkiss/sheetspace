package com.sheetspace

class InMemoryWorkbookStore(
    initialWorkbook: WorkbookState = emptyWorkbookState(),
) : WorkbookStore {
    private val functionReceipts = mutableMapOf<String, Pair<String, String>>()

    override fun admitFunction(request: PreparedFunctionMutation, transform: (WorkbookState) -> FunctionMutationResult): StoredFunctionMutation = synchronized(this) {
        val receipt = functionReceipts[request.operationId]
        if (receipt != null) {
            if (receipt.first != request.fingerprint) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_FUNCTION)
            StoredFunctionMutation(workbook, receipt.second, true)
        } else {
            val result = transform(workbook)
            workbook = applyRevisions(workbook, result.workbook, null)
            functionReceipts[request.operationId] = request.fingerprint to result.committedIdentity
            StoredFunctionMutation(workbook, result.committedIdentity, false)
        }
    }
    override fun replayLifecycle(replay: PreparedLifecycleReplay): StoredLifecycleAdmission = error("Use SQLite for durable lifecycle history tests")
    private var workbook = initialWorkbook
    private val admissions = mutableMapOf<Pair<SheetId, RowId>, String>()

    private val retiredLifecycleSheets = mutableSetOf<SheetId>()
    private val lifecycleReceipts = mutableMapOf<String, Pair<String, String>>()

    override fun admitLifecycle(request: PreparedLifecycleAdmission, transform: (WorkbookState) -> WorkbookState): StoredLifecycleAdmission = synchronized(this) {
        val receipt = lifecycleReceipts[request.operationId]
        if (receipt != null) {
            if (receipt.first != request.fingerprint) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)
            StoredLifecycleAdmission(workbook, receipt.second, true)
        } else {
            val updated = transform(workbook)
            rejectCalculatedOverrides(workbook, updated)
            if ((updated.documents.keys - workbook.documents.keys).any { it in retiredLifecycleSheets }) {
                throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)
            }
            retiredLifecycleSheets.addAll(workbook.documents.keys - updated.documents.keys)
            workbook = applyRevisions(workbook, updated, null)
            val transition = java.util.UUID.randomUUID().toString()
            lifecycleReceipts[request.operationId] = request.fingerprint to transition
            StoredLifecycleAdmission(workbook, transition, false)
        }
    }

    override fun deleteRecord(request: PreparedRecordDeletion, transform: (WorkbookState) -> RecordAdmissionStages): StoredRecordAdmission =
        error("Use SQLite for durable record history tests")

    override fun replayDeletion(replay: PreparedDeletionReplay): StoredRecordAdmission = error("Use SQLite for durable record history tests")
    override fun replayRecord(replay: PreparedRecordReplay): StoredRecordAdmission = error("Use SQLite for durable record history tests")

    override fun admitRecord(sheetId: SheetId, rowId: RowId, fingerprint: String, transform: (WorkbookState) -> RecordAdmissionStages): StoredRecordAdmission = synchronized(this) {
        val key = sheetId to rowId
        val existing = admissions[key]
        if (existing != null) {
            if (existing != fingerprint) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
        } else {
            workbook = applyRevisions(workbook, transform(workbook).ordered, null)
            admissions[key] = fingerprint
        }
        StoredRecordAdmission(workbook, existing != null)
    }

    override fun loadManifest(): WorkbookManifest = synchronized(this) { workbook.manifest }

    override fun loadSheet(sheetId: SheetId): SheetDocument? =
        synchronized(this) { workbook.findSheet(sheetId) }

    override fun loadWorkbookBundle(): WorkbookState = synchronized(this) { workbook }

    override fun loadDataModels(): Map<String, DataModel> = synchronized(this) { workbook.dataModels }

    override fun saveWorkbook(workbook: WorkbookState) {
        require(workbook.manifest.version == WORKBOOK_SCHEMA_VERSION)
        synchronized(this) {
            this.workbook = workbook
        }
    }

    /** Plain content double; calculated-cell admission is decided by the application, not by this fake. */
    override fun writeCells(
        expectedRevisions: List<ExpectedSheetRevision>,
        writes: List<SheetCellWrite>,
    ): List<SheetDocument> = synchronized(this) {
        val order = writes.map(SheetCellWrite::sheetId).distinct()
        require(order.toSet() == expectedRevisions.map(ExpectedSheetRevision::sheetId).toSet())
        val current = order.associateWith { sheetId ->
            workbook.findSheet(SheetId(sheetId)) ?: throw NoSuchElementException("Sheet not found: $sheetId")
        }
        expectedRevisions.forEach { expected ->
            val sheet = current.getValue(expected.sheetId)
            if (sheet.revision != expected.revision) throw SheetRevisionConflict(expected.sheetId, expected.revision, sheet.revision)
        }
        var updatedWorkbook = workbook
        order.forEach { sheetId ->
            val sheet = current.getValue(sheetId)
            val updatedContent = writes.filter { it.sheetId == sheetId }.fold(sheet.tabularContent) { content, write ->
                content.addressOf(CellCoordinate(RowId(write.rowId), ColumnId(write.columnId)))
                    ?.let { address -> content.updateCell(address, write.raw) }
                    ?: throw IllegalArgumentException("Cell coordinate does not belong to sheet")
            }
            if (updatedContent != sheet.tabularContent) {
                updatedWorkbook = updatedWorkbook.replaceSheet(
                    sheet.updateTabularContent { updatedContent }.copy(revision = sheet.revision + 1),
                )
            }
        }
        workbook = updatedWorkbook
        order.map { workbook.documents.getValue(SheetId(it)) }
    }

    override fun writePresentation(expectedRevision: ExpectedSheetRevision, writes: List<AxisSizeWrite>, formatWrites: List<FormatWrite>): SheetDocument = synchronized(this) {
        val current = workbook.findSheet(SheetId(expectedRevision.sheetId)) ?: throw NoSuchElementException("Sheet not found")
        if (current.revision != expectedRevision.revision) throw SheetRevisionConflict(expectedRevision.sheetId, expectedRevision.revision, current.revision)
        if (writes.isEmpty() && formatWrites.isEmpty()) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_PRESENTATION)
        val sized = if (writes.isEmpty()) current.presentation else validatedPresentationWrites(current, writes)
        val formatted = if (formatWrites.isEmpty()) sized else validatedFormatWrites(current.copy(presentation = sized), formatWrites)
        val updated = current.copy(presentation = formatted, revision = current.revision + 1)
        workbook = workbook.replaceSheet(updated)
        updated
    }

    override fun updateSheetZOrder(writes: List<SheetZOrderWrite>): List<SheetDocument> = synchronized(this) {
        require(writes.isNotEmpty())
        require(writes.map { it.expectedRevision.sheetId }.distinct().size == writes.size)
        val current = workbook
        val currentSheets = writes.associateWith { write ->
            val expected = write.expectedRevision
            val sheet = current.findSheet(SheetId(expected.sheetId))
                ?: throw NoSuchElementException("Sheet not found: ${expected.sheetId}")
            if (sheet.revision != expected.revision) {
                throw SheetRevisionConflict(expected.sheetId, expected.revision, sheet.revision)
            }
            sheet
        }
        workbook = writes.fold(current) { updated, write ->
            val sheet = currentSheets.getValue(write)
            updated.replaceSheet(
                sheet.updateFrame { frame -> frame.update(zIndex = write.zIndex) }
                    .copy(revision = sheet.revision + 1),
            )
        }
        writes.map { workbook.documents.getValue(SheetId(it.expectedRevision.sheetId)) }
    }

    override fun updateWorkbook(
        expectedRevision: ExpectedSheetRevision?,
        transform: (WorkbookState) -> WorkbookState,
    ): WorkbookState = synchronized(this) {
        val current = workbook
        val updated = transform(current)
        workbook = applyRevisions(current, updated, expectedRevision)
        workbook
    }

    private fun applyRevisions(
        current: WorkbookState,
        updated: WorkbookState,
        expected: ExpectedSheetRevision?,
    ): WorkbookState {
        if (expected != null) {
            val currentSheet = current.findSheet(SheetId(expected.sheetId))
            if (currentSheet != null && currentSheet.revision != expected.revision) {
                throw SheetRevisionConflict(expected.sheetId, expected.revision, currentSheet.revision)
            }
        }
        return updated.copy(
            documents = updated.documents.mapValues { (sheetId, updatedSheet) ->
                val currentSheet = current.documents[sheetId]
                if (currentSheet != null && currentSheet != updatedSheet) {
                    updatedSheet.copy(revision = currentSheet.revision + 1)
                } else {
                    updatedSheet
                }
            },
        )
    }
}

class StatefulFakeWorkbookApplication(
    store: InMemoryWorkbookStore = InMemoryWorkbookStore(),
) : WorkbookApplication by DefaultWorkbookApplication(store)

internal fun WorkbookApplication.writeOneCell(sheetId: String, address: String, raw: String, revision: Long): SheetDocument {
    val sheet = loadSheet(sheetId)
    val coordinate = sheet.tabularContent.coordinateAt(address) ?: error("Unknown test address: $address")
    return writeCells(
        CellPatchCommand(
            listOf(ExpectedSheetRevision(sheetId, revision)),
            listOf(SheetCellWrite(sheetId, coordinate.rowId.value, coordinate.columnId.value, raw)),
        ),
    ).single()
}

internal fun SheetDocument.cellWrite(address: String, raw: String): SheetCellWrite {
    val coordinate = tabularContent.coordinateAt(address) ?: error("Unknown test address: $address")
    return SheetCellWrite(id.value, coordinate.rowId.value, coordinate.columnId.value, raw)
}

fun WorkbookApplication.saveModelLifecycle(before: WorkbookState, after: WorkbookState): WorkbookState =
    saveModelLifecycle(ModelLifecycleRequest(
        java.util.UUID.nameUUIDFromBytes((before.toString() + after.toString()).toByteArray()).toString(),
        WorkbookReadTransportAdapter.bundle(before), WorkbookReadTransportAdapter.bundle(after),
    )).workbook.toLifecycleWorkbook()

internal fun WorkbookApplication.changeModelDeclaration(model: DataModel): WorkbookState {
    val before = loadWorkbookBundle()
    return saveModelLifecycle(before, before.copy(dataModels = before.dataModels + (model.id to model)))
}
