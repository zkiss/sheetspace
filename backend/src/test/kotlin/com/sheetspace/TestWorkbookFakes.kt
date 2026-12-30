package com.sheetspace

class InMemoryWorkbookStore(
    initialWorkbook: WorkbookState = emptyWorkbookState(),
) : WorkbookStore {
    private var workbook = seedResourceRevisions(initialWorkbook)

    override fun mutateLifecycle(transform: (WorkbookState) -> WorkbookState): WorkbookState = synchronized(this) {
        val updated = transform(workbook)
        rejectCalculatedOverrides(workbook, updated, allowNewCanonicalInstances = true)
        workbook = applyRevisions(workbook, updated, null)
        workbook
    }

    override fun mutateRecord(transform: (WorkbookState) -> RecordAdmissionStages): WorkbookState = synchronized(this) {
        val stages = transform(workbook)
        rejectCalculatedOverrides(workbook, stages.appended)
        if (stages.appended !== stages.ordered) rejectCalculatedOverrides(stages.appended, stages.ordered)
        workbook = applyRevisions(workbook, stages.ordered, null)
        workbook
    }


    override fun loadSheet(sheetId: SheetId): SheetDocument? =
        synchronized(this) { workbook.findSheet(sheetId) }

    override fun loadWorkbookBundle(): WorkbookState = synchronized(this) { workbook }

    override fun loadDataModels(): Map<String, DataModel> = synchronized(this) { workbook.dataModels }

    fun seedWorkbook(workbook: WorkbookState) {
        require(workbook.manifest.version == WORKBOOK_SCHEMA_VERSION)
        synchronized(this) {
            this.workbook = seedResourceRevisions(workbook)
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
            modelRevisions = updated.dataModels.mapValues { (id, model) ->
                val old = current.dataModels[id]
                if (old == null) 0L else (current.modelRevisions[id] ?: 0L) + if (old == model) 0 else 1
            },
            functionRevisions = updated.functions.associate { function ->
                function.name to (updated.functionRevisions[function.name] ?: current.functionRevisions[function.name] ?: FunctionRevision(java.util.UUID.randomUUID().toString(), 0))
            },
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

fun WorkbookApplication.saveModelLifecycle(before: WorkbookState, after: WorkbookState): WorkbookState {
    saveScopedLifecycle(scopedLifecycleForTest(before, after))
    return loadWorkbookBundle()
}

internal fun WorkbookApplication.setFunction(before: WorkbookState, declaration: CustomFunction, previousName: String?): WorkbookState {
    val old = previousName?.let { name -> before.functions.find { it.name.equals(name, ignoreCase = true) } }
    admitFunctionWrite(FunctionWriteRequest(declaration, previousName, old?.let { before.functionRevisions[it.name] }))
    return loadWorkbookBundle()
}

internal fun WorkbookApplication.deleteFunction(before: WorkbookState, name: String): WorkbookState {
    val old = before.functions.first { it.name.equals(name, ignoreCase = true) }
    admitFunctionDelete(FunctionDeleteRequest(old.name, before.functionRevisions.getValue(old.name)))
    return loadWorkbookBundle()
}

internal fun sameWorkbookContent(left: WorkbookState, right: WorkbookState): Boolean = semanticSnapshot(left) == semanticSnapshot(right)

internal fun reconcileModelLifecycle(current: WorkbookState, before: WorkbookState, after: WorkbookState): WorkbookState {
    val seeded = seedResourceRevisions(current)
    val expected = before.copy(modelRevisions = before.dataModels.keys.associateWith { before.modelRevisions[it] ?: 0 },
        functionRevisions = before.functions.associate { function -> function.name to (before.functionRevisions[function.name] ?: seeded.functionRevisions[function.name] ?: FunctionRevision("00000000-0000-0000-0000-000000000000", 0)) })
    val result = applyScopedLifecycle(seeded, scopedLifecycleForTest(expected, after))
    return result.copy(modelRevisions = emptyMap(), functionRevisions = emptyMap())
}

internal fun WorkbookApplication.changeModelDeclaration(model: DataModel): WorkbookState {
    val before = loadWorkbookBundle()
    return saveModelLifecycle(before, before.copy(dataModels = before.dataModels + (model.id to model)))
}

private fun seedResourceRevisions(workbook: WorkbookState): WorkbookState = workbook.copy(
    modelRevisions = workbook.dataModels.keys.associateWith { workbook.modelRevisions[it] ?: 0L },
    functionRevisions = workbook.functions.associate { function -> function.name to (workbook.functionRevisions[function.name] ?: FunctionRevision(java.util.UUID.randomUUID().toString(), 0)) },
)

internal fun scopedLifecycleForTest(before: WorkbookState, after: WorkbookState): ScopedLifecycleRequest {
    val changed = after.documents.filter { (id, sheet) -> before.documents[id]?.copy(revision = 0) != sheet.copy(revision = 0) }.values
    val deltas = mutableListOf<ScopedSheetDelta>()
    val documents = mutableListOf<SheetDocumentResponse>()
    changed.forEach { sheet ->
        val old = before.documents[sheet.id]
        val canDelta = canUseDelta(old, sheet)
        if (!canDelta) documents.add(WorkbookReadTransportAdapter.sheetDocument(sheet))
        else {
            val oldContent = old!!.tabularContent
            val newContent = sheet.tabularContent
            val cells = (oldContent.cellContents.keys + newContent.cellContents.keys).mapNotNull { coordinate ->
                val oldValue = oldContent.cellContents[coordinate]
                val newValue = newContent.cellContents[coordinate]
                if (oldValue == newValue) null else CellContentResponse(coordinate.rowId.value, coordinate.columnId.value, newValue ?: "")
            }
            deltas.add(ScopedSheetDelta(sheet.id.value, cells, if (old.name != sheet.name) sheet.name else null,
                if (old.columnNames != sheet.columnNames) sheet.columnNames else null,
                if (oldContent.rows != newContent.rows) newContent.rows.map(RowId::value) else null,
                if (oldContent.columns != newContent.columns) newContent.columns.map(ColumnId::value) else null,
                if (old.sorting != sheet.sorting) sheet.sorting else null))
        }
    }
    val deletedSheets = before.documents.keys.filterNot(after.documents::containsKey).map(SheetId::value)
    val models = after.dataModels.filter { (id, model) -> before.dataModels[id] != model }.values
    val deletedModels = before.dataModels.keys.filterNot(after.dataModels::containsKey)
    return ScopedLifecycleRequest(
        guards = allResourceGuardsForTest(before),
        documents = documents, sheetDeltas = deltas, deletedSheetIds = deletedSheets,
        dataModels = models.map { WorkbookReadTransportAdapter.dataModel(it, before.modelRevisions[it.id] ?: 0) }, deletedModelIds = deletedModels,
        sheetIds = if (before.manifest.sheetIds != after.manifest.sheetIds) after.manifest.sheetIds.map(SheetId::value) else null,
        functions = if (before.functions != after.functions) after.functions else null,
    )
}

internal fun allResourceGuardsForTest(before: WorkbookState): ResourceRevisionGuards = ResourceRevisionGuards(
    sheets = before.documents.values.map { ResourceRevision(it.id.value, it.revision) },
    models = before.dataModels.keys.map { ResourceRevision(it, before.modelRevisions[it] ?: 0) },
    functions = before.functionRevisions.map { (name, version) -> ExpectedFunctionRevision(name, version) },
    membership = before.manifest.revision,
)

internal fun WorkbookApplication.deleteSheet(sheetId: String, expectedRevision: Long) {
    val current = loadWorkbookBundle()
    val id = SheetId(sheetId)
    val sheet = current.findSheet(id) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND)
    val guarded = current.replaceSheet(sheet.copy(revision = expectedRevision))
    val after = materializeDerivedContents(current.removeSheet(id))
    saveScopedLifecycle(scopedLifecycleForTest(guarded, after))
}

data class RecordAdmissionRequest(val rowId: String, val values: Map<String, String>, val before: WorkbookBundleResponse, val rowOrders: List<RecordRowOrder> = emptyList())
data class RecordAdmissionResult(val rowId: RowId, val workbook: WorkbookState)
data class RecordDeletionRequest(val before: WorkbookBundleResponse, val rowOrders: List<RecordRowOrder> = emptyList())
data class RecordDeletionResult(val rowId: String, val workbook: WorkbookBundleResponse)
data class PreparedRecordDeletion(val sheetId: SheetId, val rowId: RowId, val guards: ResourceRevisionGuards, val orders: List<RecordRowOrder>)

internal fun WorkbookApplication.admitRecord(sheetId: String, expectedRevision: Long, rowId: String, values: Map<String, String>, before: WorkbookBundleResponse, rowOrders: List<RecordRowOrder> = emptyList()): RecordAdmissionResult {
    val guards = allResourceGuardsForTest(before.toLifecycleWorkbook())
    val revised = guards.copy(sheets = guards.sheets.map { if (it.id.equals(sheetId, ignoreCase = true)) it.copy(revision = expectedRevision) else it })
    val response = admitScopedRecord(sheetId, ScopedRecordAdmissionRequest(rowId, values, revised, rowOrders))
    return RecordAdmissionResult(RowId(response.rowId), loadWorkbookBundle())
}

internal fun WorkbookApplication.deleteRecord(sheetId: String, rowId: String, request: RecordDeletionRequest): RecordDeletionResult {
    val response = deleteScopedRecord(sheetId, rowId, ScopedRecordDeletionRequest(allResourceGuardsForTest(request.before.toLifecycleWorkbook()), request.rowOrders))
    return RecordDeletionResult(response.rowId, WorkbookReadTransportAdapter.bundle(loadWorkbookBundle()))
}

internal fun prepareRecordDeletion(sheetId: String, rowId: String, request: RecordDeletionRequest): PreparedRecordDeletion =
    PreparedRecordDeletion(SheetId(recordIdentity(sheetId)), RowId(recordIdentity(rowId)), allResourceGuardsForTest(request.before.toLifecycleWorkbook()), normalizeRecordOrders(request.rowOrders))

internal fun deleteRecord(current: WorkbookState, request: PreparedRecordDeletion): RecordAdmissionStages {
    val seeded = seedResourceRevisions(current)
    val sheet = seeded.findSheet(request.sheetId) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND, request.sheetId.value)
    requireRecordScope(seeded, sheet, request.orders, request.guards)
    return deleteRecordState(seeded, request.sheetId, request.rowId, request.orders)
}

private fun canUseDelta(old: SheetDocument?, sheet: SheetDocument): Boolean =
    old != null && old.tabularContent.rows.toSet() == sheet.tabularContent.rows.toSet() &&
        old.tabularContent.columns.toSet() == sheet.tabularContent.columns.toSet() &&
        old.copy(name = sheet.name, columnNames = sheet.columnNames, sorting = sheet.sorting, content = sheet.content, revision = 0) == sheet.copy(revision = 0)

internal fun withInitialModelRevisions(workbook: WorkbookState): WorkbookState =
    workbook.copy(modelRevisions = workbook.dataModels.keys.associateWith { workbook.modelRevisions[it] ?: 0L })
