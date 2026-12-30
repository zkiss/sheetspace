package com.sheetspace

import io.ktor.client.request.post
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals

class WorkbookCreateSheetRoutesTest {
    @Test
    fun `create route maps numeric overflow position to invalid sheet position without mutating the bundle`() = testWorkbookApplication { application ->
        val baseline = application.loadWorkbookBundle()
        val infinite = client.post("/api/sheets") { jsonBody("""{"expectedMembershipRevision":0,"name":"Inputs","position":{"x":1e999,"y":0}}""") }
        assertEquals(HttpStatusCode.BadRequest, infinite.status)
        assertEquals(ErrorResponse("invalid-sheet-position"), infinite.decodeBody())
        assertEquals(baseline, application.loadWorkbookBundle())
    }
}
