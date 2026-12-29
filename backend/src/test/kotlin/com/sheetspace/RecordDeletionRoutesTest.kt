package com.sheetspace

import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class RecordDeletionRoutesTest {
    @Test
    fun `HTTP deletion and explicit inverse restore stable record identities and ordering`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        scenario.admit()
        val before = store.loadWorkbookBundle()
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before))
        testApplication {
            application { module(scenario.app) }
            val path = "/api/sheets/${scenario.target.id.value}/records/${scenario.row.value}/deletions"
            val response = client.post(path) { jsonBody(Json.encodeToString(request)) }
            assertEquals(HttpStatusCode.OK, response.status)
            val deleted = response.decodeBody<RecordDeletionResult>()
            assertEquals(scenario.row.value, deleted.rowId)
            val current = deleted.workbook.toLifecycleWorkbook()
            assertEquals(store.loadWorkbookBundle(), current)
            val stale = client.post(path) { jsonBody(Json.encodeToString(request)) }
            assertEquals(HttpStatusCode.Conflict, stale.status)
            val inverse = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(current, before)) }
            assertEquals(HttpStatusCode.OK, inverse.status)
            val restored = inverse.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
            assertTrue(sameWorkbookContent(before, restored))
            assertEquals(restored, store.loadWorkbookBundle())
            val redo = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(restored, current)) }
            assertEquals(HttpStatusCode.OK, redo.status)
            assertTrue(sameWorkbookContent(current, store.loadWorkbookBundle()))
        }
    }

    @Test
    fun `HTTP maps malformed identities and stale guards to errors`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        scenario.admit()
        val before = store.loadWorkbookBundle()
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before))
        testApplication {
            application { module(scenario.app) }
            val path = "/api/sheets/${scenario.target.id.value}/records/${scenario.row.value}/deletions"
            suspend fun submit(url: String, body: String) = client.post(url) { jsonBody(body) }
            assertEquals(ErrorResponse("invalid-request"), submit(path, "{").decodeBody())
            assertEquals(HttpStatusCode.BadRequest, submit("/api/sheets/bad/records/${scenario.row.value}/deletions", Json.encodeToString(request)).status)
            val dependency = store.loadSheet(scenario.untouched.id)!!
            scenario.app.writeOneCell(dependency.id.value, "A1", "3", dependency.revision)
            val current = store.loadWorkbookBundle()
            val stale = submit(path, Json.encodeToString(request))
            assertEquals(HttpStatusCode.Conflict, stale.status)
            assertEquals(ErrorResponse("sheet-revision-conflict", dependency.id.value, dependency.revision, dependency.revision + 1), stale.decodeBody())
            assertEquals(current, store.loadWorkbookBundle())
        }
    }
}
