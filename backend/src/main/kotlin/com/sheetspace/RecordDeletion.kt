package com.sheetspace

internal fun deleteRecordState(current: WorkbookState, sheetId: SheetId, rowId: RowId, orders: List<RecordRowOrder>): RecordAdmissionStages {
    val sheet = current.findSheet(sheetId) ?: throw WorkbookApplicationException(WorkbookApplicationError.SHEET_NOT_FOUND, sheetId.value)
    if (sheet.modelId !in current.dataModels || rowId !in sheet.tabularContent.rows) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_RECORD)
    val content = sheet.tabularContent
    val presentation = sheet.presentation
    val formats = presentation.formatOverrides
    val deletedSheet = sheet.copy(
        content = TabularContent(content.rows - rowId, content.columns, content.cellContents.filterKeys { it.rowId != rowId }),
        presentation = presentation.copy(rowHeights = presentation.rowHeights - rowId.value, formatOverrides = formats.copy(
            rows = formats.rows - rowId.value, cells = formats.cells.filterKeys { it.substringBefore('\u0000') != rowId.value },
        )),
    )
    val deleted = current.replaceSheet(deletedSheet)
    val ordered = applyRecordOrders(deleted, orders)
    validateLifecycleWorkbook(deleted)
    validateLifecycleWorkbook(ordered)
    return RecordAdmissionStages(deleted, ordered)
}
