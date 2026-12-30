package com.sheetspace

import java.sql.Connection
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Persists normalized workbook aggregates inside one caller-owned transaction.
 *
 * Sheet documents own their name and revision, frames own spatial state, and tabular content owns
 * row, column, and sparse-cell records.  Ordinary mutations therefore update only their owning
 * records; aggregate replacement is reserved for workbook creation/bootstrap and deletion.
 */
internal class SqliteWorkbookWriter(
    private val connection: Connection,
    private val reader: SqliteWorkbookReader,
) {
    private val presentationWriter = SqlitePresentationWriter(connection)
    private val cellWriter = SqliteCellWriter(connection)

    /**
     * Writes the given cells, reusing the sheets the caller already loaded for its own decisions.
     */
    fun writeCells(
        expectedRevisions: List<ExpectedSheetRevision>,
        writes: List<SheetCellWrite>,
        loadedSheets: Map<String, SheetDocument> = emptyMap(),
    ): List<SheetDocument> {
        val sheetOrder = writes.map(SheetCellWrite::sheetId).distinct()
        val expectedBySheet = expectedRevisions.associateBy(ExpectedSheetRevision::sheetId)
        val currentBySheet = sheetOrder.associateWith { sheetId ->
            loadedSheets[sheetId] ?: reader.loadSheet(SheetId(sheetId)) ?: throw NoSuchElementException("Sheet not found: $sheetId")
        }
        requireSheetRevisions(expectedRevisions, sheetOrder.toSet(), currentBySheet)
        val effectiveWrites = writes.groupBy(SheetCellWrite::sheetId).mapValues { (sheetId, sheetWrites) ->
            val current = currentBySheet.getValue(sheetId)
            sheetWrites.mapNotNull { write ->
                val coordinate = CellCoordinate(RowId(write.rowId), ColumnId(write.columnId))
                require(coordinate.rowId in current.tabularContent.rows && coordinate.columnId in current.tabularContent.columns) {
                    "Cell coordinate does not belong to sheet"
                }
                val before = current.tabularContent.cellContents[coordinate]
                val after = write.raw.ifEmpty { null }
                if (before == after) null else CellWrite(coordinate, write.raw)
            }
        }
        sheetOrder.forEach { sheetId ->
            val changes = effectiveWrites.getValue(sheetId)
            if (changes.isNotEmpty()) {
                incrementSheetRevision(SheetId(sheetId), expectedBySheet.getValue(sheetId).revision)
                cellWriter.apply(SheetId(sheetId), changes)
            }
        }
        return sheetOrder.map { sheetId ->
            reader.loadSheet(SheetId(sheetId)) ?: error("Updated sheet disappeared: $sheetId")
        }
    }

    fun writePresentation(expected: ExpectedSheetRevision, writes: List<AxisSizeWrite>, formatWrites: List<FormatWrite> = emptyList()): SheetDocument {
        val sheetId = SheetId(expected.sheetId)
        val current = reader.loadSheet(sheetId) ?: throw NoSuchElementException("Sheet not found: ${expected.sheetId}")
        if (current.revision != expected.revision) throw SheetRevisionConflict(expected.sheetId, expected.revision, current.revision)
        if (writes.isEmpty() && formatWrites.isEmpty()) throw WorkbookApplicationException(WorkbookApplicationError.INVALID_SHEET_PRESENTATION)
        val updatedPresentation = if (formatWrites.isNotEmpty()) validatedFormatWrites(current, formatWrites) else current.presentation
        if (writes.isNotEmpty()) validatedPresentationWrites(current, writes)
        incrementSheetRevision(sheetId, expected.revision)
        presentationWriter.apply(sheetId, writes)
        if (formatWrites.isNotEmpty()) presentationWriter.persistChanges(sheetId, current.presentation, updatedPresentation)
        return reader.loadSheet(sheetId) ?: error("Updated sheet disappeared: ${expected.sheetId}")
    }

    fun persistChanges(current: WorkbookState, updated: WorkbookState) {
        if (current.functions != updated.functions || updated.functionRevisions.isNotEmpty() && current.functionRevisions != updated.functionRevisions) {
            val revisions = updated.functions.associate { function ->
                val supplied = updated.functionRevisions[function.name]
                val previous = current.functionRevisions[function.name]
                val oldFunction = current.functions.find { it.name == function.name }
                val revision = supplied ?: previous?.let { it.copy(revision = it.revision + if (oldFunction == function) 0 else 1) }
                    ?: FunctionRevision(java.util.UUID.randomUUID().toString(), 0)
                function.name to revision
            }
            replaceFunctions(updated.functions, revisions)
        }
        updated.dataModels.values.forEach { updatedModel ->
            val currentModel = current.dataModels[updatedModel.id]
            when {
                currentModel == null -> insertDataModel(updatedModel)
                currentModel != updatedModel -> persistDataModelChanges(updatedModel)
            }
        }

        current.documents.keys
            .filterNot(updated.documents::containsKey)
            .forEach(::deleteSheet)

        updated.sheetsInOrder.forEach { updatedSheet ->
            val currentSheet = current.findSheet(updatedSheet.id)
            when {
                currentSheet == null -> insertSheet(updatedSheet)
                currentSheet != updatedSheet -> persistSheetChanges(currentSheet, updatedSheet)
            }
        }

        (current.dataModels.keys - updated.dataModels.keys).forEach { id ->
            connection.prepareStatement("DELETE FROM data_models WHERE id = ?").use { statement ->
                statement.setBytes(1, id.toUuidBytes())
                statement.executeUpdate()
            }
        }

        if (current.manifest != updated.manifest) replaceManifest(updated.manifest)
    }

    private fun replaceFunctions(functions: List<CustomFunction>, revisions: Map<String, FunctionRevision>) {
        connection.prepareStatement("UPDATE workbook_functions SET definitions = ? WHERE singleton_key = 1").use { statement ->
            statement.setString(1, Json.encodeToString(functions))
            statement.executeUpdate()
        }
        connection.createStatement().use { it.executeUpdate("DELETE FROM function_revisions") }
        connection.prepareStatement("INSERT INTO function_revisions (name, id, revision) VALUES (?, ?, ?)").use { statement ->
            functions.forEach { function ->
                val version = revisions.getValue(function.name)
                statement.setString(1, function.name)
                statement.setString(2, version.id)
                statement.setLong(3, version.revision)
                statement.addBatch()
            }
            statement.executeBatch()
        }
    }

    private fun insertSheet(sheet: SheetDocument) {
        connection.prepareStatement(
            "INSERT INTO sheet_documents (id, name, content_kind, revision, model_id, model_formula_bindings, column_names, sorting) VALUES (?, ?, 'TABULAR', ?, ?, ?, ?, ?)",
        ).use { statement ->
            statement.setBytes(1, sheet.id.value.toUuidBytes())
            statement.setString(2, sheet.name)
            statement.setLong(3, sheet.revision)
            statement.setBytes(4, sheet.modelId?.toUuidBytes())
            statement.setString(5, sheet.modelFormulaBindings?.let { Json.encodeToString(it) })
            statement.setString(6, Json.encodeToString(sheet.columnNames))
            statement.setString(7, Json.encodeToString(sheet.sorting))
            statement.executeUpdate()
        }
        insertFrame(sheet)
        insertTabularContent(sheet.id, sheet.tabularContent)
        insertModelColumnBindings(sheet)
        presentationWriter.persistChanges(sheet.id, SheetPresentation(), sheet.presentation)
    }

    private fun insertDataModel(model: DataModel) {
        connection.prepareStatement("INSERT INTO data_models (id, name) VALUES (?, ?)").use { statement -> statement.setBytes(1, model.id.toUuidBytes()); statement.setString(2, model.name); statement.executeUpdate() }
        insertDataModelColumns(model)
    }

    private fun persistDataModelChanges(model: DataModel) {
        connection.prepareStatement("UPDATE data_models SET name = ?, revision = revision + 1 WHERE id = ?").use { statement ->
            statement.setString(1, model.name)
            statement.setBytes(2, model.id.toUuidBytes())
            statement.executeUpdate()
        }
        connection.prepareStatement("DELETE FROM data_model_columns WHERE model_id = ?").use { statement ->
            statement.setBytes(1, model.id.toUuidBytes())
            statement.executeUpdate()
        }
        insertDataModelColumns(model)
    }

    private fun insertDataModelColumns(model: DataModel) {
        connection.prepareStatement("INSERT INTO data_model_columns (model_id, id, name, column_kind, column_type, formula, column_order) VALUES (?, ?, ?, ?, ?, ?, ?)").use { statement ->
            model.columns.forEachIndexed { index, column ->
                statement.setBytes(1, model.id.toUuidBytes()); statement.setBytes(2, column.id.toUuidBytes()); statement.setString(3, column.name)
                statement.setString(4, if (column is ManualModelColumn) "MANUAL" else "CALCULATED"); statement.setString(5, column.type.name); statement.setString(6, (column as? CalculatedModelColumn)?.formula); statement.setInt(7, index); statement.addBatch()
            }; statement.executeBatch()
        }
    }

    private fun persistSheetChanges(current: SheetDocument, updated: SheetDocument) {
        val updatedRows = connection.prepareStatement(
            """
            UPDATE sheet_documents
            SET name = ?, content_kind = 'TABULAR', model_id = ?, model_formula_bindings = ?, column_names = ?, sorting = ?, revision = revision + 1
            WHERE id = ? AND revision = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, updated.name)
            statement.setBytes(2, updated.modelId?.toUuidBytes())
            statement.setString(3, updated.modelFormulaBindings?.let { Json.encodeToString(it) })
            statement.setString(4, Json.encodeToString(updated.columnNames))
            statement.setString(5, Json.encodeToString(updated.sorting))
            statement.setBytes(6, updated.id.value.toUuidBytes())
            statement.setLong(7, current.revision)
            statement.executeUpdate()
        }
        if (updatedRows == 0) {
            throw SheetRevisionConflict(
                updated.id.value,
                current.revision,
                reader.loadSheetRevision(updated.id) ?: -1,
            )
        }

        if (current.frame != updated.frame) connection.prepareStatement(
            """
            UPDATE frame_state
            SET position_x = ?, position_y = ?, frame_width = ?, frame_height = ?, visual_scale = ?, z_index = ?
            WHERE sheet_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setDouble(1, updated.frame.position.x)
            statement.setDouble(2, updated.frame.position.y)
            statement.setDouble(3, updated.frame.size.width)
            statement.setDouble(4, updated.frame.size.height)
            statement.setDouble(5, updated.frame.visualScale)
            statement.setInt(6, updated.frame.zIndex)
            statement.setBytes(7, updated.id.value.toUuidBytes())
            statement.executeUpdate()
        }
        persistTabularChanges(updated.id, current.tabularContent, updated.tabularContent)
        if (current.modelColumnBindings != updated.modelColumnBindings) {
            connection.prepareStatement("DELETE FROM sheet_model_column_bindings WHERE sheet_id = ?").use { statement ->
                statement.setBytes(1, updated.id.value.toUuidBytes())
                statement.executeUpdate()
            }
            insertModelColumnBindings(updated)
        }
        presentationWriter.persistChanges(updated.id, current.presentation, updated.presentation)
    }

    private fun insertModelColumnBindings(sheet: SheetDocument) {
        if (sheet.modelColumnBindings.isEmpty()) return
        connection.prepareStatement("INSERT INTO sheet_model_column_bindings (sheet_id, property_id, column_id) VALUES (?, ?, ?)").use { statement ->
            sheet.modelColumnBindings.forEach { (propertyId, columnId) ->
                statement.setBytes(1, sheet.id.value.toUuidBytes())
                statement.setBytes(2, propertyId.toUuidBytes())
                statement.setBytes(3, columnId.value.toUuidBytes())
                statement.addBatch()
            }
            statement.executeBatch()
        }
    }

    private fun persistTabularChanges(
        sheetId: SheetId,
        current: TabularContent,
        updated: TabularContent,
    ) {
        persistStructureChanges(sheetId, "sheet_rows", "row_id", current.rows, updated.rows)
        persistStructureChanges(sheetId, "sheet_columns", "column_id", current.columns, updated.columns)

        val writes = (current.cellContents.keys + updated.cellContents.keys)
            .distinct()
            .mapNotNull { coordinate ->
                val before = current.cellContents[coordinate]
                val after = updated.cellContents[coordinate]
                if (before == after) null else CellWrite(coordinate, after.orEmpty())
            }
        if (writes.isNotEmpty()) cellWriter.apply(sheetId, writes)
    }

    private fun <T : Any> persistStructureChanges(
        sheetId: SheetId,
        table: String,
        idColumn: String,
        current: List<T>,
        updated: List<T>,
    ) {
        val removed = current.toSet() - updated.toSet()
        if (removed.isNotEmpty()) {
            connection.prepareStatement("DELETE FROM $table WHERE sheet_id = ? AND $idColumn = ?").use { statement ->
                removed.forEach { id ->
                    statement.setBytes(1, sheetId.value.toUuidBytes())
                    statement.setBytes(2, id.uuidBytes())
                    statement.addBatch()
                }
                statement.executeBatch()
            }
        }

        val retained = current.filter { it in updated }
        val reordered = removed.isNotEmpty() || retained.map { updated.indexOf(it) } != retained.indices.toList()
        if (reordered) reorderStructure(sheetId, table, idColumn, retained, updated, current.size)

        val additions = updated.filterNot { it in current }
        if (additions.isNotEmpty()) {
            val orderColumn = if (table == "sheet_rows") "row_order" else "column_order"
            connection.prepareStatement(
                "INSERT INTO $table (sheet_id, $idColumn, $orderColumn) VALUES (?, ?, ?)",
            ).use { statement ->
                additions.forEach { id ->
                    statement.setBytes(1, sheetId.value.toUuidBytes())
                    statement.setBytes(2, id.uuidBytes())
                    statement.setInt(3, updated.indexOf(id))
                    statement.addBatch()
                }
                statement.executeBatch()
            }
        }
    }

    private fun <T : Any> reorderStructure(
        sheetId: SheetId,
        table: String,
        idColumn: String,
        retained: List<T>,
        updated: List<T>,
        previousSize: Int,
    ) {
        val orderColumn = if (table == "sheet_rows") "row_order" else "column_order"
        connection.prepareStatement("UPDATE $table SET $orderColumn = $orderColumn + ? WHERE sheet_id = ?").use { statement ->
            statement.setInt(1, maxOf(previousSize, updated.size))
            statement.setBytes(2, sheetId.value.toUuidBytes())
            statement.executeUpdate()
        }
        connection.prepareStatement("UPDATE $table SET $orderColumn = ? WHERE sheet_id = ? AND $idColumn = ?").use { statement ->
            retained.forEach { id ->
                statement.setInt(1, updated.indexOf(id))
                statement.setBytes(2, sheetId.value.toUuidBytes())
                statement.setBytes(3, id.uuidBytes())
                statement.addBatch()
            }
            statement.executeBatch()
        }
    }

    private fun Any.uuidBytes(): ByteArray = when (this) {
        is RowId -> value.toUuidBytes()
        is ColumnId -> value.toUuidBytes()
        else -> error("Unsupported tabular identity: $this")
    }

    private fun insertFrame(sheet: SheetDocument) {
        connection.prepareStatement(
            """
            INSERT INTO frame_state (
                sheet_id, position_x, position_y, frame_width, frame_height, visual_scale, z_index
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setBytes(1, sheet.id.value.toUuidBytes())
            statement.setDouble(2, sheet.frame.position.x)
            statement.setDouble(3, sheet.frame.position.y)
            statement.setDouble(4, sheet.frame.size.width)
            statement.setDouble(5, sheet.frame.size.height)
            statement.setDouble(6, sheet.frame.visualScale)
            statement.setInt(7, sheet.frame.zIndex)
            statement.executeUpdate()
        }
    }

    private fun insertTabularContent(sheetId: SheetId, content: TabularContent) {
        connection.prepareStatement(
            "INSERT INTO sheet_rows (sheet_id, row_id, row_order) VALUES (?, ?, ?)",
        ).use { statement ->
            content.rows.forEachIndexed { index, rowId ->
                statement.setBytes(1, sheetId.value.toUuidBytes())
                statement.setBytes(2, rowId.value.toUuidBytes())
                statement.setInt(3, index)
                statement.addBatch()
            }
            statement.executeBatch()
        }
        connection.prepareStatement(
            "INSERT INTO sheet_columns (sheet_id, column_id, column_order) VALUES (?, ?, ?)",
        ).use { statement ->
            content.columns.forEachIndexed { index, columnId ->
                statement.setBytes(1, sheetId.value.toUuidBytes())
                statement.setBytes(2, columnId.value.toUuidBytes())
                statement.setInt(3, index)
                statement.addBatch()
            }
            statement.executeBatch()
        }
        cellWriter.replace(sheetId, content.cellContents)
    }

    private fun incrementSheetRevision(sheetId: SheetId, expectedRevision: Long) {
        val updatedRows = connection.prepareStatement(
            "UPDATE sheet_documents SET revision = revision + 1 WHERE id = ? AND revision = ?",
        ).use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.setLong(2, expectedRevision)
            statement.executeUpdate()
        }
        if (updatedRows == 0) {
            throw SheetRevisionConflict(
                sheetId.value,
                expectedRevision,
                reader.loadSheetRevision(sheetId) ?: -1,
            )
        }
    }

    private fun deleteSheet(sheetId: SheetId) {
        connection.prepareStatement("DELETE FROM sheet_documents WHERE id = ?").use { statement ->
            statement.setBytes(1, sheetId.value.toUuidBytes())
            statement.executeUpdate()
        }
    }

    private fun replaceManifest(manifest: WorkbookManifest) {
        connection.prepareStatement(
            """
            UPDATE workbook_metadata
            SET schema_version = ?, manifest_revision = ?
            WHERE singleton_key = 1
            """.trimIndent(),
        ).use { statement ->
            statement.setInt(1, manifest.version)
            statement.setLong(2, manifest.revision)
            statement.executeUpdate()
        }
        connection.createStatement().use { it.executeUpdate("DELETE FROM workbook_sheets") }
        connection.prepareStatement(
            "INSERT INTO workbook_sheets (sheet_id, sheet_order) VALUES (?, ?)",
        ).use { statement ->
            manifest.sheetIds.forEachIndexed { index, sheetId ->
                statement.setBytes(1, sheetId.value.toUuidBytes())
                statement.setInt(2, index)
                statement.addBatch()
            }
            statement.executeBatch()
        }
    }
}
