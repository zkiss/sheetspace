package com.sheetspace

import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

/** Compare complete semantic snapshots so stale structural writes cannot erase concurrent edits. */
internal fun reconcileModelLifecycle(current: WorkbookState, before: WorkbookState, after: WorkbookState, admission: FunctionAdmission = SharedFunctionAdmission): WorkbookState {
    return reconcileModelLifecycle(current, before, after, admission, ::validateLifecycleWorkbook)
}

internal fun reconcileModelLifecycle(
    current: WorkbookState,
    before: WorkbookState,
    after: WorkbookState,
    admission: FunctionAdmission = SharedFunctionAdmission,
    validate: (WorkbookState) -> Unit,
): WorkbookState {
    validate(before)
    validate(after)
    if (!sameWorkbookContent(current, before)) {
        throw WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT)
    }
    val source = admitReplacementFunction(current, after, admission)
    val reconciled = reconcileFunctionMembership(source, after, admission)
    return reconciled.copy(
        manifest = after.manifest.copy(revision = current.manifest.revision + if (current.manifest.sheetIds == after.manifest.sheetIds) 0 else 1),
        documents = after.documents.mapValues { (id, sheet) -> sheet.copy(revision = current.documents[id]?.revision ?: 0) },
    )
}

private fun admitReplacementFunction(current: WorkbookState, after: WorkbookState, admission: FunctionAdmission): WorkbookState {
    if (current.functions == after.functions) return current
    requireLifecycle(after.documents.isNotEmpty() && current.documents.keys.none(after.documents::containsKey))
    requireLifecycle(after.functions.size == current.functions.size + 1 && after.functions.dropLast(1) == current.functions)
    val declaration = after.functions.last()
    requireLifecycle(declaration.bodyBindings.isEmpty() && declaration.identity.isEmpty())
    val functions = admission.set(current, declaration, null)
        ?: throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)
    val identity = UUID.randomUUID().toString()
    return current.copy(functions = functions.map { function ->
        if (function.name.equals(declaration.name, ignoreCase = true)) function.copy(identity = identity) else function
    })
}

private fun reconcileFunctionMembership(before: WorkbookState, after: WorkbookState, admission: FunctionAdmission): WorkbookState {
    val removedIds = (before.documents.keys - after.documents.keys).map { it.value }.toSet()
    val addedIds = after.documents.keys - before.documents.keys
    var reconciled = after.copy(functions = before.functions.map { it.copy(bodyBindings = it.bodyBindings - removedIds) })
    if (reconciled.functions.isNotEmpty()) {
        addedIds.forEach { id -> reconciled = reconciled.copy(functions = admission.bindSheet(reconciled, id)) }
    }
    return reconciled
}

internal fun sameWorkbookContent(left: WorkbookState, right: WorkbookState): Boolean =
    left.copy(manifest = left.manifest.copy(revision = 0), documents = left.documents.mapValues { (_, sheet) -> sheet.copy(revision = 0) }) ==
        right.copy(manifest = right.manifest.copy(revision = 0), documents = right.documents.mapValues { (_, sheet) -> sheet.copy(revision = 0) })

internal fun <T> reconcileCalculatedLifecycle(
    current: WorkbookState,
    before: WorkbookState,
    after: WorkbookState,
    rules: CalculatedTemplates<T>,
): WorkbookState {
    val reconciled = reconcileModelLifecycle(current, before, after) { validateLifecycleWorkbook(it, rules) }
    rejectCalculatedOverrides(current, reconciled, rules)
    return reconciled
}

internal fun validateLifecycleWorkbook(workbook: WorkbookState) {
    validateLifecycleWorkbook(workbook, StoredCalculatedTemplates)
}

internal fun <T> validateLifecycleWorkbook(workbook: WorkbookState, rules: CalculatedTemplates<T>) {
    validateLifecycleStructure(workbook)
    requireLifecycle(calculatedTemplatesAreValid(workbook, rules))
}

private fun validateLifecycleStructure(workbook: WorkbookState) {
    requireLifecycle(workbook.manifest.version == WORKBOOK_SCHEMA_VERSION)
    requireLifecycle(workbook.documents.all { (id, sheet) -> id == sheet.id })
    requireLifecycle(workbook.documents.values.map { it.name.trim() }.distinct().size == workbook.documents.size)
    workbook.dataModels.values.forEach { model -> requireLifecycle(isValidDataModel(model)) }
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
