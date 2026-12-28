package com.sheetspace

private val parameterTypes = setOf("int", "float", "string", "boolean")

internal object FunctionAdmission {
    fun set(workbook: WorkbookState, declaration: CustomFunction, previousName: String?): List<CustomFunction>? {
        val retained = workbook.functions.filterNot { it.name.equals(previousName, ignoreCase = true) }
        if (declaration.parameters.any { it.type !in parameterTypes } || retained.any { it.name.equals(declaration.name, ignoreCase = true) }) return null
        val previous = workbook.functions.find { it.name.equals(previousName, ignoreCase = true) }
        val bindings = workbook.documents.keys.mapNotNull { sheetId ->
            val content = reconcileBinding(workbook, sheetId, previous ?: declaration, previous?.bodyBindings?.get(sheetId.value), declaration)
            content?.let { sheetId.value to it }
        }.toMap()
        return retained + declaration.copy(bodyBindings = bindings)
    }

    fun bindSheet(workbook: WorkbookState, sheetId: SheetId): List<CustomFunction> = workbook.functions.map { definition ->
        if (!definition.body.startsWith('=') || sheetId.value in definition.bodyBindings) definition
        else definition.copy(bodyBindings = definition.bodyBindings + (sheetId.value to bindFunctionBody(workbook, sheetId, definition)))
    }

    fun reconcileBinding(workbook: WorkbookState, sheetId: SheetId, previous: CustomFunction, binding: String?, next: CustomFunction, excludedQualifiedSheetId: SheetId? = null): String? {
        if (!next.body.startsWith('=')) return null
        if (binding != null && previous.hasSameBindingSource(next)) return binding
        val retained = if (binding != null && previous.parameters.map { it.name } == next.parameters.map { it.name }) retainFunctionReferences(previous, binding, next) else emptyMap()
        return bindFunctionBody(workbook, sheetId, next, retained, excludedQualifiedSheetId)
    }

    fun reconcileAbsentBinding(workbook: WorkbookState, state: ReplayBindingProvenance, next: CustomFunction): String? {
        val bundle = WorkbookReadTransportAdapter.bundle(workbook)
        val captured = bundle.copy(
            manifest = bundle.manifest.copy(sheetIds = listOf(state.caller.id)),
            documents = listOf(state.caller),
            functions = emptyList(),
        ).toLifecycleWorkbook().documents.getValue(SheetId(state.caller.id))
        val context = workbook.addSheet(captured)
        return reconcileBinding(context, captured.id, state.declaration, state.binding, next, captured.id)
    }
}
