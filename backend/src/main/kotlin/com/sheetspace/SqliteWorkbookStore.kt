package com.sheetspace

import java.nio.file.Path
import java.sql.Connection
import java.sql.DriverManager
import java.util.UUID

/**
 * SQLite [WorkbookStore] adapter.
 *
 * Dependency direction is deliberately one-way: this facade owns transaction orchestration,
 * [SqliteDatabase] owns JDBC lifecycle, and transaction-scoped readers/writers own SQL for their
 * aggregate responsibilities. [SqliteCellWriter] is the prepared sparse-cell operation used by
 * aggregate writes. Domain and [WorkbookStore] contracts do not depend on these SQLite details.
 */
class SqliteWorkbookStore internal constructor(
    internal val jdbcUrl: String,
    keepAliveConnection: Connection? = null,
    private val aggregateReadCheckpoint: (() -> Unit)? = null,
    private val sheetReadObserver: ((SheetReadEvent) -> Unit)? = null,
    private val calculatedAdmission: (WorkbookState, WorkbookState) -> Unit = ::rejectCalculatedOverrides,
) : WorkbookStore, AutoCloseable {
    private val database = SqliteDatabase(jdbcUrl, keepAliveConnection)
    private val updateLock = Any()

    constructor(dbPath: Path) : this("jdbc:sqlite:${dbPath.toAbsolutePath()}")

    override fun close() = database.close()

    override fun mutateLifecycle(transform: (WorkbookState) -> WorkbookState): WorkbookState = synchronized(updateLock) {
        database.transaction { conn ->
            val reader = reader(conn)
            val current = reader.loadWorkbookBundle()
            val updated = transform(current)
            rejectCalculatedOverrides(current, updated, allowNewCanonicalInstances = true)
            SqliteWorkbookWriter(conn, reader).persistChanges(current, updated)
            reader.loadWorkbookBundle()
        }
    }

    override fun mutateRecord(transform: (WorkbookState) -> RecordAdmissionStages): WorkbookState = synchronized(updateLock) {
        database.transaction { conn ->
            val reader = reader(conn)
            val current = reader.loadWorkbookBundle()
            val stages = transform(current)
            validateRecordStages(current, stages)
            SqliteWorkbookWriter(conn, reader).persistChanges(current, stages.ordered)
            reader.loadWorkbookBundle()
        }
    }

    private fun validateRecordStages(current: WorkbookState, stages: RecordAdmissionStages) {
        validateModelMetadata(stages.appended)
        calculatedAdmission(current, stages.appended)
        if (stages.appended !== stages.ordered) {
            calculatedAdmission(stages.appended, stages.ordered)
        }
    }

    override fun loadSheet(sheetId: SheetId): SheetDocument? {
        if (sheetId.value.toUuidBytesOrNull() == null) return null
        return database.transaction { conn -> reader(conn).loadSheet(sheetId) }
    }

    override fun loadWorkbookBundle(): WorkbookState = database.transaction { conn ->
        SqliteWorkbookReader(conn, aggregateReadCheckpoint, sheetReadObserver).loadWorkbookBundle()
    }

    override fun loadDataModels(): Map<String, DataModel> = database.transaction { conn ->
        reader(conn).loadDataModels()
    }

    /**
     * Writes cells after rejecting every target owned by a calculated property.
     *
     * Ownership is decided from the written sheets and the current declarations, so an ordinary
     * cell edit reads only the sheets it touches instead of decoding the whole workbook.
     */
    override fun writeCells(
        expectedRevisions: List<ExpectedSheetRevision>,
        writes: List<SheetCellWrite>,
    ): List<SheetDocument> {
        require(writes.isNotEmpty()) { "At least one cell write is required" }
        require(expectedRevisions.isNotEmpty()) { "Expected sheet revisions are required" }
        require(writes.map { Triple(it.sheetId, it.rowId, it.columnId) }.distinct().size == writes.size) {
            "Cell writes must target distinct coordinates"
        }
        require(expectedRevisions.map(ExpectedSheetRevision::sheetId).distinct().size == expectedRevisions.size) {
            "Expected sheet revisions must be distinct"
        }
        return synchronized(updateLock) {
            database.transaction { conn ->
                val reader = reader(conn)
                val writtenSheets = writes.map(SheetCellWrite::sheetId).distinct().associateWith { sheetId ->
                    reader.loadSheet(SheetId(sheetId)) ?: throw NoSuchElementException("Sheet not found: $sheetId")
                }
                val dataModels = reader.loadDataModels()
                writes.forEach { write ->
                    val sheet = writtenSheets.getValue(write.sheetId)
                    if (ColumnId(write.columnId) in calculatedModelColumns(sheet, dataModels)) {
                        throw WorkbookApplicationException(WorkbookApplicationError.CALCULATED_CELL_WRITE)
                    }
                }
                SqliteWorkbookWriter(conn, reader).writeCells(expectedRevisions, writes, writtenSheets)
            }
        }
    }

    override fun writePresentation(expectedRevision: ExpectedSheetRevision, writes: List<AxisSizeWrite>, formatWrites: List<FormatWrite>): SheetDocument =
        synchronized(updateLock) {
            database.transaction { conn ->
                val reader = reader(conn)
                SqliteWorkbookWriter(conn, reader).writePresentation(expectedRevision, writes, formatWrites)
            }
        }

    override fun updateSheetZOrder(writes: List<SheetZOrderWrite>): List<SheetDocument> {
        require(writes.isNotEmpty()) { "At least one z-order write is required" }
        require(writes.map { it.expectedRevision.sheetId }.distinct().size == writes.size) {
            "Z-order writes must target distinct sheets"
        }
        return synchronized(updateLock) {
            database.transaction { conn ->
                val reader = reader(conn)
                val writer = SqliteWorkbookWriter(conn, reader)
                val current = reader.loadWorkbookBundle()
                val required = writes.map { it.expectedRevision.sheetId }.toSet()
                val currentSheets = required.associateWith { sheetId ->
                    current.findSheet(SheetId(sheetId)) ?: throw NoSuchElementException("Sheet not found: $sheetId")
                }
                requireSheetRevisions(writes.map(SheetZOrderWrite::expectedRevision), required, currentSheets)
                val updated = writes.fold(current) { workbook, write ->
                    workbook.replaceSheet(
                        currentSheets.getValue(write.expectedRevision.sheetId).updateFrame { frame -> frame.update(zIndex = write.zIndex) },
                    )
                }
                writer.persistChanges(current, updated)
                writes.map { write ->
                    reader.loadSheet(SheetId(write.expectedRevision.sheetId))
                        ?: error("Updated sheet disappeared: ${write.expectedRevision.sheetId}")
                }
            }
        }
    }

    override fun updateWorkbook(
        expectedRevision: ExpectedSheetRevision?,
        transform: (WorkbookState) -> WorkbookState,
    ): WorkbookState = synchronized(updateLock) {
        database.transaction { conn ->
            val reader = reader(conn)
            val writer = SqliteWorkbookWriter(conn, reader)
            val current = reader.loadWorkbookBundle()
            val transformed = transform(current)
            val updated = if (transformed.functionRevisions == current.functionRevisions && transformed.functions.toSet() != current.functions.toSet()) {
                transformed.copy(functionRevisions = resolveFunctionReplacement(current, transformed.functions))
            } else {
                transformed
            }
            validateModelMetadata(updated)
            calculatedAdmission(current, updated)
            if (expectedRevision != null) {
                val currentSheet = current.findSheet(SheetId(expectedRevision.sheetId))
                if (currentSheet != null && currentSheet.revision != expectedRevision.revision) {
                    throw SheetRevisionConflict(
                        expectedRevision.sheetId,
                        expectedRevision.revision,
                        currentSheet.revision,
                    )
                }
            }

            writer.persistChanges(current, updated)
            reader.loadWorkbookBundle()
        }
    }

    internal fun loadStoredSchemaVersion(): Int? = database.connection { conn ->
        reader(conn).loadStoredSchemaVersion()
    }

    /** Every sheet read of this store is observable, so read amplification can be asserted. */
    private fun reader(conn: Connection) = SqliteWorkbookReader(conn, sheetReadObserver = sheetReadObserver)

    companion object {
        internal fun inMemory(
            sheetReadObserver: ((SheetReadEvent) -> Unit)? = null,
            calculatedAdmission: (WorkbookState, WorkbookState) -> Unit = ::rejectCalculatedOverrides,
        ): SqliteWorkbookStore {
            val jdbcUrl = "jdbc:sqlite:file:sheetspace-${UUID.randomUUID()}?mode=memory&cache=shared"
            return SqliteWorkbookStore(
                jdbcUrl,
                DriverManager.getConnection(jdbcUrl),
                sheetReadObserver = sheetReadObserver,
                calculatedAdmission = calculatedAdmission,
            )
        }
    }
}

private fun validateModelMetadata(workbook: WorkbookState) {
    require(workbook.dataModels.all { (id, model) -> id == model.id && isValidDataModel(model) }) { "Invalid model declaration" }
    require(workbook.documents.values.all { validModelColumnBindings(it, workbook.dataModels) }) { "Invalid sheet model column bindings" }
}
