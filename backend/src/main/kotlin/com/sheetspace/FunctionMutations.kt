package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class FunctionMutationResponse(val workbook: WorkbookBundleResponse)

internal class FunctionMutations(private val store: WorkbookStore) {
    fun admitFunctionWrite(request: FunctionWriteRequest) =
        FunctionMutationResponse(WorkbookReadTransportAdapter.bundle(setFunction(normalizeRecordGuard(request.before), request.declaration, request.previousName)))

    fun admitFunctionDelete(request: FunctionDeleteRequest) =
        FunctionMutationResponse(WorkbookReadTransportAdapter.bundle(deleteFunction(normalizeRecordGuard(request.before), request.name)))

    fun setFunction(before: WorkbookState, declaration: CustomFunction, previousName: String?): WorkbookState =
        store.updateWorkbook { current -> applyFunctionWrite(current, before, declaration, previousName) }

    private fun applyFunctionWrite(current: WorkbookState, before: WorkbookState, declaration: CustomFunction, previousName: String?): WorkbookState {
        if (!sameWorkbookContent(current, before)) throw WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT)
        if (previousName != null && current.functions.none { it.name.equals(previousName, ignoreCase = true) }) {
            throw WorkbookApplicationException(WorkbookApplicationError.INVALID_FUNCTION)
        }
        val retained = current.functions.filterNot { it.name.equals(previousName, ignoreCase = true) }
        if (retained.any { it.name.equals(declaration.name, ignoreCase = true) }) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_FUNCTION)
        return current.copy(functions = retained + declaration)
    }

    fun deleteFunction(before: WorkbookState, name: String): WorkbookState = store.updateWorkbook { current -> applyFunctionDelete(current, before, name) }

    private fun applyFunctionDelete(current: WorkbookState, before: WorkbookState, name: String): WorkbookState {
        if (!sameWorkbookContent(current, before)) throw WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT)
        if (current.functions.none { it.name.equals(name, ignoreCase = true) }) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_FUNCTION)
        return current.copy(functions = current.functions.filterNot { it.name.equals(name, ignoreCase = true) })
    }
}
