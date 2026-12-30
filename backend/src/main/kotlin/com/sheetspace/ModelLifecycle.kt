package com.sheetspace

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

internal fun validateFunctionMembership(current: WorkbookState, after: WorkbookState) {
    if (current.functions == after.functions) return
    requireLifecycle(after.documents.isNotEmpty() && current.documents.keys.none(after.documents::containsKey))
    requireLifecycle(after.functions.size == current.functions.size + 1 && after.functions.dropLast(1) == current.functions)
    requireLifecycle(current.functions.none { it.name.equals(after.functions.last().name, ignoreCase = true) })
}

internal fun validateLifecycleWorkbook(workbook: WorkbookState) {
    validateLifecycleStructure(workbook)
    requireLifecycle(calculatedTemplatesAreValid(workbook))
}

private fun validateLifecycleStructure(workbook: WorkbookState) {
    requireLifecycle(workbook.manifest.version == WORKBOOK_SCHEMA_VERSION)
    requireLifecycle(workbook.documents.all { (id, sheet) -> id == sheet.id })
    requireLifecycle(workbook.documents.values.map { it.name.trim() }.distinct().size == workbook.documents.size)
    workbook.dataModels.forEach { (id, model) -> requireLifecycle(id == model.id && isValidDataModel(model)) }
    workbook.documents.values.forEach { sheet ->
        requireLifecycle(sheet.id.value.toUuidBytesOrNull() != null && sheet.name.isNotBlank())
        requireLifecycle(sheet.tabularContent.rows.all { it.value.toUuidBytesOrNull() != null } && sheet.tabularContent.columns.all { it.value.toUuidBytesOrNull() != null })
        requireLifecycle(sheet.frame.position.isValid() && sheet.frame.size.isValid() && isValidSheetVisualScale(sheet.frame.visualScale) && sheet.frame.zIndex >= 1)
        requireLifecycle(validModelColumnBindings(sheet, workbook.dataModels))
        requireLifecycle(validColumnNames(sheet, workbook.dataModels))
        requireLifecycle(sheet.sorting.map { it.columnId }.distinct().size == sheet.sorting.size && sheet.sorting.all { criterion ->
            criterion.direction in setOf("ascending", "descending") && sheet.tabularContent.columns.any { it.value == criterion.columnId }
        })
        val presentation = sheet.presentation
        val sizes = presentation.rowHeights.map { (id, size) -> AxisSizeWrite("row", id, size) } + presentation.columnWidths.map { (id, size) -> AxisSizeWrite("column", id, size) }
        if (sizes.isNotEmpty()) validatedPresentationWrites(sheet, sizes)
        val formats = presentation.formatOverrides
        val writes = formats.rows.map { (id, value) -> appearanceWrite("row", id, value) } + formats.columns.map { (id, value) -> appearanceWrite("column", id, value) } + formats.cells.map { (id, value) -> appearanceWrite("cell", id, value) }
        if (writes.isNotEmpty()) validatedFormatWrites(sheet, writes)
    }
}

internal fun validColumnNames(sheet: SheetDocument, models: Map<String, DataModel>): Boolean {
    val names = sheet.columnNames
    val boundNames = sheet.modelId?.let { models[it] }?.columns
        ?.filter { sheet.modelColumnBindings.containsKey(it.id) }?.map { it.name.trim() }.orEmpty()
    return names.keys.all { id -> sheet.tabularContent.columns.any { it.value == id } && sheet.modelColumnBindings.values.none { it.value == id } } &&
        names.values.all { it.isNotBlank() && it == it.trim() } && names.values.distinct().size == names.size &&
        names.values.none { it in boundNames }
}

private fun appearanceWrite(scope: String, id: String, value: CellFormat) = FormatWrite(scope, id, properties = Json.encodeToJsonElement(value).jsonObject)

internal fun requireLifecycle(valid: Boolean) {
    if (!valid) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)
}
