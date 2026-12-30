package com.sheetspace

import kotlinx.serialization.json.Json

import java.sql.Connection

/** Reads manifest and sheet aggregates from one caller-owned transaction snapshot. */
internal class SqliteWorkbookReader(
    private val connection: Connection,
    private val aggregateReadCheckpoint: (() -> Unit)? = null,
    private val sheetReadObserver: ((SheetReadEvent) -> Unit)? = null,
) {
    fun loadWorkbookBundle(): WorkbookState {
        val manifest = loadManifest()
        aggregateReadCheckpoint?.invoke()
        val documents = manifest.sheetIds.associateWith { sheetId ->
            loadSheet(sheetId) ?: error("Manifest references missing sheet: ${sheetId.value}")
        }
        val dataModels = loadDataModels()
        require(documents.values.all { it.modelId == null || it.modelId in dataModels }) {
            "Unknown sheet model"
        }
        val functions = connection.createStatement().use { statement ->
            statement.executeQuery("SELECT definitions FROM workbook_functions WHERE singleton_key = 1").use { rs ->
                check(rs.next())
                Json.decodeFromString<List<CustomFunction>>(rs.getString(1))
            }
        }
        val modelRevisions = connection.prepareStatement("SELECT id, revision FROM data_models").use { statement ->
            statement.executeQuery().use { rs -> buildMap {
                while (rs.next()) put(rs.getBytes("id").toUuidString(), rs.getLong("revision"))
            } }
        }
        val functionRevisions = connection.prepareStatement("SELECT name, id, revision FROM function_revisions").use { statement ->
            statement.executeQuery().use { rs -> buildMap {
                while (rs.next()) put(rs.getString("name"), FunctionRevision(rs.getString("id"), rs.getLong("revision")))
            } }
        }
        return WorkbookState(manifest, documents, dataModels, functions, modelRevisions, functionRevisions)
    }

    fun loadDataModels(): Map<String, DataModel> = connection.prepareStatement("SELECT id, name FROM data_models ORDER BY rowid").use { statement ->
        statement.executeQuery().use { rs -> buildMap {
            while (rs.next()) { val id = rs.getBytes("id").toUuidString(); put(id, DataModel(id, rs.getString("name"), loadColumns(id))) }
        } }
    }

    private fun loadColumns(modelId: String): List<ModelColumn> = connection.prepareStatement("SELECT id, name, column_kind, column_type, formula FROM data_model_columns WHERE model_id = ? ORDER BY column_order").use { statement ->
        statement.setBytes(1, modelId.toUuidBytes()); statement.executeQuery().use { rs -> buildList {
            while (rs.next()) { val id = rs.getBytes("id").toUuidString(); val type = ModelColumnType.valueOf(rs.getString("column_type")); add(if (rs.getString("column_kind") == "MANUAL") ManualModelColumn(id, rs.getString("name"), type) else CalculatedModelColumn(id, rs.getString("name"), type, rs.getString("formula"))) }
        } }
    }

    fun loadManifest(): WorkbookManifest {
        val metadata = connection.prepareStatement(
            "SELECT schema_version, manifest_revision FROM workbook_metadata WHERE singleton_key = 1",
        ).use { statement ->
            statement.executeQuery().use { rs ->
                check(rs.next()) { "Workbook metadata is missing" }
                rs.getInt("schema_version") to rs.getLong("manifest_revision")
            }
        }
        val sheetIds = connection.prepareStatement(
            "SELECT sheet_id FROM workbook_sheets ORDER BY sheet_order",
        ).use { statement ->
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) add(SheetId(rs.getBytes("sheet_id").toUuidString()))
                }
            }
        }
        return WorkbookManifest(
            version = metadata.first,
            revision = metadata.second,
            sheetIds = sheetIds,
        )
    }

    fun loadSheet(sheetId: SheetId): SheetDocument? {
        val document = loadSheetRecord(sheetId) ?: return null
        return SheetDocument(
            id = document.id,
            name = document.name,
            revision = document.revision,
            frame = document.frame,
            modelId = document.modelId,
            modelFormulaBindings = document.modelFormulaBindings,
            columnNames = document.columnNames,
            sorting = document.sorting,
            modelColumnBindings = loadModelColumnBindings(sheetId),
            presentation = SheetPresentation(
                rowHeights = loadSizes(sheetId, "row_presentation", "row_id", "height"),
                columnWidths = loadSizes(sheetId, "column_presentation", "column_id", "width"),
                formatOverrides = SheetFormatOverrides(
                    rows = loadFormats(sheetId, "row_format_presentation", "row_id", true),
                    columns = loadFormats(sheetId, "column_format_presentation", "column_id", true),
                    cells = loadFormats(sheetId, "cell_format_presentation", "cell_key", false),
                ),
            ),
            content = TabularContent(
                rows = loadRows(sheetId),
                columns = loadColumns(sheetId),
                cellContents = loadCells(sheetId),
            ),
        )
    }

    private fun loadSheetRecord(sheetId: SheetId): SheetRecord? {
        return connection.prepareStatement(
            """
            SELECT d.id, d.name, d.revision, d.model_id, d.model_formula_bindings, d.column_names, d.sorting,
                   f.position_x, f.position_y, f.frame_width, f.frame_height, f.visual_scale, f.z_index
            FROM sheet_documents d
            JOIN frame_state f ON f.sheet_id = d.id
            WHERE d.id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs ->
                if (!rs.next()) return null
                observeRead(SheetReadPart.DOCUMENT, sheetId, rs.getBytes("id"))
                SheetRecord(
                    id = SheetId(rs.getBytes("id").toUuidString()),
                    name = rs.getString("name"),
                    revision = rs.getLong("revision"),
                    modelId = rs.getBytes("model_id")?.toUuidString(),
                    modelFormulaBindings = rs.getString("model_formula_bindings")?.let { Json.decodeFromString<Map<String, BoundModelFormula>>(it) },
                    columnNames = Json.decodeFromString<Map<String, String>>(rs.getString("column_names")),
                    sorting = Json.decodeFromString<List<SortCriterion>>(rs.getString("sorting")),
                    frame = FrameState(
                        position = WorkspacePosition(
                            rs.getDouble("position_x"),
                            rs.getDouble("position_y"),
                        ),
                        size = SheetFrameSize(
                            rs.getDouble("frame_width"),
                            rs.getDouble("frame_height"),
                        ),
                        visualScale = rs.getDouble("visual_scale"),
                        zIndex = rs.getInt("z_index"),
                    ),
                )
            }
        }
    }

    fun loadSheetRevision(sheetId: SheetId): Long? =
        connection.prepareStatement("SELECT revision FROM sheet_documents WHERE id = ?").use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs ->
                if (rs.next()) rs.getLong("revision") else null
            }
        }

    fun loadStoredSchemaVersion(): Int? =
        connection.prepareStatement("SELECT schema_version FROM workbook_metadata WHERE singleton_key = 1")
            .use { statement ->
                statement.executeQuery().use { rs ->
                    if (rs.next()) rs.getInt("schema_version") else null
                }
            }

    private fun loadSizes(sheetId: SheetId, table: String, idColumn: String, sizeColumn: String): Map<String, Double> =
        connection.prepareStatement("SELECT $idColumn, $sizeColumn FROM $table WHERE sheet_id = ?").use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs ->
                buildMap {
                    while (rs.next()) put(rs.getBytes(idColumn).toUuidString(), rs.getDouble(sizeColumn))
                }
            }
        }

    private fun loadFormats(sheetId: SheetId, table: String, idColumn: String, binaryId: Boolean): Map<String, CellFormat> =
        connection.prepareStatement("SELECT $idColumn, format_kind, precision, font_weight, horizontal_alignment, text_color, fill_color FROM $table WHERE sheet_id = ?").use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs -> buildMap {
                while (rs.next()) {
                    val id = if (binaryId) rs.getBytes(idColumn).toUuidString() else rs.getString(idColumn)
                    val precision = rs.getObject("precision")?.let { rs.getInt("precision") }
                    val kind = rs.getString("format_kind")
                    put(id, CellFormat(
                        numberFormat = kind?.let { NumberFormat(it, precision) },
                        fontWeight = rs.getString("font_weight"),
                        horizontalAlignment = rs.getString("horizontal_alignment"),
                        textColor = rs.getString("text_color"),
                        fillColor = rs.getString("fill_color"),
                    ))
                }
            } }
        }

    private fun loadRows(sheetId: SheetId): List<RowId> =
        connection.prepareStatement(
            "SELECT sheet_id, row_id FROM sheet_rows WHERE sheet_id = ? ORDER BY row_order",
        ).use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        observeRead(SheetReadPart.ROW, sheetId, rs.getBytes("sheet_id"))
                        add(RowId(rs.getBytes("row_id").toUuidString()))
                    }
                }
            }
        }

    private fun loadColumns(sheetId: SheetId): List<ColumnId> =
        connection.prepareStatement(
            "SELECT sheet_id, column_id FROM sheet_columns WHERE sheet_id = ? ORDER BY column_order",
        ).use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        observeRead(SheetReadPart.COLUMN, sheetId, rs.getBytes("sheet_id"))
                        add(ColumnId(rs.getBytes("column_id").toUuidString()))
                    }
                }
            }
        }

    private fun loadModelColumnBindings(sheetId: SheetId): Map<String, ColumnId> =
        connection.prepareStatement("SELECT property_id, column_id FROM sheet_model_column_bindings WHERE sheet_id = ?").use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { result ->
                buildMap {
                    while (result.next()) {
                        put(result.getBytes("property_id").toUuidString(), ColumnId(result.getBytes("column_id").toUuidString()))
                    }
                }
            }
        }

    private fun loadCells(sheetId: SheetId): Map<CellCoordinate, String> =
        connection.prepareStatement(
            "SELECT sheet_id, row_id, column_id, raw_content FROM cells WHERE sheet_id = ?",
        ).use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeQuery().use { rs ->
                buildMap {
                    while (rs.next()) {
                        observeRead(SheetReadPart.CELL, sheetId, rs.getBytes("sheet_id"))
                        put(
                            CellCoordinate(
                                RowId(rs.getBytes("row_id").toUuidString()),
                                ColumnId(rs.getBytes("column_id").toUuidString()),
                            ),
                            rs.getString("raw_content"),
                        )
                    }
                }
            }
        }

    private fun observeRead(part: SheetReadPart, requestedSheetId: SheetId, returnedSheetId: ByteArray) {
        sheetReadObserver?.invoke(
            SheetReadEvent(part, requestedSheetId, SheetId(returnedSheetId.toUuidString())),
        )
    }
}

internal enum class SheetReadPart {
    DOCUMENT,
    ROW,
    COLUMN,
    CELL,
}

internal data class SheetReadEvent(
    val part: SheetReadPart,
    val requestedSheetId: SheetId,
    val returnedSheetId: SheetId,
)

private data class SheetRecord(
    val sorting: List<SortCriterion>,
    val columnNames: Map<String, String>,
    val modelFormulaBindings: Map<String, BoundModelFormula>?,
    val id: SheetId,
    val name: String,
    val revision: Long,
    val modelId: String?,
    val frame: FrameState,
)
