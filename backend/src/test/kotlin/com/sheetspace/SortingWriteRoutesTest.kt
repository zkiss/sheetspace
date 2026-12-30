package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import kotlinx.serialization.encodeToString
import kotlin.test.Test
import kotlin.test.assertEquals

class SortingWriteRoutesTest {
    @Test
    fun `sorting route saves atomic state and rejects invalid and stale requests`() = testWorkbookApplication { app ->
        val sheet = client.createSheet()
        val rows = sheet.content.rows.reversed()
        val column = sheet.content.columns.first()
        val guards = allResourceGuardsForTest(app.loadWorkbookBundle())
        val request = ScopedLifecycleRequest(guards = guards, sheetDeltas = listOf(
            ScopedSheetDelta(sheet.id, rows = rows, sorting = listOf(SortCriterion(column, "ascending"))),
        ))
        suspend fun submit(body: ScopedLifecycleRequest) = client.put("/api/workbook/model-lifecycle") { jsonBody(testJson.encodeToString(body)) }
        assertEquals(HttpStatusCode.OK, submit(request).status)
        assertEquals(rows, app.loadSheet(sheet.id).tabularContent.rows.map(RowId::value))
        val before = app.loadWorkbookBundle()
        assertEquals(HttpStatusCode.Conflict, submit(request).status)
        val invalid = request.copy(guards = allResourceGuardsForTest(before), sheetDeltas = listOf(
            ScopedSheetDelta(sheet.id, rows = emptyList(), sorting = listOf(SortCriterion("bad", "ascending"))),
        ))
        assertEquals(HttpStatusCode.BadRequest, submit(invalid).status)
        assertEquals(before, app.loadWorkbookBundle())
    }
}
