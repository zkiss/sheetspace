package com.sheetspace

import io.ktor.client.request.delete
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.http.HttpStatusCode
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals

class SheetLifecycleRoutesTest {
    @Test
    fun `sheet creation endpoint persists sheet for later workbook loads`() =
        testWorkbookApplication { workbookApplication ->
            val response = client.post("/api/sheets") {
                jsonBody("""{"name":" Inputs ","position":{"x":24.0,"y":48.0}}""")
            }

            assertEquals(HttpStatusCode.Created, response.status)
            val created = response.decodeBody<SheetCreationResponse>().createdDocument()
            UUID.fromString(created.id)
            val workbook = client.loadWorkbook()
            assertEquals(listOf(created.toTestSheet()), workbook.sheets)
            assertEquals("Inputs", created.name)
            assertEquals(WorkspacePosition(24.0, 48.0), created.frame.position)
        }

    @Test
    fun `sheet creation endpoint rejects client supplied ids`() =
        testWorkbookApplication {
            val response = client.post("/api/sheets") {
                jsonBody("""{"id":"client-sheet","name":"Inputs"}""")
            }

            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertEquals(ErrorResponse(error = "invalid-request"), response.decodeBody<ErrorResponse>())
            assertEquals(TestWorkbook(), client.loadWorkbook())
        }

    @Test
    fun `sheet deletion endpoint persists removal for later workbook loads`() =
        testWorkbookApplication { workbookApplication ->
            val sheetId = client.createSheet().id

            val response = client.delete("/api/sheets/$sheetId") {
                revisionHeader(workbookApplication, sheetId)
            }

            assertEquals(HttpStatusCode.NoContent, response.status)
            assertEquals(TestWorkbook(), client.loadWorkbook())
        }

    @Test
    fun `sheet deletion endpoint reports missing sheet ids`() =
        testWorkbookApplication {
            val response = client.delete("/api/sheets/${UUID.randomUUID()}")

            assertEquals(HttpStatusCode.NotFound, response.status)
            assertEquals(ErrorResponse(error = "sheet-not-found"), response.decodeBody<ErrorResponse>())
        }

    @Test
    fun `stale sheet deletion returns conflict without removing newer sheet state`() =
        testWorkbookApplication { workbookApplication ->
            val sheetId = client.createSheet().id
            val initialRevision = client.loadWorkbook().sheets.single().revision
            val firstUpdate = client.patchSingleCell(workbookApplication, sheetId, "A1", "newer value")
            assertEquals(HttpStatusCode.OK, firstUpdate.status)
            val afterNewerWrite = workbookApplication.loadWorkbookBundle()

            val staleDelete = client.delete("/api/sheets/$sheetId") {
                header("If-Match", initialRevision.toString())
            }

            assertEquals(HttpStatusCode.Conflict, staleDelete.status)
            assertEquals(ErrorResponse("sheet-revision-conflict", sheetId, initialRevision, initialRevision + 1), staleDelete.decodeBody<ErrorResponse>())
            assertEquals(afterNewerWrite, workbookApplication.loadWorkbookBundle())
        }

    @Test
    fun `position-only and frame-size-only patches persist without changing omitted fields`() =
        testWorkbookApplication { workbookApplication ->
            val original = client.createSheet().toTestSheet()
            val moved = original.copy(revision = original.revision + 1, position = WorkspacePosition(-10.0, 32.5))
            val resized = moved.copy(revision = moved.revision + 1, frameSize = SheetFrameSize(360.0, 240.0))
            val patches = listOf(
                Triple("position only", """{"position":{"x":-10.0,"y":32.5}}""", moved),
                Triple("frame size only", """{"frameSize":{"width":360.0,"height":240.0}}""", resized),
            )

            for ((label, payload, expected) in patches) {
                val response = client.patch("/api/sheets/${original.id}") {
                    revisionHeader(workbookApplication, original.id)
                    jsonBody(payload)
                }
                assertEquals(HttpStatusCode.OK, response.status, label)
                assertEquals(listOf(expected), client.loadWorkbook().sheets, label)
            }
        }
}
