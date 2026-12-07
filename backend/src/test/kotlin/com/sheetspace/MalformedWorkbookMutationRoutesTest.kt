package com.sheetspace

import io.ktor.client.request.header
import io.ktor.client.request.request
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.fail

class MalformedWorkbookMutationRoutesTest {
    @Test
    fun `malformed create cell and presentation requests reject each wire shape without mutating the workbook`() =
        testWorkbookApplication { application ->
            val sheet = client.createSheet()
            val row = sheet.content.rows.first()
            val column = sheet.content.columns.first()
            val baseline = application.loadWorkbookBundle()

            suspend fun assertRejected(
                method: HttpMethod,
                path: String,
                cases: List<Pair<String, String>>,
                revision: Long? = null,
            ) {
                for ((label, payload) in cases) {
                    val response = client.request(path) {
                        this.method = method
                        revision?.let { header("If-Match", it.toString()) }
                        jsonBody(payload)
                    }
                    assertEquals(HttpStatusCode.BadRequest, response.status, label)
                    val body = response.bodyAsText()
                    val error = try {
                        testJson.decodeFromString<ErrorResponse>(body)
                    } catch (failure: SerializationException) {
                        fail("$label: response is not a valid ErrorResponse: $body", failure)
                    }
                    assertEquals(ErrorResponse("invalid-request"), error, label)
                    if (method == HttpMethod.Post) {
                        assertEquals(setOf("error"), testJson.parseToJsonElement(body).jsonObject.keys, label)
                    }
                    assertEquals(baseline, application.loadWorkbookBundle(), label)
                }
            }

            assertRejected(
                HttpMethod.Post,
                "/api/sheets",
                listOf(
                    "create with truncated object" to "{",
                    "create with truncated name value" to """{"name":""",
                    "create without required name" to "{}",
                    "create with wrongly typed position" to """{"name":"Inputs","position":{"x":"bad","y":0}}""",
                ),
            )
            assertRejected(
                HttpMethod.Patch,
                "/api/cells",
                listOf(
                    "cell patch with empty object" to "{}",
                    "cell patch with cells but without expected revisions" to """{"cells":[]}""",
                    "cell patch with legacy raw only" to """{"raw":"value"}""",
                    "cell patch with legacy raw and references" to """
                        {
                          "raw": "=SUM(Inputs!A1)",
                          "sheetReferences": []
                        }
                    """.trimIndent(),
                ),
            )
            assertRejected(
                HttpMethod.Patch,
                "/api/sheets/${sheet.id}/presentation",
                listOf(
                    "presentation with truncated object" to "{",
                    "presentation with duplicate appearance properties" to
                        """{"formatWrites":[{"scope":"row","targetId":"$row","properties":{"fontWeight":"bold","fontWeight":"normal"}}]}""",
                    "presentation write without size" to """{"writes":[{"axis":"row","axisId":"$row"}]}""",
                    "presentation write without axis ID" to """{"writes":[{"axis":"row","size":40}]}""",
                    "presentation with null write" to """{"writes":[null]}""",
                    "presentation with valid write then non-finite size" to
                        """{"writes":[{"axis":"column","axisId":"$column","size":120},{"axis":"row","axisId":"$row","size":NaN}]}""",
                ),
                revision = sheet.revision,
            )
        }
}
