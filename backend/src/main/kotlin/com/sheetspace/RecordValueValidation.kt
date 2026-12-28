package com.sheetspace

fun interface RecordValueValidation {
    fun valid(workbook: WorkbookState, sheetId: SheetId, values: Map<String, String>): Boolean
}

/** Runs the shared formula engine with JSON-only inputs and no host or IO capabilities. */
internal object SharedRecordValueValidation : RecordValueValidation {
    override fun valid(workbook: WorkbookState, sheetId: SheetId, values: Map<String, String>): Boolean =
        SharedCalculationRuntime.validate(workbook, sheetId, values)
}
