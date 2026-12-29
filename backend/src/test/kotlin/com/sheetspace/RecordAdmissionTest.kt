package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import java.nio.file.Files
import java.util.UUID

class RecordAdmissionTest {
    private val modelId = "10000000-0000-0000-0000-000000000001"
    private val propertyId = "10000000-0000-0000-0000-000000000002"
    private val sheetId = SheetId("10000000-0000-0000-0000-000000000003")

    private fun workbook(type: ModelColumnType = ModelColumnType.INT): WorkbookState {
        val column = ColumnId.generate()
        val sheet = SheetDocument(id = sheetId, name = "Records", content = TabularContent(emptyList(), listOf(column), emptyMap()), modelId = modelId, modelColumnBindings = mapOf(propertyId to column))
        return emptyWorkbookState().addSheet(sheet).copy(dataModels = mapOf(modelId to DataModel(modelId, "Model", listOf(ManualModelColumn(propertyId, "Value", type)))))
    }

    @Test
    fun `admission persists a complete record and safely retries the same identity`() = withSqliteStore { store ->
        store.saveWorkbook(workbook())
        val app = DefaultWorkbookApplication(store)
        val before = WorkbookReadTransportAdapter.bundle(store.loadWorkbookBundle())
        val row = RowId.generate().value
        val first = app.admitRecord(sheetId.value, 0, row, mapOf(propertyId to "42"), before)
        val retry = app.admitRecord(sheetId.value, 0, row, mapOf(propertyId to "42"), before)
        assertEquals(first.sheet, retry.sheet)
        assertEquals("42", retry.sheet.tabularContent.cells["A1"])
        assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, 0, row, mapOf(propertyId to "43"), before) }
        val second = app.admitRecord(sheetId.value, first.sheet.revision, RowId.generate().value, mapOf(propertyId to ""), WorkbookReadTransportAdapter.bundle(first.workbook))
        assertEquals(2, second.sheet.tabularContent.rowCount)
        assertEquals(second.sheet, store.loadSheet(sheetId))
    }

    @Test
    fun `admission validates distinct record stages only`() {
        var inspections = 0
        SqliteWorkbookStore.inMemory(calculatedAdmission = { current, updated ->
            rejectCalculatedOverrides(current, updated)
            inspections++
        }).use { store ->
            store.saveWorkbook(workbook())
            val app = DefaultWorkbookApplication(store)
            val firstRow = RowId.generate()
            inspections = 0
            val first = app.admitRecord(sheetId.value, 0, firstRow.value, mapOf(propertyId to "1"),
                WorkbookReadTransportAdapter.bundle(store.loadWorkbookBundle()), listOf(RecordRowOrder(sheetId.value, listOf(firstRow.value))))
            assertEquals(1, inspections)
            val secondRow = RowId.generate()
            inspections = 0
            val second = app.admitRecord(sheetId.value, first.sheet.revision, secondRow.value, mapOf(propertyId to "2"),
                WorkbookReadTransportAdapter.bundle(first.workbook), listOf(RecordRowOrder(sheetId.value, listOf(secondRow.value, firstRow.value))))
            assertEquals(2, inspections)
            assertEquals(listOf(secondRow, firstRow), second.sheet.tabularContent.rows)

            inspections = 0
            val request = RecordDeletionRequest(UUID.randomUUID().toString(), WorkbookReadTransportAdapter.bundle(second.workbook))
            app.deleteRecord(sheetId.value, secondRow.value, request)
            assertEquals(1, inspections)
            assertEquals(listOf(firstRow), store.loadSheet(sheetId)!!.tabularContent.rows)
        }
    }

    @Test
    fun `existing matching row is not evidence of admission`() = withSqliteStore { store ->
        val initial = workbook()
        val sheet = initial.documents.getValue(sheetId)
        val row = RowId.generate()
        val column = sheet.tabularContent.columns.single()
        val content = TabularContent(listOf(row), listOf(column), mapOf(CellCoordinate(row, column) to "42"))
        store.saveWorkbook(initial.replaceSheet(sheet.copy(content = content)))
        val app = DefaultWorkbookApplication(store)
        val before = WorkbookReadTransportAdapter.bundle(store.loadWorkbookBundle())
        assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, 0, row.value, mapOf(propertyId to "42"), before) }
        assertFailsWith<SheetRevisionConflict> { app.admitRecord(sheetId.value, 99, row.value, mapOf(propertyId to "42"), before) }
        assertEquals(1, app.loadSheet(sheetId.value).tabularContent.rowCount)
    }

    @Test
    fun `manual admission normalizes a new row identity and retries only the original command after reopening SQLite`() {
        val directory = Files.createTempDirectory("record-admission")
        val path = directory.resolve("workbook.db")
        val noncanonicalRow = "ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF"
        val row = RowId("abcdefab-cdef-4abc-8def-abcdefabcdef")
        val original = workbook()
        val before = WorkbookReadTransportAdapter.bundle(original)
        val values = mapOf(propertyId to "42")
        try {
            val committed = SqliteWorkbookStore(path).use { store ->
                store.saveWorkbook(original)
                val result = DefaultWorkbookApplication(store).admitRecord(sheetId.value, 0, noncanonicalRow, values, before)
                assertEquals(row, result.rowId)
                assertEquals(listOf(row), result.sheet.tabularContent.rows)
                assertEquals("42", result.sheet.tabularContent.cells["A1"])
                assertEquals(result.workbook, store.loadWorkbookBundle())
                result
            }

            SqliteWorkbookStore(path).use { store ->
                val app = DefaultWorkbookApplication(store)
                val retried = app.admitRecord(sheetId.value, 0, row.value, values, before)
                assertEquals(committed.copy(alreadyCommitted = true), retried)
                assertEquals(committed.workbook, store.loadWorkbookBundle())
                assertEquals(1, admissionReceipts(store))

                assertFailsWith<WorkbookApplicationException> {
                    app.admitRecord(sheetId.value, committed.sheet.revision, noncanonicalRow, values, before)
                }
                assertEquals(committed.workbook, store.loadWorkbookBundle())
                assertEquals(1, admissionReceipts(store))
            }
        } finally {
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun `invalid submissions and stale revisions leave the sheet untouched`() = withSqliteStore { store ->
        store.saveWorkbook(workbook())
        val app = DefaultWorkbookApplication(store)
        val before = store.loadSheet(sheetId)!!
        val guard = WorkbookReadTransportAdapter.bundle(store.loadWorkbookBundle())
        listOf(emptyMap(), mapOf(propertyId to "oops"), mapOf("unknown" to "1")).forEach { values ->
            assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, before.revision, RowId.generate().value, values, guard) }
        }
        assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, 0, "invalid", mapOf(propertyId to "1"), guard) }
        assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, -1, RowId.generate().value, mapOf(propertyId to "1"), guard) }
        assertFailsWith<WorkbookApplicationException> { app.admitRecord(RowId.generate().value, 0, RowId.generate().value, mapOf(propertyId to "1"), guard) }
        assertFailsWith<SheetRevisionConflict> { app.admitRecord(sheetId.value, 99, RowId.generate().value, mapOf(propertyId to "1"), guard) }
        assertEquals(before, store.loadSheet(sheetId))
    }

    @Test
    fun `missing model or binding cannot admit a record`() {
        val original = workbook()
        val sheet = original.documents.getValue(sheetId)
        listOf(sheet.copy(modelId = null, modelColumnBindings = emptyMap()), sheet.copy(modelColumnBindings = emptyMap())).forEach { invalid ->
            val app = DefaultWorkbookApplication(InMemoryWorkbookStore(original.replaceSheet(invalid)))
            assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, 0, RowId.generate().value, mapOf(propertyId to "1"), WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle())) }
        }
    }

    @Test
    fun `storage failure leaves the record uncommitted`() {
        var reject = false
        SqliteWorkbookStore.inMemory(calculatedAdmission = { _, _ -> if (reject) error("storage failure") }).use { store ->
            store.saveWorkbook(workbook())
            reject = true
            val app = DefaultWorkbookApplication(store)
            assertRejectedWithoutPersisting<IllegalStateException>(store) {
                app.admitRecord(sheetId.value, 0, RowId.generate().value, mapOf(propertyId to "4"), WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle()))
            }
        }
    }

    @Test
    fun `bound structure cannot be appended while unbound structure remains available`() {
        val store = InMemoryWorkbookStore(workbook())
        val app = DefaultWorkbookApplication(store)
        assertFailsWith<WorkbookApplicationException> { app.appendRow(sheetId.value, 0) }
        assertFailsWith<WorkbookApplicationException> { app.appendColumn(sheetId.value, 0) }
        val unbound = app.createSheet(CreateSheetCommand("Free"))
        val row = app.appendRow(unbound.id.value, unbound.revision)
        assertTrue(row.rowId in row.sheet.tabularContent.rows)
        val column = app.appendColumn(unbound.id.value, row.sheet.revision)
        assertTrue(column.columnId in app.loadSheet(unbound.id.value).tabularContent.columns)
    }

    @Test
    fun `declared types accept empty values and reject invalid values`() {
        val cases = listOf(ModelColumnType.STRING to "anything", ModelColumnType.INT to "12", ModelColumnType.FLOAT to "1.5", ModelColumnType.BOOLEAN to "TRUE")
        cases.forEach { (type, value) ->
            val app = DefaultWorkbookApplication(InMemoryWorkbookStore(workbook(type)))
            val first = app.admitRecord(sheetId.value, 0, RowId.generate().value, mapOf(propertyId to value), WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle()))
            val emptyRow = RowId.generate().value
            val guard = WorkbookReadTransportAdapter.bundle(first.workbook)
            app.admitRecord(sheetId.value, first.sheet.revision, emptyRow, mapOf(propertyId to ""), guard)
            app.admitRecord(sheetId.value, first.sheet.revision, emptyRow, mapOf(propertyId to ""), guard)
            if (type != ModelColumnType.STRING) assertFailsWith<WorkbookApplicationException> { app.admitRecord(sheetId.value, 2, RowId.generate().value, mapOf(propertyId to "bad"), WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle())) }
        }
    }

    @Test
    fun `record types follow spreadsheet literal classification`() {
        val cases = listOf(
            Triple(ModelColumnType.STRING, "\"12\"", true),
            Triple(ModelColumnType.STRING, "12", false),
            Triple(ModelColumnType.STRING, "TRUE", false),
            Triple(ModelColumnType.INT, "1.5", false),
            Triple(ModelColumnType.INT, " 1e2 ", true),
            Triple(ModelColumnType.INT, "\"1\"", false),
            Triple(ModelColumnType.FLOAT, "1e999", false),
            Triple(ModelColumnType.FLOAT, "\"1\"", false),
            Triple(ModelColumnType.BOOLEAN, " false ", true),
            Triple(ModelColumnType.BOOLEAN, "\"true\"", false),
            Triple(ModelColumnType.INT, "=1+1", true),
        )
        cases.forEach { (type, value, valid) ->
            val app = DefaultWorkbookApplication(InMemoryWorkbookStore(workbook(type)))
            val action = { app.admitRecord(sheetId.value, 0, RowId.generate().value, mapOf(propertyId to value), WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle())) }
            if (valid) action() else assertFailsWith<WorkbookApplicationException> { action() }
        }
    }
}

internal val RecordAdmissionResult.sheet: SheetDocument
    get() = workbook.sheetsInOrder.single { rowId in it.tabularContent.rows }
