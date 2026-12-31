package com.sheetspace

import java.nio.file.Path
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse

class CustomFunctionRoundtripTest {
    private val definitions = listOf(
        CustomFunction("zero", emptyList(), "not a formula"),
        CustomFunction("many", listOf(CustomFunctionParameter("a", "int"), CustomFunctionParameter("b", "float"), CustomFunctionParameter("c", "string"), CustomFunctionParameter("d", "boolean")), "=UNKNOWN(a,"),
        CustomFunction("valid", emptyList(), "=SUM(1, 2)"),
    )

    @Test
    fun `replacement and incremental updates survive reopening and unrelated writes`() {
        val path = tempSqlitePath()
        try {
            val sheet = testDocument(TEST_SHEET_1, "Inputs", tabular = TabularContent(cells = mapOf("A1" to "=zero()")))
            SqliteWorkbookStore(path).use { store ->
                store.seedWorkbook(testWorkbookOf(sheet).copy(functions = definitions))
            }
            SqliteWorkbookStore(path).use { store ->
                assertStoredFunctions(definitions, store)
                val beforeReorder = store.loadWorkbookBundle()
                store.updateWorkbook { it.copy(functions = definitions.reversed()) }
                assertEquals(beforeReorder, store.loadWorkbookBundle())
                store.writeCells(listOf(ExpectedSheetRevision(TEST_SHEET_1, 0)), listOf(sheet.cellWrite("A1", "=many(1,2,3,4)")))
                store.updateWorkbook { it.replaceSheet(it.findSheet(sheet.id)!!.updateFrame { frame -> frame.update(position = WorkspacePosition(7.0, 8.0)) }) }
                assertStoredFunctions(definitions, store)
                val edited = store.updateWorkbook { it.copy(functions = definitions.drop(1) + definitions.first().copy(body = "=changed")) }
                assertStoredFunctions(definitions.drop(1) + definitions.first().copy(body = "=changed"), store)
                assertEquals(
                    beforeReorder.functionRevisions.getValue("zero").let { it.copy(revision = it.revision + 1) },
                    edited.functionRevisions.getValue("zero"),
                )
                assertEquals(beforeReorder.functionRevisions.getValue("many"), edited.functionRevisions.getValue("many"))
                val cleared = store.updateWorkbook { it.copy(functions = emptyList()) }
                assertEquals(emptyList(), cleared.functions)
                assertEquals(emptyMap(), cleared.functionRevisions)
                store.seedWorkbook(store.loadWorkbookBundle().copy(functions = definitions))
            }
            SqliteWorkbookStore(path).use { store -> assertStoredFunctions(definitions, store) }
        } finally {
            deleteSqliteArtifacts(path)
        }
    }

    @Test
    fun `both store paths independently add update and remove functions`() {
        val path = tempSqlitePath()
        try {
            SqliteWorkbookStore(path).use { it.seedWorkbook(testWorkbookOf(testDocument(TEST_SHEET_1, "Inputs"))) }
            val updated = definitions.map { it.copy(body = it.body + " edited") }
            for (replacement in listOf(true, false)) {
                for (expected in listOf(definitions, updated, emptyList())) {
                    writeAndVerifyFunctions(path, expected, replacement)
                }
            }
        } finally {
            deleteSqliteArtifacts(path)
        }
    }

    private fun writeAndVerifyFunctions(path: Path, expected: List<CustomFunction>, replacement: Boolean) {
        SqliteWorkbookStore(path).use { store ->
            if (replacement) store.seedWorkbook(store.loadWorkbookBundle().copy(functions = expected))
            else store.updateWorkbook { it.copy(functions = expected) }
        }
        SqliteWorkbookStore(path).use { assertStoredFunctions(expected, it) }
    }

    private fun assertStoredFunctions(expected: List<CustomFunction>, store: SqliteWorkbookStore) {
        assertEquals(expected.sortedBy { it.name }, store.loadWorkbookBundle().functions)
    }

    @Test
    fun `bundle snapshot preserves functions and lifecycle allows guarded declaration changes`() {
        val initial = testWorkbookOf(testDocument(TEST_SHEET_1, "Inputs")).copy(functions = definitions)
        val encoded = Json.encodeToString(WorkbookReadTransportAdapter.bundle(initial))
        val decoded = Json.decodeFromString<WorkbookBundleResponse>(encoded).toLifecycleWorkbook()
        assertEquals(initial, decoded)
        assertFalse(sameWorkbookContent(initial, initial.copy(functions = emptyList())))
        val changed = initial.replaceSheet(initial.sheetsInOrder.first().rename("Changed"))
        assertEquals(changed.functions, reconcileModelLifecycle(initial, initial, changed).functions)
        assertEquals(emptyList(), reconcileModelLifecycle(initial, initial, changed.copy(functions = emptyList())).functions)
        assertFailsWith<WorkbookApplicationException> { reconcileModelLifecycle(initial, initial.copy(functions = emptyList()), initial) }
    }
}
