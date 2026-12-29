package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class ModelLifecycleRequest(val operationId: String, val before: WorkbookBundleResponse, val after: WorkbookBundleResponse)

@Serializable
data class ModelLifecycleResponse(val operationId: String, val transitionId: String, val alreadyCommitted: Boolean, val workbook: WorkbookBundleResponse)

internal fun WorkbookBundleResponse.toLifecycleWorkbook(): WorkbookState = try {
    require(documents.map { it.id }.distinct().size == documents.size && dataModels.map { it.id }.distinct().size == dataModels.size)
    WorkbookState(
        manifest = WorkbookManifest(manifest.version, manifest.revision, manifest.sheetIds.map(::SheetId)),
        documents = documents.associate { document ->
            val content = document.content
            require(content.kind == "tabular" && content.cells.map { it.rowId to it.columnId }.distinct().size == content.cells.size && content.cells.none { it.content.isEmpty() })
            val sheet = SheetDocument(
                id = SheetId(document.id), revision = document.revision, name = document.name,
                frame = document.frame.let { FrameState(it.position, it.size, it.visualScale, it.zIndex) },
                presentation = document.presentation.let { SheetPresentation(it.rowHeights, it.columnWidths, it.formatOverrides) },
                content = TabularContent(content.rows.map(::RowId), content.columns.map(::ColumnId), content.cells.associate { CellCoordinate(RowId(it.rowId), ColumnId(it.columnId)) to it.content }),
                modelId = document.modelId,
                modelColumnBindings = document.modelColumnBindings.mapValues { ColumnId(it.value) },
                modelFormulaBindings = document.modelFormulaBindings,
                columnNames = document.columnNames,
                sorting = document.sorting,
            )
            sheet.id to sheet
        },
        dataModels = dataModels.associate { model ->
            val converted = model.toDataModel()
            requireNotNull(converted)
            model.id to converted
        },
        functions = functions,
    )
} catch (invalid: IllegalArgumentException) {
    throw WorkbookApplicationException(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE)
}

internal fun DataModelResponse.toDataModel(): DataModel? {
    val convertedColumns = columns.map { column ->
        val type = ModelColumnType.entries.firstOrNull { it.name.lowercase() == column.type } ?: return null
        when (column.kind) {
            "manual" -> if (column.formula == null) ManualModelColumn(column.id, column.name, type) else return null
            "calculated" -> column.formula?.let { CalculatedModelColumn(column.id, column.name, type, it) } ?: return null
            else -> return null
        }
    }
    return DataModel(id, name, convertedColumns)
}
