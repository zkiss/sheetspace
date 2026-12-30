package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class ScopedSheetDelta(
    val sheetId: String,
    val cells: List<CellContentResponse> = emptyList(),
    val name: String? = null,
    val columnNames: Map<String, String>? = null,
    val rows: List<String>? = null,
    val columns: List<String>? = null,
    val sorting: List<SortCriterion>? = null,
)

@Serializable
data class ScopedLifecycleRequest(
    val guards: ResourceRevisionGuards,
    val documents: List<SheetDocumentResponse> = emptyList(),
    val sheetDeltas: List<ScopedSheetDelta> = emptyList(),
    val deletedSheetIds: List<String> = emptyList(),
    val dataModels: List<DataModelResponse> = emptyList(),
    val deletedModelIds: List<String> = emptyList(),
    val sheetIds: List<String>? = null,
    val functions: List<CustomFunction>? = null,
)

@Serializable
data class ScopedLifecycleResponse(
    val sheets: List<SheetRevisionResponse>,
    val deletedSheetIds: List<String>,
    val modelRevisions: Map<String, Long>,
    val deletedModelIds: List<String>,
    val membershipRevision: Long? = null,
    val functionRevisions: Map<String, FunctionRevision>? = null,
)

private fun invalidLifecycle() = WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)

private fun canonical(id: String) = id.toUuidBytesOrNull()?.toUuidString() == id

private fun validDocumentIds(document: SheetDocumentResponse): Boolean =
    canonical(document.id) && document.modelId?.let(::canonical) != false &&
        document.content.rows.all(::canonical) && document.content.columns.all(::canonical) &&
        document.content.cells.all { canonical(it.rowId) && canonical(it.columnId) } &&
        document.modelColumnBindings.all { (property, column) -> canonical(property) && canonical(column) } &&
        document.columnNames.keys.all(::canonical) && document.modelFormulaBindings?.keys?.all(::canonical) != false

private fun validDeltaIds(delta: ScopedSheetDelta): Boolean =
    canonical(delta.sheetId) && delta.cells.all { canonical(it.rowId) && canonical(it.columnId) } &&
        delta.rows?.all(::canonical) != false && delta.columns?.all(::canonical) != false &&
        delta.columnNames?.keys?.all(::canonical) != false

private fun validateScopedIds(request: ScopedLifecycleRequest) {
    if (request.documents.any { !validDocumentIds(it) } ||
        request.dataModels.any { it.revision < 0 || !canonical(it.id) || it.columns.any { column -> !canonical(column.id) } } ||
        request.deletedSheetIds.any { !canonical(it) } || request.deletedModelIds.any { !canonical(it) } ||
        request.sheetIds?.any { !canonical(it) } == true || request.sheetDeltas.any { !validDeltaIds(it) }) throw invalidLifecycle()
}

private fun validateScopedChanges(current: WorkbookState, request: ScopedLifecycleRequest) {
    val documentIds = request.documents.map { it.id }
    val modelIds = request.dataModels.map { it.id }
    val deltaIds = request.sheetDeltas.map { it.sheetId }
    if (deltaIds.distinct().size != deltaIds.size || deltaIds.any { it in documentIds || it in request.deletedSheetIds || SheetId(it) !in current.documents } ||
        documentIds.distinct().size != documentIds.size || modelIds.distinct().size != modelIds.size ||
        request.deletedSheetIds.distinct().size != request.deletedSheetIds.size || request.deletedModelIds.distinct().size != request.deletedModelIds.size ||
        documentIds.any { it in request.deletedSheetIds } || modelIds.any { it in request.deletedModelIds }) throw invalidLifecycle()
}

private fun requireScopedGuards(current: WorkbookState, request: ScopedLifecycleRequest): Boolean {
    val documentIds = request.documents.map { it.id }
    val deltaIds = request.sheetDeltas.map { it.sheetId }
    val modelIds = request.dataModels.map { it.id }
    val changedModels = (modelIds + request.deletedModelIds).toSet()
    val requiredSheets = (documentIds + deltaIds + request.deletedSheetIds).filter { SheetId(it) in current.documents }.toMutableSet()
    current.documents.values.filter { it.modelId?.let(changedModels::contains) == true }.forEach { requiredSheets.add(it.id.value) }
    val oldModels = (documentIds + deltaIds + request.deletedSheetIds).mapNotNull { current.findSheet(SheetId(it))?.modelId }
    val requiredModels = (changedModels + request.documents.mapNotNull { it.modelId } + oldModels).filter { it in current.dataModels }.toSet()
    val membershipChanged = request.sheetIds?.map(::SheetId)?.let { it != current.manifest.sheetIds }
        ?: (request.deletedSheetIds.isNotEmpty() || documentIds.any { SheetId(it) !in current.documents })
    val broad = requiresBroadGuards(current, request, membershipChanged, changedModels)
    val requiredFunctions = if (broad) current.functionRevisions.keys else emptySet()
    requireResourceRevisions(current, request.guards, if (broad) RequiredResources(
        current.documents.keys.map(SheetId::value).toSet(), current.dataModels.keys, requiredFunctions, true,
    ) else RequiredResources(requiredSheets, requiredModels, requiredFunctions, membershipChanged))
    return membershipChanged
}

internal fun applyScopedLifecycle(current: WorkbookState, request: ScopedLifecycleRequest): WorkbookState {
    validateScopedIds(request)
    validateScopedChanges(current, request)
    val membershipChanged = requireScopedGuards(current, request)
    val changedModels = (request.dataModels.map { it.id } + request.deletedModelIds).toSet()
    if ((request.sheetIds != null) != membershipChanged) throw invalidLifecycle()
    if (request.deletedSheetIds.any { SheetId(it) !in current.documents } || request.deletedModelIds.any { it !in current.dataModels }) throw invalidLifecycle()
    val decodedModels = request.dataModels.associate { it.id to (it.toDataModel() ?: throw invalidLifecycle()) }
    val names = (current.dataModels - request.deletedModelIds.toSet() + decodedModels).values.map { it.name.trim().lowercase() }
    if (names.size != names.toSet().size) throw invalidLifecycle()
    val decodedDocuments = request.documents.associate { document ->
        SheetId(document.id) to try { document.toLifecycleSheet() } catch (_: IllegalArgumentException) { throw invalidLifecycle() }
    }
    validateStructuralReplacement(current, decodedDocuments, membershipChanged, changedModels)
    val replaced = current.documents - request.deletedSheetIds.map(::SheetId).toSet() + decodedDocuments.mapValues { (id, sheet) ->
        sheet.copy(revision = current.documents[id]?.revision ?: 0)
    }
    val documents = applySheetDeltas(replaced, request.sheetDeltas)
    val sheetIds = request.sheetIds?.map(::SheetId) ?: current.manifest.sheetIds
    if (sheetIds.distinct().size != sheetIds.size || sheetIds.toSet() != documents.keys) throw invalidLifecycle()
    val next = current.copy(
        manifest = current.manifest.copy(sheetIds = sheetIds, revision = current.manifest.revision + if (membershipChanged) 1 else 0),
        documents = documents,
        dataModels = current.dataModels - request.deletedModelIds.toSet() + decodedModels,
        functions = request.functions ?: current.functions,
        functionRevisions = if (request.functions == null) current.functionRevisions else emptyMap(),
    )
    validateFunctionMembership(current, next)
    validateLifecycleWorkbook(next)
    return next
}

private fun applySheetDeltas(replaced: Map<SheetId, SheetDocument>, deltas: List<ScopedSheetDelta>): Map<SheetId, SheetDocument> {
    return deltas.fold(replaced) { result, delta ->
        val id = SheetId(delta.sheetId)
        val sheet = result.getValue(id)
        val content = sheet.tabularContent
        val rows = delta.rows?.map(::RowId) ?: content.rows
        val columns = delta.columns?.map(::ColumnId) ?: content.columns
        if (rows.size != content.rows.size || rows.toSet() != content.rows.toSet() || columns.size != content.columns.size || columns.toSet() != content.columns.toSet()) throw invalidLifecycle()
        if (delta.cells.map { it.rowId to it.columnId }.distinct().size != delta.cells.size) throw invalidLifecycle()
        val cells = content.cellContents.toMutableMap()
        delta.cells.forEach { write ->
            val coordinate = CellCoordinate(RowId(write.rowId), ColumnId(write.columnId))
            if (coordinate.rowId !in rows || coordinate.columnId !in columns) throw invalidLifecycle()
            if (write.content.isEmpty()) cells.remove(coordinate) else cells[coordinate] = write.content
        }
        result + (id to sheet.copy(name = delta.name ?: sheet.name, columnNames = delta.columnNames ?: sheet.columnNames, content = TabularContent(rows, columns, cells), sorting = delta.sorting ?: sheet.sorting))
    }
}

private fun requiresBroadGuards(current: WorkbookState, request: ScopedLifecycleRequest, membershipChanged: Boolean, changedModels: Set<String>): Boolean =
    membershipChanged || request.functions != null || request.documents.size + request.sheetDeltas.size + request.deletedSheetIds.size > 1 ||
        current.documents.values.any { it.sorting.isNotEmpty() } || request.documents.any { it.modelFormulaBindings != null || it.sorting.isNotEmpty() } ||
        request.sheetDeltas.any { it.sorting != null } || request.dataModels.any { model -> model.columns.any { it.kind == "calculated" } } ||
        changedModels.any { id -> current.dataModels[id]?.columns?.any { it is CalculatedModelColumn } == true }

private fun validateStructuralReplacement(current: WorkbookState, documents: Map<SheetId, SheetDocument>, membershipChanged: Boolean, changedModels: Set<String>) {
    val structuralReplacement = membershipChanged || changedModels.isNotEmpty() || documents.any { (id, sheet) ->
        val old = current.documents[id]
        old == null || old.modelId != sheet.modelId || old.modelColumnBindings != sheet.modelColumnBindings ||
            old.tabularContent.rows.toSet() != sheet.tabularContent.rows.toSet() ||
            old.tabularContent.columns.toSet() != sheet.tabularContent.columns.toSet()
    }
    if (documents.isNotEmpty() && !structuralReplacement) throw invalidLifecycle()
}
