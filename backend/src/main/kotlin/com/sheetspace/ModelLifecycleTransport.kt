package com.sheetspace

internal fun SheetDocumentResponse.toLifecycleSheet(): SheetDocument {
    val document = this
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
    return sheet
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
