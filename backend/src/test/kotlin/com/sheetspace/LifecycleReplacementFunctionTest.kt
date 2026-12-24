package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import java.util.UUID
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class LifecycleReplacementFunctionTest {
    @Test
    fun `replacement adds one authoritative function atomically and retains the function on sheet undo`() = withSqliteStore { store ->
        val existing = CustomFunction("MY_RATE", emptyList(), "=1", identity = UUID.randomUUID().toString())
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
            assertNotNull(registered.identity.toUuidBytesOrNull())
            assertEquals(saved.manifest.sheetIds.map { it.value }.toSet(), registered.bodyBindings.keys)
            assertEquals(saved, store.loadWorkbookBundle())
            val retry = client.put("/api/workbook/model-lifecycle") { jsonBody(payload) }
            assertEquals(receipt.transitionId, retry.decodeBody<ModelLifecycleResponse>().transitionId)
            assertEquals(saved, store.loadWorkbookBundle())
            val restored = workbookApplication.replayLifecycle(receipt.transitionId, LifecycleReplayRequest(UUID.randomUUID().toString(), "undo"))
                .workbook.toLifecycleWorkbook()
            assertEquals(before.manifest.sheetIds, restored.manifest.sheetIds)
            assertEquals(registered.identity, restored.functions.last().identity)
            assertTrue(demo.manifest.sheetIds.none { it.value in restored.functions.last().bodyBindings })
            val redone = workbookApplication.replayLifecycle(receipt.transitionId, LifecycleReplayRequest(UUID.randomUUID().toString(), "redo"))
                .workbook.toLifecycleWorkbook()
            assertEquals(saved.manifest.sheetIds, redone.manifest.sheetIds)
            assertEquals(registered, redone.functions.last())
        }
    }

    @Test
    fun `rejects other function changes and forged bindings in lifecycle requests`() {
        val existing = CustomFunction("MY_RATE", emptyList(), "=1")
        val before = extractionWorkbook().copy(functions = listOf(existing))
        val target = replacement(before)
        val suppliedIdentity = budgetStatus.copy(identity = UUID.randomUUID().toString())
        val suppliedBindings = budgetStatus.copy(bodyBindings = mapOf(target.manifest.sheetIds.single().value to "=1"))
        val malformed = listOf(
            emptyWorkbookState().copy(functions = before.functions + budgetStatus),
            before.copy(functions = before.functions + budgetStatus),
            target.copy(functions = emptyList()),
            target.copy(functions = listOf(existing.copy(body = "=2"), budgetStatus)),
            target.copy(functions = before.functions + suppliedIdentity),
            target.copy(functions = before.functions + suppliedBindings),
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
