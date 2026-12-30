package com.sheetspace

internal fun WorkbookBundleResponse.toLifecycleWorkbook(): WorkbookState = try {
    require(documents.map { it.id }.distinct().size == documents.size && dataModels.map { it.id }.distinct().size == dataModels.size)
    WorkbookState(
        manifest = WorkbookManifest(manifest.version, manifest.revision, manifest.sheetIds.map(::SheetId)),
        documents = documents.associate { document -> document.toLifecycleSheet().let { it.id to it } },
        dataModels = dataModels.associate { model ->
            val converted = model.toDataModel()
            requireNotNull(converted)
            model.id to converted
        },
        functions = functions,
        modelRevisions = dataModels.associate { it.id to it.revision },
        functionRevisions = functionRevisions,
    )
} catch (invalid: IllegalArgumentException) {
    throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)
}

