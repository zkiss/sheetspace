package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class RecordDeletionRequest(val before: WorkbookBundleResponse, val rowOrders: List<RecordRowOrder> = emptyList())

@Serializable
data class RecordDeletionResult(val rowId: String, val workbook: WorkbookBundleResponse)

data class PreparedRecordDeletion internal constructor(val sheetId: SheetId, val rowId: RowId, val before: WorkbookState, val orders: List<RecordRowOrder>)

internal fun prepareRecordDeletion(sheetId: String, rowId: String, request: RecordDeletionRequest): PreparedRecordDeletion {
    val sheet = recordIdentity(sheetId)
    val row = recordIdentity(rowId)
    val before = normalizeRecordGuard(request.before)
    val orders = request.rowOrders.map { RecordRowOrder(recordIdentity(it.sheetId), it.order.map(::recordIdentity)) }
    if (orders.map { it.sheetId }.distinct().size != orders.size) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    return PreparedRecordDeletion(SheetId(sheet), RowId(row), before, orders)
}

internal fun deleteRecord(current: WorkbookState, request: PreparedRecordDeletion): RecordAdmissionStages {
    guardRecordWorkbook(current, request.before)
    val sheet = current.findSheet(request.sheetId) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND, request.sheetId.value)
    if (sheet.modelId !in current.dataModels || request.rowId !in sheet.tabularContent.rows) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    val content = sheet.tabularContent
    val presentation = sheet.presentation
    val formats = presentation.formatOverrides
    val deletedSheet = sheet.copy(
        content = TabularContent(content.rows - request.rowId, content.columns, content.cellContents.filterKeys { it.rowId != request.rowId }),
        presentation = presentation.copy(rowHeights = presentation.rowHeights - request.rowId.value, formatOverrides = formats.copy(
            rows = formats.rows - request.rowId.value, cells = formats.cells.filterKeys { it.substringBefore('\u0000') != request.rowId.value },
        )),
    )
    val deleted = current.replaceSheet(deletedSheet)
    val ordered = applyRecordOrders(deleted, request.orders)
    validateLifecycleWorkbook(deleted)
    validateLifecycleWorkbook(ordered)
    return RecordAdmissionStages(deleted, ordered)
}
