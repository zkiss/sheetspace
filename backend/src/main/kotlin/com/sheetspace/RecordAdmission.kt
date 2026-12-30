package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class RecordRowOrder(val sheetId: String, val order: List<String>)

data class RecordAdmissionStages(val appended: WorkbookState, val ordered: WorkbookState)

internal fun recordIdentity(value: String): String {
    val bytes = value.toUuidBytesOrNull() ?: throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    return bytes.toUuidString()
}

private fun invalidRecord() = WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)

internal fun applyRecordOrders(workbook: WorkbookState, orders: List<RecordRowOrder>): WorkbookState = orders.fold(workbook) { updated, order ->
    val id = SheetId(order.sheetId)
    val sheet = updated.findSheet(id) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND, id.value)
    val rows = order.order.map(::RowId)
    if (rows == sheet.tabularContent.rows) return@fold updated
    if (rows.size != sheet.tabularContent.rows.size || rows.toSet() != sheet.tabularContent.rows.toSet()) throw invalidRecord()
    updated.replaceSheet(sheet.copy(content = TabularContent(rows, sheet.tabularContent.columns, sheet.tabularContent.cellContents)))
}
