package com.sheetspace

import io.ktor.client.request.put
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import kotlinx.serialization.encodeToString
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

class ScopedLifecycleRoutesTest {
    @Test
    fun `sparse sorted cell edit returns only affected revisions`() = testWorkbookApplication { application ->
        val sheet = client.createSheet()
        val before = application.loadWorkbookBundle()
        val row = sheet.content.rows.first()
        val column = sheet.content.columns.first()
        val request = ScopedLifecycleRequest(
            guards = allResourceGuardsForTest(before),
            sheetDeltas = listOf(ScopedSheetDelta(sheet.id, listOf(CellContentResponse(row, column, "42")),
                rows = sheet.content.rows.reversed(), sorting = listOf(SortCriterion(column, "ascending")))),
        )
        val response = client.put("/api/workbook/model-lifecycle") { jsonBody(testJson.encodeToString(request)) }
        assertEquals(HttpStatusCode.OK, response.status)
        assertEquals(listOf(SheetRevisionResponse(sheet.id, 1)), response.decodeBody<ScopedLifecycleResponse>().sheets)
        assertFalse(response.bodyAsText().contains("documents"))
        assertFalse(response.bodyAsText().contains("workbook"))
        assertEquals("42", application.loadSheet(sheet.id).tabularContent.cellContents[CellCoordinate(RowId(row), ColumnId(column))])
    }
}
