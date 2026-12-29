package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class LifecycleReplacementFunctionTest {
    @Test
    fun `replacement adds one authoritative function atomically and retains the function on sheet undo`() = withSqliteStore { store ->
        val existing = CustomFunction("MY_RATE", emptyList(), "=1")
        val before = extractionWorkbook().copy(functions = listOf(existing))
        val demo = replacement(before).copy(functions = before.functions + budgetStatus)
        store.saveWorkbook(before)
        val workbookApplication = DefaultWorkbookApplication(store)
        testApplication {
            application { module(workbookApplication) }
            val payload = lifecycleBody(before, demo)
            val response = client.put("/api/workbook/model-lifecycle") { jsonBody(payload) }
            assertEquals(HttpStatusCode.OK, response.status)
            val receipt = response.decodeBody<ModelLifecycleResponse>()
            val saved = receipt.workbook.toLifecycleWorkbook()
            assertEquals(demo.manifest.sheetIds, saved.manifest.sheetIds)
            assertEquals(listOf(existing.name, budgetStatus.name), saved.functions.map { it.name })
            val registered = saved.functions.last()
            assertEquals(budgetStatus, registered)
            assertEquals(saved, store.loadWorkbookBundle())
            val retry = client.put("/api/workbook/model-lifecycle") { jsonBody(payload) }
            assertEquals(HttpStatusCode.Conflict, retry.status)
            assertEquals(saved, store.loadWorkbookBundle())
            val restored = workbookApplication.saveModelLifecycle(saved, before.copy(functions = saved.functions))
            assertEquals(before.manifest.sheetIds, restored.manifest.sheetIds)
            assertEquals(registered, restored.functions.last())
            val redone = workbookApplication.saveModelLifecycle(restored, saved)
            assertEquals(saved.manifest.sheetIds, redone.manifest.sheetIds)
            assertEquals(registered, redone.functions.last())
        }
    }

    @Test
    fun `rejects other function changes in lifecycle requests`() {
        val existing = CustomFunction("MY_RATE", emptyList(), "=1")
        val before = extractionWorkbook().copy(functions = listOf(existing))
        val target = replacement(before)
        val malformed = listOf(
            emptyWorkbookState().copy(functions = before.functions + budgetStatus),
            before.copy(functions = before.functions + budgetStatus),
            target.copy(functions = emptyList()),
            target.copy(functions = listOf(existing.copy(body = "=2"), budgetStatus)),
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
