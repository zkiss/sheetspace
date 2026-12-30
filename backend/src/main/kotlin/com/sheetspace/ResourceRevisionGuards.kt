package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class ResourceRevision(val id: String, val revision: Long)

@Serializable
data class ExpectedFunctionRevision(val name: String, val version: FunctionRevision)

@Serializable
data class ResourceRevisionGuards(
    val sheets: List<ResourceRevision>,
    val models: List<ResourceRevision>,
    val functions: List<ExpectedFunctionRevision>,
    val membership: Long? = null,
)

internal data class RequiredResources(
    val sheets: Set<String> = emptySet(),
    val models: Set<String> = emptySet(),
    val functions: Set<String> = emptySet(),
    val membership: Boolean = false,
)

private fun lifecycleConflict() = WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT)

/** Must run against the current workbook inside the transaction before any mutation. */
internal fun requireResourceRevisions(current: WorkbookState, guards: ResourceRevisionGuards, required: RequiredResources) {
    fun canonical(id: String) = (id.toUuidBytesOrNull() ?: throw lifecycleConflict()).toUuidString()
    val sheets = guards.sheets.map { it.copy(id = canonical(it.id)) }
    val models = guards.models.map { it.copy(id = canonical(it.id)) }
    requireGuardCoverage(sheets, models, guards, required)
    sheets.forEach { (id, revision) ->
        val actual = current.findSheet(SheetId(id))
            ?: throw WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT, id)
        if (revision != actual.revision) throw SheetRevisionConflict(id, revision, actual.revision)
    }
    if (guards.membership != null && guards.membership != current.manifest.revision) throw lifecycleConflict()
    models.forEach { (id, revision) ->
        if (current.dataModels[id] == null || current.modelRevisions[id] != revision) throw lifecycleConflict()
    }
    guards.functions.forEach { (name, version) ->
        if (current.functionRevisions[name] != version) throw lifecycleConflict()
    }
}

private fun requireGuardCoverage(sheets: List<ResourceRevision>, models: List<ResourceRevision>, guards: ResourceRevisionGuards, required: RequiredResources) {
    val sheetIds = sheets.map { it.id }
    val modelIds = models.map { it.id }
    val functionNames = guards.functions.map { it.name }
    fun validScope(ids: List<String>, requiredIds: Set<String>) = ids.size == ids.toSet().size && ids.toSet().containsAll(requiredIds)
    if (!validScope(sheetIds, required.sheets) || !validScope(modelIds, required.models) ||
        !validScope(functionNames, required.functions) || (required.membership && guards.membership == null)) throw lifecycleConflict()
}
