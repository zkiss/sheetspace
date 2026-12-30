package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class LifecycleReplacementFunctionTest {
    @Test
    fun `replacement adds and restores one authoritative function atomically`() = withSqliteStore { store ->
        val existing = CustomFunction("MY_RATE", emptyList(), "=1")
        store.seedWorkbook(extractionWorkbook().copy(functions = listOf(existing)))
        val before = store.loadWorkbookBundle()
        val demo = replacement(before).copy(functions = before.functions + budgetStatus)
        val workbookApplication = DefaultWorkbookApplication(store)
        testApplication {
            application { module(workbookApplication) }
            val payload = lifecycleBody(before, demo)
            val response = client.put("/api/workbook/model-lifecycle") { jsonBody(payload) }
            assertEquals(HttpStatusCode.OK, response.status)
            val saved = store.loadWorkbookBundle()
            assertEquals(demo.manifest.sheetIds, saved.manifest.sheetIds)
            assertEquals(listOf(budgetStatus.name, existing.name), saved.functions.map { it.name })
            val registered = saved.functions.first()
            assertEquals(budgetStatus, registered)
            assertEquals(before.functionRevisions.getValue(existing.name), saved.functionRevisions.getValue(existing.name))
            assertEquals(saved, store.loadWorkbookBundle())
            val retry = client.put("/api/workbook/model-lifecycle") { jsonBody(payload) }
            assertEquals(HttpStatusCode.Conflict, retry.status)
            assertEquals(saved, store.loadWorkbookBundle())
            val restored = workbookApplication.saveModelLifecycle(saved, before)
            assertEquals(before.manifest.sheetIds, restored.manifest.sheetIds)
            assertEquals(before.functions, restored.functions)
            val redone = workbookApplication.saveModelLifecycle(restored, saved)
            assertEquals(saved.manifest.sheetIds, redone.manifest.sheetIds)
            assertEquals(registered, redone.functions.first { it.name == registered.name })
            assertEquals(0L, redone.functionRevisions.getValue(registered.name).revision)
            assertNotEquals(saved.functionRevisions.getValue(registered.name).id, redone.functionRevisions.getValue(registered.name).id)
        }
    }

    @Test
    fun `failed replacement rolls back sheets and functions together`() = withSqliteStore { store ->
        val existing = CustomFunction("MY_RATE", emptyList(), "=1")
        store.seedWorkbook(extractionWorkbook().copy(functions = listOf(existing)))
        val before = store.loadWorkbookBundle()
        val demo = replacement(before).copy(functions = before.functions + budgetStatus)
        admissionSql(store, """CREATE TRIGGER reject_demo_sheet BEFORE INSERT ON sheet_documents
            WHEN EXISTS (SELECT 1 FROM workbook_functions WHERE name = 'BUDGET_STATUS')
            BEGIN SELECT RAISE(ABORT, 'injected failure after function insert'); END""")

        val failure = assertFailsWith<Exception> { DefaultWorkbookApplication(store).saveModelLifecycle(before, demo) }
        assertTrue(generateSequence(failure as Throwable?) { it.cause }.any { it.message?.contains("injected failure") == true })
        assertEquals(before, store.loadWorkbookBundle())
    }

    @Test
    fun `rejects duplicate function names in lifecycle requests`() {
        val existing = CustomFunction("MY_RATE", emptyList(), "=1")
        val before = extractionWorkbook().copy(functions = listOf(existing))
        val target = replacement(before)
        val malformed = listOf(
            target.copy(functions = before.functions + budgetStatus.copy(name = "my_rate")),
        )
        for (after in malformed) {
            val error = assertFailsWith<WorkbookApplicationException> {
                reconcileModelLifecycle(before, before, after)
            }
            assertEquals(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE, error.error)
        }
    }

    private fun replacement(before: WorkbookState): WorkbookState {
        val sheet = (createSheetDocument("Demo") as SheetNameResult.Valid).value
        return emptyWorkbookState().addSheet(sheet).copy(functions = before.functions)
    }

    private val budgetStatus = CustomFunction(
        "BUDGET_STATUS",
        listOf("cost", "budget", "warnAt").map { CustomFunctionParameter(it, "float") },
        """=IF(@cost > @budget, "Over budget", IF(@cost >= @budget * @warnAt, "Near budget", "On track"))""",
    )
}
