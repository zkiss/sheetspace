package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class ScopedRecordAdmissionRequest(
    val rowId: String,
    val values: Map<String, String>,
    val guards: ResourceRevisionGuards,
    val rowOrders: List<RecordRowOrder> = emptyList(),
)

@Serializable
data class ScopedRecordDeletionRequest(val guards: ResourceRevisionGuards, val rowOrders: List<RecordRowOrder> = emptyList())

@Serializable
data class ScopedRecordResponse(val rowId: String, val cells: List<CellContentResponse>, val sheets: List<SheetRevisionResponse>)

internal fun requireRecordScope(current: WorkbookState, sheet: SheetDocument, orders: List<RecordRowOrder>, guards: ResourceRevisionGuards): DataModel {
    val model = sheet.modelId?.let(current.dataModels::get) ?: throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    if (guards.sheets.any { it.revision < 0 } || guards.models.any { it.revision < 0 } ||
        guards.functions.any { it.version.revision < 0 } || guards.membership?.let { it < 0 } == true) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    val broad = orders.isNotEmpty() || model.columns.any { it is CalculatedModelColumn } || current.documents.values.any { it.sorting.isNotEmpty() }
    val required = if (broad) RequiredResources(
        sheets = current.documents.keys.map(SheetId::value).toSet(),
        models = current.dataModels.keys,
        functions = current.functionRevisions.keys,
        membership = true,
    ) else RequiredResources(sheets = setOf(sheet.id.value), models = setOf(model.id))
    requireResourceRevisions(current, guards, required)
    return model
}

internal fun applyRecordAdmission(workbook: WorkbookState, sheet: SheetDocument, model: DataModel, row: RowId, values: Map<String, String>, orders: List<RecordRowOrder>): RecordAdmissionStages {
    val manual = model.columns.filterIsInstance<ManualModelColumn>()
    if (values.keys != manual.map { it.id }.toSet() || model.columns.any { sheet.modelColumnBindings[it.id] !in sheet.tabularContent.columns } ||
        manual.any { !matchesStaticType(values.getValue(it.id), it.type) }) {
        throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    }
    val contents = sheet.tabularContent.cellContents
    if (row in sheet.tabularContent.rows) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    val writes = manual.mapNotNull { property ->
        values.getValue(property.id).takeIf(String::isNotEmpty)?.let { CellCoordinate(row, sheet.modelColumnBindings.getValue(property.id)) to it }
    }.toMap()
    val content = TabularContent(sheet.tabularContent.rows + row, sheet.tabularContent.columns, contents + writes)
    val appended = sheet.copy(content = content)
    val provisional = workbook.replaceSheet(appended)
    val materialized = provisional.replaceSheet(materializeCalculatedRow(provisional, appended, row))
    return RecordAdmissionStages(materialized, applyRecordOrders(materialized, orders))
}

internal fun normalizeRecordOrders(orders: List<RecordRowOrder>): List<RecordRowOrder> {
    val normalized = orders.map { RecordRowOrder(recordIdentity(it.sheetId), it.order.map(::recordIdentity)) }
    if (normalized.map { it.sheetId }.distinct().size != normalized.size) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    return normalized
}

internal fun scopedRecordResponse(before: WorkbookState, after: WorkbookState, sheetId: SheetId, rowId: RowId, includeCells: Boolean): ScopedRecordResponse {
    val cells = if (includeCells) after.documents.getValue(sheetId).tabularContent.cellContents.mapNotNull { (coordinate, content) ->
        if (coordinate.rowId == rowId) CellContentResponse(rowId.value, coordinate.columnId.value, content) else null
    } else emptyList()
    val sheets = after.documents.values.filter { before.documents[it.id]?.revision != it.revision }
        .map { SheetRevisionResponse(it.id.value, it.revision) }
    return ScopedRecordResponse(rowId.value, cells, sheets)
}
