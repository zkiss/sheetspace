package com.sheetspace

import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import java.sql.DriverManager
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class RecordFormulaValidationTest {
    private val modelId = "10000000-0000-0000-0000-000000000001"
    private val property = "10000000-0000-0000-0000-000000000002"
    private val sheetId = SheetId("10000000-0000-0000-0000-000000000003")

    private fun workbook(type: ModelColumnType = ModelColumnType.INT): WorkbookState {
        val column = ColumnId.generate()
        val sheet = SheetDocument(id = sheetId, name = "Records", content = TabularContent(emptyList(), listOf(column), emptyMap()), modelId = modelId, modelColumnBindings = mapOf(property to column))
        return emptyWorkbookState().addSheet(sheet).copy(dataModels = mapOf(modelId to DataModel(modelId, "Model", listOf(ManualModelColumn(property, "Value", type)))))
    }

    @Test
    fun `static guards reject known mismatches and accept unknown formula result types`() {
        val cases = listOf(
            Triple(ModelColumnType.INT, "42", true),
            Triple(ModelColumnType.INT, "1.5", false),
            Triple(ModelColumnType.FLOAT, "1.5", true),
            Triple(ModelColumnType.INT, "1e3", true),
            Triple(ModelColumnType.INT, "1e999", false),
            Triple(ModelColumnType.INT, "0x10", false),
            Triple(ModelColumnType.STRING, "\"42\"", true),
            Triple(ModelColumnType.STRING, "42", false),
            Triple(ModelColumnType.STRING, "text", true),
            Triple(ModelColumnType.BOOLEAN, " false ", true),
            Triple(ModelColumnType.STRING, "\"a\"\"b\"", true),
            Triple(ModelColumnType.INT, "=FALSE", false),
            Triple(ModelColumnType.INT, "=\"a\"\"b\"", false),
            Triple(ModelColumnType.INT, "=\"a\"b\"", true),
            Triple(ModelColumnType.INT, "=\"\"\"", true),
            Triple(ModelColumnType.BOOLEAN, "1", false),
            Triple(ModelColumnType.FLOAT, "", true),
            Triple(ModelColumnType.DATE, "@date:2024-02-29", true),
            Triple(ModelColumnType.DATE, "@date:2026-02-29", false),
            Triple(ModelColumnType.DATE, "@date:0000-01-01", false),
            Triple(ModelColumnType.DATE, "@date:2026/01/01", false),
            Triple(ModelColumnType.DATETIME, "@datetime:2026-02-28 12:34", true),
            Triple(ModelColumnType.DATETIME, "@datetime:2026-02-28 24:00", false),
            Triple(ModelColumnType.DATETIME, "@datetime:2026-02-28", false),
            Triple(ModelColumnType.DATETIME, "@datetime:2026-02-30 12:00", false),
            Triple(ModelColumnType.DATETIME, "@datetime:2026-02-28 12:00Z", false),
            Triple(ModelColumnType.DATETIME, "@datetime:2026-02-28 12:34:56.123456789", true),
            Triple(ModelColumnType.DATETIME, "@date:2026-02-28", false),
            Triple(ModelColumnType.INT, "=42", true),
            Triple(ModelColumnType.INT, "=1.5", false),
            Triple(ModelColumnType.FLOAT, "=42", true),
            Triple(ModelColumnType.INT, "=TRUE", false),
            Triple(ModelColumnType.STRING, "=\"text\"", true),
            Triple(ModelColumnType.INT, "=\"text\"", false),
            Triple(ModelColumnType.INT, "=1/2", true),
            Triple(ModelColumnType.INT, "=1/0", true),
            Triple(ModelColumnType.INT, "=UNKNOWN(1)", true),
            Triple(ModelColumnType.INT, "=@A[1]", true),
        )
        cases.forEach { (type, content, expected) ->
            assertEquals(expected, matchesStaticType(content, type), "$type $content")
        }
    }

    @Test
    fun `temporal model admission survives reopening a fresh sqlite database`() {
        val database = java.nio.file.Files.createTempFile("sheetspace-temporal-", ".sqlite")
        try {
            for (type in listOf(ModelColumnType.DATE, ModelColumnType.DATETIME)) {
                java.nio.file.Files.deleteIfExists(database)
                val content = if (type == ModelColumnType.DATE) "@date:2026-02-28" else "@datetime:2026-02-28 12:34:56.123456789"
                SqliteWorkbookStore(database).use { store ->
                    store.saveWorkbook(workbook(type))
                    val app = DefaultWorkbookApplication(store)
                    val before = store.loadWorkbookBundle()
                    val row = RowId.generate()
                    assertFailsWith<WorkbookApplicationException> {
                        app.admitRecord(sheetId.value, 0, row.value, mapOf(property to "42"), WorkbookReadTransportAdapter.bundle(before))
                    }
                    app.admitRecord(sheetId.value, 0, row.value, mapOf(property to content), WorkbookReadTransportAdapter.bundle(before))
                }
                SqliteWorkbookStore(database).use { store ->
                    val reopened = store.loadWorkbookBundle()
                    assertEquals(type, reopened.dataModels.getValue(modelId).columns.single().type)
                    assertEquals(content, reopened.documents.getValue(sheetId).tabularContent.cellContents.values.single())
                }
            }
        } finally { java.nio.file.Files.deleteIfExists(database) }
    }

    @Test
    fun `native rejection is atomic and formula admissions do not depend on calculated values`() {
        SqliteWorkbookStore.inMemory().use { store ->
            val source = SheetDocument(id = SheetId.generate(), name = "Source", content = TabularContent(rowCount = 1, columnCount = 1))
            val coordinate = CellCoordinate(source.tabularContent.rows.single(), source.tabularContent.columns.single())
            val withValue = source.copy(content = TabularContent(source.tabularContent.rows, source.tabularContent.columns, mapOf(coordinate to "3")))
            store.saveWorkbook(workbook().addSheet(withValue))
            val app = DefaultWorkbookApplication(store)
            val before = store.loadWorkbookBundle()
            val row = RowId.generate()
            val column = before.documents.getValue(sheetId).tabularContent.columns.single()
            for (content in listOf("wrong", "1.5", "=TRUE", "=\"wrong\"")) {
                val failure = assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, 0, row.value, mapOf(property to content), WorkbookReadTransportAdapter.bundle(before)) }
                assertEquals(WorkbookApplicationError.INVALID_MODEL_RECORD, failure.error)
                assertEquals(before, store.loadWorkbookBundle())
                assertEquals(0, receipts(store))
            }
            val expression = "=@${source.id.value}!${coordinate.columnId.value}[${coordinate.rowId.value}]"
            val first = app.admitRecord(sheetId.value, 0, row.value, mapOf(property to expression), WorkbookReadTransportAdapter.bundle(before))
            assertEquals(expression, first.sheet.tabularContent.cellContents.getValue(CellCoordinate(row, column)))
            assertEquals(1, receipts(store))
            app.writeCells(CellPatchCommand(listOf(ExpectedSheetRevision(source.id.value, source.revision)), listOf(SheetCellWrite(source.id.value, coordinate.rowId.value, coordinate.columnId.value, "wrong type"))))
            assertEquals(first.sheet, app.admitRecord(sheetId.value, 0, row.value, mapOf(property to expression), WorkbookReadTransportAdapter.bundle(before)).sheet)
            app.admitRecord(sheetId.value, first.sheet.revision, RowId.generate().value, mapOf(property to expression), WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle()))
            assertEquals(2, receipts(store))
            assertEquals(2, store.loadSheet(sheetId)!!.tabularContent.rowCount)
        }
    }

    @Test
    fun `admission can depend on an existing calculated property and materializes the new calculated row`() {
        SqliteWorkbookStore.inMemory().use { store ->
            store.saveWorkbook(lifecycleBoundWorkbook(lifecycleWorkbook()))
            val sheet = store.loadWorkbookBundle().sheetsInOrder.first()
            val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
            val expression = "=@${output.value}[${sheet.tabularContent.rows.first().value}]"
            val row = RowId.generate()
            val result = DefaultWorkbookApplication(store).admitRecord(sheet.id.value, sheet.revision, row.value, mapOf(LIFECYCLE_INPUT to expression), WorkbookReadTransportAdapter.bundle(store.loadWorkbookBundle()))
            assertEquals(3, result.sheet.tabularContent.rowCount)
            assertEquals(expression, result.sheet.tabularContent.cellContents.getValue(CellCoordinate(row, sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT))))
            assertTrue(result.sheet.tabularContent.cellContents.getValue(CellCoordinate(row, output)).startsWith("="))
        }
    }

    @Test
    fun `direct HTTP rejects known type mismatches but persists unevaluated formulas`() {
        SqliteWorkbookStore.inMemory().use { store ->
            store.saveWorkbook(workbook())
            testApplication {
                application { module(DefaultWorkbookApplication(store)) }
                val before = store.loadWorkbookBundle()
                val row = RowId.generate().value
                for (formula in listOf("text", "=1.5", "=TRUE")) {
                    val response = client.post("/api/sheets/${sheetId.value}/records") {
                        header("If-Match", 0)
                        jsonBody(Json.encodeToString(RecordAdmissionRequest(row, mapOf(property to formula), WorkbookReadTransportAdapter.bundle(before))))
                    }
                    assertEquals(HttpStatusCode.BadRequest, response.status)
                    assertEquals(before, store.loadWorkbookBundle())
                    assertEquals(0, receipts(store))
                }
                val accepted = client.post("/api/sheets/${sheetId.value}/records") {
                    header("If-Match", 0)
                    jsonBody(Json.encodeToString(RecordAdmissionRequest(row, mapOf(property to "=UNKNOWN(1)/0"), WorkbookReadTransportAdapter.bundle(before))))
                }
                assertEquals(HttpStatusCode.OK, accepted.status)
                assertEquals(1, receipts(store))
            }
        }
    }

    private fun receipts(store: SqliteWorkbookStore): Int = DriverManager.getConnection(store.jdbcUrl).use { connection ->
        connection.createStatement().use { statement -> statement.executeQuery("SELECT COUNT(*) FROM record_admissions").use { result -> result.next(); result.getInt(1) } }
    }
}
