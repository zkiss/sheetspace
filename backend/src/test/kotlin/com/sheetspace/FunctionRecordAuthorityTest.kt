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
    fun `function lifecycle preserves stable identity and does not rewrite unrelated rows`() = withSqliteStore { store ->
        val app = DefaultWorkbookApplication(store)
        val first = CustomFunction("Rate", emptyList(), "=1")
        val second = CustomFunction("Other", emptyList(), "=2")
        val one = app.setFunction(app.loadWorkbookBundle(), first, null)
        val both = app.setFunction(one, second, null)
        val rate = both.functionRevisions.getValue(first.name)
        val other = both.functionRevisions.getValue(second.name)
        admissionSql(store, """CREATE TRIGGER forbid_other_update BEFORE UPDATE ON workbook_functions
            WHEN OLD.id = '${other.id}' BEGIN SELECT RAISE(ABORT, 'unrelated function rewritten'); END""")

        val edited = app.setFunction(both, first.copy(body = "=3"), first.name)
        assertEquals(rate.id, edited.functionRevisions.getValue(first.name).id)
        assertEquals(rate.revision + 1, edited.functionRevisions.getValue(first.name).revision)
        assertEquals(other, edited.functionRevisions.getValue(second.name))
        assertEquals(WorkbookApplicationError.MODEL_LIFECYCLE_CONFLICT,
            assertFailsWith<WorkbookApplicationException> {
                app.admitFunctionWrite(FunctionWriteRequest(first.copy(body = "=4"), first.name, rate))
            }.error)
        assertEquals(edited, app.loadWorkbookBundle())
        val renamed = app.setFunction(edited, first.copy(name = "Renamed", body = "=3"), first.name)
        assertEquals(rate.id, renamed.functionRevisions.getValue("Renamed").id)
        assertEquals(rate.revision + 2, renamed.functionRevisions.getValue("Renamed").revision)
        assertEquals(other, renamed.functionRevisions.getValue(second.name))
        val deleted = app.deleteFunction(renamed, "Renamed")
        assertEquals(listOf(second), deleted.functions)
        assertEquals(other, deleted.functionRevisions.getValue(second.name))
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

    @Test
    fun `receipts match persisted records across no-op case rename and recreation`() = withSqliteStore { store ->
        val app = DefaultWorkbookApplication(store)
        val original = CustomFunction("Rate", emptyList(), "=1")
        val created = app.admitFunctionWrite(FunctionWriteRequest(original, null, null))
        assertEquals(created.version, store.loadWorkbookBundle().functionRevisions.getValue("Rate"))
        admissionSql(store, """CREATE TRIGGER forbid_function_update BEFORE UPDATE ON workbook_functions
            BEGIN SELECT RAISE(ABORT, 'unexpected update'); END""")
        val unchanged = app.admitFunctionWrite(FunctionWriteRequest(original, "rate", created.version))
        assertEquals(created, unchanged)
        admissionSql(store, "DROP TRIGGER forbid_function_update")
        val renamed = app.admitFunctionWrite(FunctionWriteRequest(original.copy(name = "RATE"), "Rate", created.version))
        assertEquals(created.version.id, renamed.version.id)
        assertEquals(created.version.revision + 1, renamed.version.revision)
        assertEquals(renamed.version, store.loadWorkbookBundle().functionRevisions.getValue("RATE"))
        app.admitFunctionDelete(FunctionDeleteRequest("rate", renamed.version))
        val recreated = app.admitFunctionWrite(FunctionWriteRequest(original, null, null))
        assertTrue(recreated.version.id != created.version.id)
        assertEquals(recreated.version, store.loadWorkbookBundle().functionRevisions.getValue("Rate"))
    }

    @Test
    fun `bulk replacement resolves changed revisions and leaves unchanged rows alone`() = withSqliteStore { store ->
        val app = DefaultWorkbookApplication(store)
        val initial = app.setFunction(app.loadWorkbookBundle(), CustomFunction("Rate", emptyList(), "=1"), null)
        val before = app.setFunction(initial, CustomFunction("Other", emptyList(), "=2"), null)
        val other = before.functionRevisions.getValue("Other")
        admissionSql(store, """CREATE TRIGGER forbid_other_update BEFORE UPDATE ON workbook_functions
            WHEN OLD.id = '${other.id}' BEGIN SELECT RAISE(ABORT, 'unrelated function rewritten'); END""")
        val target = before.copy(functions = before.functions.map { if (it.name == "Rate") it.copy(body = "=3") else it })
        val response = app.saveScopedLifecycle(scopedLifecycleForTest(before, target))
        val saved = store.loadWorkbookBundle()
        assertEquals(saved.functionRevisions, response.functionRevisions)
        assertEquals(before.functionRevisions.getValue("Rate").id, saved.functionRevisions.getValue("Rate").id)
        assertEquals(before.functionRevisions.getValue("Rate").revision + 1, saved.functionRevisions.getValue("Rate").revision)
        assertEquals(other, saved.functionRevisions.getValue("Other"))
    }

}
