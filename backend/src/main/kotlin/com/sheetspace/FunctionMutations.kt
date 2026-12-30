package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class FunctionMutationResponse(val declaration: CustomFunction?, val version: FunctionRevision)

internal class FunctionMutations(private val store: WorkbookStore) {
    fun admitFunctionWrite(request: FunctionWriteRequest): FunctionMutationResponse {
        lateinit var version: FunctionRevision
        val updated = store.updateWorkbook { current ->
            val previous = request.previousName?.let { name -> current.functions.find { it.name.equals(name, ignoreCase = true) } }
            if ((previous == null) != (request.expected == null) || (request.previousName != null && previous == null)) conflict()
            if (previous != null && current.functionRevisions[previous.name] != request.expected) conflict()
            applyFunctionWrite(current, request.declaration, previous).also {
                version = it.functionRevisions.getValue(request.declaration.name)
            }
        }
        return FunctionMutationResponse(updated.functions.first { it.name == request.declaration.name }, version)
    }

    fun admitFunctionDelete(request: FunctionDeleteRequest): FunctionMutationResponse {
        lateinit var version: FunctionRevision
        store.updateWorkbook { current ->
            val existing = current.functions.find { it.name.equals(request.name, ignoreCase = true) } ?: conflict()
            version = current.functionRevisions[existing.name] ?: conflict()
            if (version != request.expected) conflict()
            applyFunctionDelete(current, existing)
        }
        return FunctionMutationResponse(null, version)
    }

    private fun applyFunctionWrite(current: WorkbookState, declaration: CustomFunction, previous: CustomFunction?): WorkbookState {
        val retained = current.functions.filterNot { it == previous }
        if (retained.any { it.name.equals(declaration.name, ignoreCase = true) }) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_FUNCTION)
        val previousRevision = previous?.let { current.functionRevisions[it.name] }
        val nextRevision = if (previousRevision == null) FunctionRevision(java.util.UUID.randomUUID().toString(), 0)
            else previousRevision.copy(revision = previousRevision.revision + if (previous == declaration) 0 else 1)
        return current.copy(
            functions = if (previous == null) current.functions + declaration else current.functions.map { if (it == previous) declaration else it },
            functionRevisions = (current.functionRevisions - listOfNotNull(previous?.name).toSet()) + (declaration.name to nextRevision),
        )
    }

    private fun applyFunctionDelete(current: WorkbookState, existing: CustomFunction): WorkbookState =
        current.copy(functions = current.functions.filterNot { it == existing }, functionRevisions = current.functionRevisions - existing.name)

    private fun conflict(): Nothing = throw WorkbookApplicationException(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT)
}
