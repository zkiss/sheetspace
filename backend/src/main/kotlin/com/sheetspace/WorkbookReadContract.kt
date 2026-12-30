package com.sheetspace

import kotlinx.serialization.Serializable

data class SheetCreationResult(val sheetId: SheetId, val workbook: WorkbookState)

@Serializable
data class SheetCreationResponse(val sheet: SheetDocumentResponse, val membershipRevision: Long)

@Serializable
data class WorkbookManifestResponse(
    val version: Int,
    val revision: Long,
    val sheetIds: List<String>,
)

@Serializable
data class WorkbookBundleResponse(
    val manifest: WorkbookManifestResponse,
    val documents: List<SheetDocumentResponse>,
    val dataModels: List<DataModelResponse>,
    val functions: List<CustomFunction>,
    val functionRevisions: Map<String, FunctionRevision> = emptyMap(),
)

@Serializable
data class SheetDocumentResponse(
    val id: String,
    val revision: Long,
    val name: String,
    val frame: FrameStateResponse,
    val presentation: SheetPresentationResponse,
    val content: TabularContentResponse,
    val modelId: String? = null,
    val modelColumnBindings: Map<String, String> = emptyMap(),
    val columnNames: Map<String, String> = emptyMap(),
    val modelFormulaBindings: Map<String, BoundModelFormula>? = null,
    val sorting: List<SortCriterion> = emptyList(),
)

@Serializable
data class DataModelResponse(
    val id: String,
    val name: String,
    val columns: List<ModelColumnResponse>,
    val revision: Long,
)

@Serializable
data class ModelColumnResponse(
    val id: String,
    val name: String,
    val kind: String,
    val type: String,
    val formula: String? = null,
)

@Serializable
data class SheetPresentationResponse(val rowHeights: Map<String, Double>, val columnWidths: Map<String, Double>, val formatOverrides: SheetFormatOverrides = SheetFormatOverrides())

@Serializable
data class FrameStateResponse(
    val position: WorkspacePosition,
    val size: SheetFrameSize,
    val visualScale: Double,
    val zIndex: Int,
)

@Serializable
data class TabularContentResponse(
    val kind: String,
    val rows: List<String>,
    val columns: List<String>,
    val cells: List<CellContentResponse>,
)

@Serializable
data class CellContentResponse(
    val rowId: String,
    val columnId: String,
    val content: String,
)

internal object WorkbookReadTransportAdapter {
    fun manifest(manifest: WorkbookManifest): WorkbookManifestResponse = WorkbookManifestResponse(
        version = manifest.version,
        revision = manifest.revision,
        sheetIds = manifest.sheetIds.map { it.value },
    )

    fun bundle(workbook: WorkbookState): WorkbookBundleResponse = WorkbookBundleResponse(
        manifest = manifest(workbook.manifest),
        documents = workbook.sheetsInOrder.map(::sheetDocument),
        dataModels = workbook.dataModels.values.map { dataModel(it, workbook.modelRevisions[it.id] ?: 0) },
        functions = workbook.functions,
        functionRevisions = workbook.functionRevisions,
    )

    fun sheetDocument(document: SheetDocument): SheetDocumentResponse {
        val tabular = document.tabularContent
        return SheetDocumentResponse(
            id = document.id.value,
            revision = document.revision,
            name = document.name,
            frame = FrameStateResponse(
                position = document.frame.position,
                size = document.frame.size,
                visualScale = document.frame.visualScale,
                zIndex = document.frame.zIndex,
            ),
            presentation = SheetPresentationResponse(document.presentation.rowHeights, document.presentation.columnWidths, document.presentation.formatOverrides),
            content = TabularContentResponse(
                kind = "tabular",
                rows = tabular.rows.map { it.value },
                columns = tabular.columns.map { it.value },
                cells = tabular.cellContents.map { (coordinate, content) ->
                    CellContentResponse(
                        rowId = coordinate.rowId.value,
                        columnId = coordinate.columnId.value,
                        content = content,
                    )
                },
            ),
            modelId = document.modelId,
            modelColumnBindings = document.modelColumnBindings.mapValues { (_, columnId) -> columnId.value },
            columnNames = document.columnNames,
            modelFormulaBindings = document.modelFormulaBindings,
            sorting = document.sorting,
        )
    }

    fun dataModel(model: DataModel, revision: Long = 0): DataModelResponse = DataModelResponse(
        id = model.id,
        name = model.name,
        columns = model.columns.map(::modelColumn),
        revision = revision,
    )

    private fun modelColumn(column: ModelColumn): ModelColumnResponse = when (column) {
        is ManualModelColumn -> ModelColumnResponse(column.id, column.name, "manual", column.type.name.lowercase())
        is CalculatedModelColumn -> ModelColumnResponse(column.id, column.name, "calculated", column.type.name.lowercase(), column.formula)
    }
}
