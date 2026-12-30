package com.sheetspace

import io.ktor.client.HttpClient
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
                    val declaration = CustomFunction("f", emptyList(), "=@A[1]")
                    val create = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration))) }
                    assertEquals(HttpStatusCode.OK, create.status)
                    val created = create.decodeBody<FunctionMutationResponse>()
                    assertEquals(declaration, created.declaration)
                    assertInvalidAndUnchangedWrites(client, declaration, created.version)
                    val otherDeclaration = CustomFunction("other", emptyList(), "=1")
                    val other = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(otherDeclaration))) }
                    val otherVersion = other.decodeBody<FunctionMutationResponse>().version
                    admissionSql(store, """CREATE TRIGGER reject_unrelated_function_update BEFORE UPDATE ON workbook_functions
                        WHEN OLD.name = 'other' BEGIN SELECT RAISE(ABORT, 'unrelated function updated'); END""")
                    admissionSql(store, """CREATE TRIGGER reject_noop_function_update BEFORE UPDATE ON workbook_functions
                        WHEN OLD.name = NEW.name AND OLD.body = NEW.body AND OLD.parameters = NEW.parameters AND OLD.revision = NEW.revision
                        BEGIN SELECT RAISE(ABORT, 'noop function updated'); END""")
                    val unchangedFirst = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration, "f", created.version))) }
                    assertEquals(HttpStatusCode.OK, unchangedFirst.status)
                    assertEquals(created.version, unchangedFirst.decodeBody<FunctionMutationResponse>().version)
                    assertEquals(listOf("f", "other"), app.loadWorkbookBundle().functions.map { it.name })
                    assertInvalidWritesPreserveRevisions(client, app, declaration, created.version, otherVersion)
                    val edit = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration.copy(name = "z"), "f", created.version))) }
                    assertEquals(HttpStatusCode.OK, edit.status)
                    val renamed = edit.decodeBody<FunctionMutationResponse>()
                    assertEquals(created.version.id, renamed.version.id)
                    assertEquals(created.version.revision + 1, renamed.version.revision)
                    assertEquals(declaration.body, renamed.declaration?.body)
                    assertEquals(otherVersion, app.loadWorkbookBundle().functionRevisions["other"])
                    assertEquals(listOf("other", "z"), app.loadWorkbookBundle().functions.map { it.name })
                    SqliteWorkbookStore(path).use { reopened ->
                        assertEquals(listOf("other", "z"), reopened.loadWorkbookBundle().functions.map { it.name })
                        assertEquals(otherVersion, reopened.loadWorkbookBundle().functionRevisions["other"])
                    }
                    val stale = client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest("z", created.version))) }
                    assertEquals(HttpStatusCode.Conflict, stale.status)
                    val deleted = client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest("z", renamed.version))) }
                    assertEquals(HttpStatusCode.OK, deleted.status)
                    assertEquals(null, deleted.decodeBody<FunctionMutationResponse>().declaration)
                    val alreadyDeleted = client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest("z", renamed.version))) }
                    assertEquals(HttpStatusCode.Conflict, alreadyDeleted.status)
                    assertRecreationRejectsOldIdentity(client, declaration, renamed.version, otherVersion)
                    val sheet = client.post("/api/sheets") { jsonBody("""{"expectedMembershipRevision":1,"name":"Second"}""") }
                    val creation = Json.parseToJsonElement(sheet.bodyAsText()).jsonObject
                    assertEquals(setOf("sheet", "membershipRevision"), creation.keys)
                }
            }
            SqliteWorkbookStore(path).use { assertTrue(it.loadWorkbookBundle().functions.isEmpty()) }
        } finally {
            deleteSqliteArtifacts(path)
        }
    }
    private suspend fun assertInvalidAndUnchangedWrites(client: HttpClient, declaration: CustomFunction, version: FunctionRevision) {
        val invalid = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration))) }
        assertEquals(HttpStatusCode.BadRequest, invalid.status)
        val unchanged = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration, "f", version))) }
        assertEquals(HttpStatusCode.OK, unchanged.status)
        assertEquals(version, unchanged.decodeBody<FunctionMutationResponse>().version)
        val missingPrevious = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration, "missing", version))) }
        assertEquals(HttpStatusCode.Conflict, missingPrevious.status)
        val staleEdit = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration, "f", version.copy(revision = 1)))) }
        assertEquals(HttpStatusCode.Conflict, staleEdit.status)
    }

    private suspend fun assertInvalidWritesPreserveRevisions(
        client: HttpClient, app: DefaultWorkbookApplication, declaration: CustomFunction, version: FunctionRevision, otherVersion: FunctionRevision,
    ) {
        val versionOnCreate = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(CustomFunction("new", emptyList(), "=1"), expected = version))) }
        assertEquals(HttpStatusCode.Conflict, versionOnCreate.status)
        val missingNameWithoutVersion = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration, "missing"))) }
        assertEquals(HttpStatusCode.Conflict, missingNameWithoutVersion.status)
        val collision = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration.copy(name = "OTHER"), "f", version))) }
        assertEquals(HttpStatusCode.BadRequest, collision.status)
        assertEquals(version, app.loadWorkbookBundle().functionRevisions["f"])
        assertEquals(otherVersion, app.loadWorkbookBundle().functionRevisions["other"])
    }

    private suspend fun assertRecreationRejectsOldIdentity(
        client: HttpClient, declaration: CustomFunction, renamedVersion: FunctionRevision, otherVersion: FunctionRevision,
    ) {
        val recreate = client.put("/api/workbook/functions") { jsonBody(testJson.encodeToString(FunctionWriteRequest(declaration.copy(name = "z")))) }
        val recreated = recreate.decodeBody<FunctionMutationResponse>()
        assertTrue(recreated.version.id != renamedVersion.id)
        val oldDelete = client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest("z", renamedVersion))) }
        assertEquals(HttpStatusCode.Conflict, oldDelete.status)
        client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest("z", recreated.version))) }
        client.post("/api/workbook/functions/delete") { jsonBody(testJson.encodeToString(FunctionDeleteRequest("other", otherVersion))) }
    }

}
