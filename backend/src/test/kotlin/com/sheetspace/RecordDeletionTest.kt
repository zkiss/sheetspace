package com.sheetspace

import java.sql.SQLException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class RecordDeletionTest {
    @Test
    fun `deletion drops row presentation while preserving surviving presentation`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        scenario.admit()
        val sheet = store.loadSheet(scenario.target.id)!!
        val column = sheet.tabularContent.columns.first()
        val cell = "${scenario.row.value}\u0000${column.value}"
        store.writePresentation(ExpectedSheetRevision(sheet.id.value, sheet.revision), listOf(AxisSizeWrite("row", scenario.row.value, 40.0)), listOf(
            FormatWrite("row", scenario.row.value, properties = mapOf("fontWeight" to kotlinx.serialization.json.JsonPrimitive("bold"))),
            FormatWrite("cell", cell, properties = mapOf("fontWeight" to kotlinx.serialization.json.JsonPrimitive("bold"))),
        ))
        val before = store.loadWorkbookBundle()
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before))
        scenario.app.deleteRecord(sheet.id.value, scenario.row.value, request)
        val after = store.loadSheet(sheet.id)!!
        assertFalse(scenario.row.value in after.presentation.rowHeights)
        assertFalse(scenario.row.value in after.presentation.formatOverrides.rows)
        assertFalse(cell in after.presentation.formatOverrides.cells)
        assertEquals(sheet.presentation.columnWidths, after.presentation.columnWidths)
    }

    @Test
    fun `store boundary rejects injected calculated writes in surviving rows`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        scenario.admit()
        val before = store.loadWorkbookBundle()
        val request = prepareRecordDeletion(scenario.target.id.value, scenario.row.value, RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before)))
        assertFailsWith<WorkbookApplicationException> {
            store.mutateRecord { current ->
                val stages = deleteRecord(current, request)
                val sheet = stages.ordered.findSheet(scenario.target.id)!!
                val cell = CellCoordinate(sheet.tabularContent.rows.first(), sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT))
                val content = sheet.tabularContent
                val injected = stages.ordered.replaceSheet(sheet.copy(content = TabularContent(content.rows, content.columns, content.cellContents + (cell to "=1"))))
                RecordAdmissionStages(stages.appended, injected)
            }
        }
        assertEquals(before, store.loadWorkbookBundle())
    }
    @Test
    fun `deletion removes only the selected row and updates explicit cross-sheet order`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        scenario.admit()
        val before = store.loadWorkbookBundle()
        val target = before.findSheet(scenario.target.id)!!
        val other = before.findSheet(scenario.other.id)!!
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before), listOf(
            RecordRowOrder(other.id.value, other.tabularContent.rows.reversed().map { it.value }),
        ))
        val result = scenario.app.deleteRecord(target.id.value, scenario.row.value, request)
        val after = store.loadWorkbookBundle()
        assertEquals(scenario.row.value, result.rowId)
        assertEquals(WorkbookReadTransportAdapter.bundle(after), result.workbook)
        assertEquals(target.tabularContent.rows - scenario.row, after.findSheet(target.id)!!.tabularContent.rows)
        assertTrue(after.findSheet(target.id)!!.tabularContent.cellContents.keys.none { it.rowId == scenario.row })
        assertEquals(other.tabularContent.rows.reversed(), after.findSheet(other.id)!!.tabularContent.rows)
        assertEquals(before.findSheet(scenario.untouched.id)!!.revision, after.findSheet(scenario.untouched.id)!!.revision)
        assertFailsWith<SheetRevisionConflict> { scenario.app.deleteRecord(target.id.value, scenario.row.value, request) }
        assertFailsWith<SheetRevisionConflict> { scenario.app.deleteRecord(target.id.value, RowId.generate().value, request) }
        assertEquals(after, store.loadWorkbookBundle())
    }

    @Test
    fun `bad guards orders and row identities cannot change the workbook`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        val before = store.loadWorkbookBundle()
        val target = before.findSheet(scenario.target.id)!!
        val row = target.tabularContent.rows.first()
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before))
        assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(target.id.value, RowId.generate().value, request) }
        assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(target.id.value, row.value, request.copy(rowOrders = listOf(RecordRowOrder(target.id.value, emptyList()))) ) }
        assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(target.id.value, row.value, request.copy(rowOrders = listOf(RecordRowOrder(target.id.value, emptyList()), RecordRowOrder(target.id.value.uppercase(), emptyList())))) }
        assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(target.id.value, row.value, request.copy(before = request.before.copy(manifest = request.before.manifest.copy(revision = request.before.manifest.revision + 1)))) }
        assertEquals(before, store.loadWorkbookBundle())
    }

    @Test
    fun `failed row deletion rolls back the entire mutation`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        scenario.admit()
        val before = store.loadWorkbookBundle()
        val other = before.findSheet(scenario.other.id)!!
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before), listOf(
            RecordRowOrder(other.id.value, other.tabularContent.rows.reversed().map { it.value }),
        ))
        admissionSql(store, "CREATE TRIGGER fail_delete BEFORE DELETE ON sheet_rows BEGIN SELECT RAISE(ABORT, 'failed'); END")
        assertFailsWith<SQLException> { scenario.app.deleteRecord(scenario.target.id.value, scenario.row.value, request) }
        admissionSql(store, "DROP TRIGGER fail_delete")
        assertEquals(before, store.loadWorkbookBundle())
    }
}
