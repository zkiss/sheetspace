package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals

class ModelLifecycleSnapshotRoutesTest {

    @Test
    fun `lifecycle retains functions and rejects unrelated declaration changes over HTTP`() = withSqliteStore { store ->
        val definition = CustomFunction("example", emptyList(), "=@stable")
        val before = extractionWorkbook().copy(functions = listOf(definition))
        val after = extractedFrom(before)
        store.saveWorkbook(before)
        testApplication {
            application { module(DefaultWorkbookApplication(store)) }
            val forged = after.copy(functions = listOf(definition.copy(body = "=@forged")))
            val rejected = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, forged)) }
            assertEquals(HttpStatusCode.BadRequest, rejected.status)
            assertEquals(before, store.loadWorkbookBundle())
            val accepted = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, after)) }
            assertEquals(HttpStatusCode.OK, accepted.status)
            val functions = accepted.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook().functions
            assertEquals(definition, functions.single())
            assertEquals(functions, store.loadWorkbookBundle().functions)
        }
    }

    @Test
    fun `sheet set snapshots round trip explicit forward and inverse updates over HTTP`() {
        val database = tempSqlitePath()
        val before = extractionWorkbook()
        val after = extractedFrom(before)
        lateinit var redone: WorkbookState
        try {
            SqliteWorkbookStore(database).use { store ->
                store.saveWorkbook(before)
                testApplication {
                    application { module(DefaultWorkbookApplication(store)) }
                    val forward = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, after)) }
                    assertEquals(HttpStatusCode.OK, forward.status)
                    val saved = forward.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
                    assertEquals(semanticSnapshot(after), semanticSnapshot(saved))
                    assertEquals(4, saved.documents.getValue(SheetId(EXTRACTION_OTHER)).frame.zIndex)
                    assertEquals(saved, store.loadWorkbookBundle())
                    assertEquals(before.manifest.revision + 1, saved.manifest.revision)
                    assertEquals(1, saved.documents.getValue(SheetId(EXTRACTION_SOURCE)).revision)
                    assertEquals(1, saved.documents.getValue(SheetId(EXTRACTION_OTHER)).revision)
                    assertEquals(0, saved.documents.getValue(SheetId(EXTRACTION_TARGET)).revision)

                    val retry = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, after)) }
                    assertEquals(HttpStatusCode.Conflict, retry.status)
                    assertEquals(saved, store.loadWorkbookBundle())

                    val stale = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, before)) }
                    assertEquals(HttpStatusCode.Conflict, stale.status)
                    assertEquals(saved, store.loadWorkbookBundle())
                    val invalid = after.replaceSheet(after.documents.getValue(SheetId(EXTRACTION_TARGET)).rename("Source"))
                    val rejected = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(saved, invalid)) }
                    assertEquals(HttpStatusCode.BadRequest, rejected.status)
                    assertEquals(saved, store.loadWorkbookBundle())

                    val inverse = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(saved, before)) }
                    assertEquals(HttpStatusCode.OK, inverse.status)
                    val undone = inverse.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
                    assertEquals(semanticSnapshot(before), semanticSnapshot(undone))
                    assertEquals(3, undone.documents.getValue(SheetId(EXTRACTION_OTHER)).frame.zIndex)
                    assertEquals(saved.manifest.revision + 1, undone.manifest.revision)
                    assertEquals(undone, store.loadWorkbookBundle())

                    val redo = client.put("/api/workbook/model-lifecycle") {
                        jsonBody(lifecycleBody(undone, withUniformRevision(after, 99)))
                    }
                    assertEquals(HttpStatusCode.OK, redo.status)
                    redone = redo.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
                    assertEquals(semanticSnapshot(after), semanticSnapshot(redone))
                    assertEquals(0, redone.documents.getValue(SheetId(EXTRACTION_TARGET)).revision)
                    assertEquals(redone, store.loadWorkbookBundle())
                }
            }
            SqliteWorkbookStore(database).use { store -> assertEquals(redone, store.loadWorkbookBundle()) }
        } finally {
            deleteSqliteArtifacts(database)
        }
    }
}
