package com.sheetspace

import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonArray
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FunctionRoutesTest {

    @Test
    fun `function request lifecycle commits atomically and survives reopen`() {
        val path = tempSqlitePath()
        try {
            SqliteWorkbookStore(path).use { store ->
                val app = DefaultWorkbookApplication(store)
                app.createSheet(CreateSheetCommand("Inputs"))
                testApplication {
                    application { module(app) }
                    val startup = Json.parseToJsonElement(client.get("/api/workbook/bundle").bodyAsText()).jsonObject
                    assertEquals(JsonArray(emptyList()), startup["functions"])
                    val before = WorkbookReadTransportAdapter.bundle(app.loadWorkbookBundle())
                    val declaration = CustomFunction("f", emptyList(), "=@A[1]")
                    val create = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(before, declaration))) }
                    assertEquals(HttpStatusCode.OK, create.status)
                    val created = create.decodeBody<FunctionMutationResponse>().workbook
                    val invalid = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(created, declaration))) }
                    assertEquals(HttpStatusCode.BadRequest, invalid.status)
                    val stale = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(before, declaration))) }
                    assertEquals(HttpStatusCode.Conflict, stale.status)
                    val edit = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(created, declaration.copy(name = "g"), "f"))) }
                    assertEquals(HttpStatusCode.OK, edit.status)
                    val renamed = edit.decodeBody<FunctionMutationResponse>().workbook
                    assertEquals(created.functions.single().body, renamed.functions.single().body)
                    val deleted = client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest(renamed, "g"))) }
                    assertEquals(HttpStatusCode.OK, deleted.status)
                    assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(deleted.bodyAsText()).jsonObject.getValue("workbook").jsonObject["functions"])
                    assertTrue(deleted.decodeBody<FunctionMutationResponse>().workbook.functions.isEmpty())
                    val sheet = client.post("/api/sheets") { jsonBody("""{"name":"Second"}""") }
                    val creation = Json.parseToJsonElement(sheet.bodyAsText()).jsonObject
                    assertEquals(JsonArray(emptyList()), creation.getValue("workbook").jsonObject["functions"])
                }
            }
            SqliteWorkbookStore(path).use { assertTrue(it.loadWorkbookBundle().functions.isEmpty()) }
        } finally {
            deleteSqliteArtifacts(path)
        }
    }
}
