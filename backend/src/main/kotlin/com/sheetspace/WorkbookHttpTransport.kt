package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class PresentationWriteRequest(val writes: List<AxisSizeWrite> = emptyList(), val formatWrites: List<FormatWrite> = emptyList())

@Serializable
data class AxisOrderRequest(val axis: String, val order: List<String>)

@Serializable
data class SortingWriteRequest(val sorting: List<SortCriterion>, val order: List<String>)

@Serializable
data class UpdateSheetRequest(
    val name: String? = null,
    val position: WorkspacePosition? = null,
    val frameSize: SheetFrameSize? = null,
    val visualScale: Double? = null,
)

@Serializable
data class SheetRevisionResponse(
    val sheetId: String,
    val revision: Long,
)

@Serializable
data class CellRevisionRequest(val sheetId: String, val revision: Long)

@Serializable
data class CellWriteRequest(val sheetId: String, val rowId: String, val columnId: String, val raw: String)

@Serializable
data class CellPatchRequest(
    val expectedRevisions: List<CellRevisionRequest>,
    val cells: List<CellWriteRequest>,
)

@Serializable
data class CellPatchResponse(val sheets: List<SheetRevisionResponse>)

@Serializable
data class SheetZOrderUpdateRequest(
    val sheetId: String,
    val expectedRevision: Long,
    val zIndex: Int,
)

@Serializable
data class UpdateSheetZOrderRequest(val updates: List<SheetZOrderUpdateRequest>)

@Serializable
data class UpdateSheetZOrderResponse(val sheets: List<SheetRevisionResponse>)

@Serializable
data class RowAppendResponse(
    val sheetId: String,
    val revision: Long,
    val rowCount: Int,
    val rowId: String,
)

@Serializable
data class RecordAdmissionRequest(val rowId: String, val values: Map<String, String>, val before: WorkbookBundleResponse, val rowOrders: List<RecordRowOrder> = emptyList())

@Serializable
data class RecordAdmissionResponse(val rowId: String, val alreadyCommitted: Boolean, val workbook: WorkbookBundleResponse)

@Serializable
data class ColumnAppendResponse(
    val sheetId: String,
    val revision: Long,
    val columnCount: Int,
    val columnId: String,
)

@Serializable
data class ErrorResponse(val error: String, val sheetId: String? = null, val expectedRevision: Long? = null, val actualRevision: Long? = null, val scope: String? = null)

@Serializable
data class DataModelWriteRequest(val name: String, val columns: List<ModelColumnWriteRequest>)

@Serializable
data class ModelColumnWriteRequest(
    val id: String,
    val name: String,
    val kind: String,
    val type: String,
    val formula: String? = null,
)

@Serializable
data class SheetModelWriteRequest(val modelId: String? = null, val modelColumnBindings: Map<String, String>? = null)
