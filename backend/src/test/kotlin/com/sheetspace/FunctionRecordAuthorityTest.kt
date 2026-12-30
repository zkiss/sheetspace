package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class FunctionRecordAuthorityTest {
    @Test
    fun `custom functions persist as supplied and are not evaluated to admit records`() {
        SqliteWorkbookStore.inMemory().use { store ->
            val workbook = lifecycleBoundWorkbook(lifecycleWorkbook())
            store.seedWorkbook(workbook)
            val app = DefaultWorkbookApplication(store)
            val declaration = CustomFunction("f", emptyList(), "=UNKNOWN(1)/0")
            val saved = app.setFunction(workbook, declaration, null)
            val sheet = saved.sheetsInOrder.first()
            assertEquals(declaration.body, store.loadWorkbookBundle().functions.single().body)
            val result = app.admitRecord(sheet.id.value, sheet.revision, RowId.generate().value,
                mapOf(LIFECYCLE_INPUT to "=f()"), WorkbookReadTransportAdapter.bundle(saved))
            assertEquals(sheet.tabularContent.rowCount + 1, result.sheet.tabularContent.rowCount)
            assertTrue(result.sheet.tabularContent.cellContents.values.contains("=f()"))
        }
    }
    @Test
    fun `canonical body is unchanged by sheet mutations and replacement of a name`() = withSqliteStore { store ->
        val app = DefaultWorkbookApplication(store)
        val inputs = app.createSheet(CreateSheetCommand("Inputs"))
        val row = inputs.tabularContent.rows.first()
        val column = inputs.tabularContent.columns.first()
        val definition = CustomFunction("f", emptyList(), "=@${inputs.id.value}!${column.value}[${row.value}]")
        val saved = app.setFunction(app.loadWorkbookBundle(), definition, null)
        val renamed = app.saveModelLifecycle(saved, saved.replaceSheet(inputs.rename("Renamed")))
        assertEquals(definition, renamed.functions.single())
        app.deleteSheet(inputs.id.value, renamed.documents.getValue(inputs.id).revision)
        app.createSheet(CreateSheetCommand("Inputs", expectedMembershipRevision = app.loadWorkbookBundle().manifest.revision))
        assertEquals(definition, store.loadWorkbookBundle().functions.single())
    }

    @Test
    fun `function writes reject missing names and stale snapshots without mutation`() {
        val app = DefaultWorkbookApplication(InMemoryWorkbookStore())
        val initial = app.loadWorkbookBundle()
        val definition = CustomFunction("Rate", emptyList(), "=1")
        val created = app.setFunction(initial, definition, null)

        val version = created.functionRevisions.getValue("Rate")
        assertEquals(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT,
            assertFailsWith<WorkbookApplicationException> { app.admitFunctionWrite(FunctionWriteRequest(definition, "Missing", version)) }.error)
        assertEquals(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT,
            assertFailsWith<WorkbookApplicationException> { app.admitFunctionDelete(FunctionDeleteRequest("Missing", version)) }.error)
        assertEquals(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT,
            assertFailsWith<WorkbookApplicationException> { app.admitFunctionDelete(FunctionDeleteRequest("Rate", version.copy(revision = version.revision + 1))) }.error)
        assertEquals(created, app.loadWorkbookBundle())
        assertTrue(app.deleteFunction(created, "rate").functions.isEmpty())
    }

}
