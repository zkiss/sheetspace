package com.sheetspace

import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals

class AtomicAdmissionRoutesTest {
    @Test
    fun `HTTP serializes full atomic result and rejects stale admission`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        testApplication {
            application { module(scenario.app) }
            val payload = Json.encodeToString(ScopedRecordAdmissionRequest(scenario.row.value, scenario.request.values, allResourceGuardsForTest(scenario.before), scenario.request.rowOrders))
            suspend fun submit() = client.post("/api/sheets/${scenario.target.id.value}/records") {
                header("If-Match", scenario.target.revision)
                jsonBody(payload)
            }
            val response = submit()
            assertEquals(HttpStatusCode.OK, response.status)
            val result = response.decodeBody<ScopedRecordResponse>()
            assertEquals(scenario.row.value, result.rowId)
            assertEquals(2, result.sheets.size)
            assertEquals(3, store.loadWorkbookBundle().documents.size)
            assertEquals(HttpStatusCode.Conflict, submit().status)
            scenario.app.deleteSheet(scenario.target.id.value, store.loadSheet(scenario.target.id)!!.revision)
            assertEquals(HttpStatusCode.NotFound, submit().status)
        }
    }

    @Test
    fun `HTTP distinguishes cross-sheet revision workbook metadata and missing dependency conflicts`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        testApplication {
            application { module(scenario.app) }
            suspend fun submit(request: ScopedRecordAdmissionRequest = ScopedRecordAdmissionRequest(scenario.row.value, scenario.request.values, allResourceGuardsForTest(scenario.before), scenario.request.rowOrders)) = client.post("/api/sheets/${scenario.target.id.value}/records") {
                header("If-Match", scenario.target.revision)
                jsonBody(Json.encodeToString(request))
            }
            val other = scenario.other
            scenario.app.writeOneCell(other.id.value, "A1", "9", other.revision)
            val stale = submit()
            assertEquals(HttpStatusCode.Conflict, stale.status)
            assertEquals(ErrorResponse("sheet-revision-conflict", other.id.value, other.revision, other.revision + 1), stale.decodeBody())
            val guard = allResourceGuardsForTest(store.loadWorkbookBundle())
            val model = scenario.app.loadWorkbookBundle().dataModels.getValue(LIFECYCLE_MODEL)
            scenario.app.changeModelDeclaration(model.copy(name = "Changed"))
            val conflict = submit(ScopedRecordAdmissionRequest(scenario.row.value, scenario.request.values, guard, scenario.request.rowOrders))
            assertEquals(HttpStatusCode.Conflict, conflict.status)
            assertEquals(ErrorResponse("model-lifecycle-conflict", scope = "workbook"), conflict.decodeBody())
            val currentGuard = allResourceGuardsForTest(store.loadWorkbookBundle())
            scenario.app.deleteSheet(scenario.untouched.id.value, scenario.untouched.revision)
            val missing = submit(ScopedRecordAdmissionRequest(scenario.row.value, scenario.request.values, currentGuard, scenario.request.rowOrders))
            assertEquals(HttpStatusCode.Conflict, missing.status)
            assertEquals(ErrorResponse("model-lifecycle-conflict", sheetId = scenario.untouched.id.value, scope = "workbook"), missing.decodeBody())
        }
    }

    @Test
    fun `HTTP rejects missing guards malformed orders and manual overrides without writes`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        testApplication {
            application { module(scenario.app) }
            val malformed = listOf(
                """{"rowId":"${scenario.row.value}","values":{}}""",
                Json.encodeToString(ScopedRecordAdmissionRequest(scenario.row.value, scenario.request.values, allResourceGuardsForTest(scenario.before), listOf(RecordRowOrder("bad", emptyList())))),
                Json.encodeToString(ScopedRecordAdmissionRequest(scenario.row.value, mapOf(LIFECYCLE_OUTPUT to "3"), allResourceGuardsForTest(scenario.before), scenario.request.rowOrders)),
            )
            malformed.forEach { body ->
                val response = client.post("/api/sheets/${scenario.target.id.value}/records") {
                    header("If-Match", scenario.target.revision)
                    jsonBody(body)
                }
                assertEquals(HttpStatusCode.BadRequest, response.status)
                assertEquals(scenario.before, store.loadWorkbookBundle())
            }
        }
    }
}
