package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class WorkbookModelWriteRoutesTest {
    private val id = "30000000-0000-0000-0000-000000000001"
    private val model = DataModel(id, "Budget", ModelColumnType.entries.mapIndexed { index, type ->
        ManualModelColumn("31000000-0000-0000-0000-00000000000${index + 1}", "Property $index", type)
    })

    @Test
    fun `manual model lifecycle persists sheet identities and metadata across SQLite reopen`() {
        val path = tempSqlitePath()
        val first = shapedZeroRowSheet()
        val second = shapedSheetWithValuesAndFormula()
        val before = testWorkbookOf(first, second)
        val bound = before.copy(dataModels = mapOf(id to model), documents = before.documents.mapValues { (_, sheet) ->
            sheet.copy(modelId = id, modelColumnBindings = model.columns.zip(sheet.tabularContent.columns).associate { it.first.id to it.second })
        })
        lateinit var expected: WorkbookState
        try {
            SqliteWorkbookStore(path).use { store ->
                store.saveWorkbook(before)
                testApplication {
                    application { module(DefaultWorkbookApplication(store)) }
                    val created = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, bound)) }
                    assertEquals(HttpStatusCode.OK, created.status)
                    val saved = created.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
                    val renamed = model.copy(name = "Renamed", columns = model.columns.reversed())
                    val next = saved.copy(dataModels = mapOf(id to renamed)).replaceSheet(saved.documents.getValue(first.id).copy(modelId = null, modelColumnBindings = emptyMap()))
                    val edited = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(saved, next)) }
                    assertEquals(HttpStatusCode.OK, edited.status)
                    expected = edited.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
                    assertEquals(renamed, expected.dataModels.getValue(id))
                    assertEquals(first, expected.documents.getValue(first.id).copy(revision = first.revision))
                    assertEquals(bound.documents.getValue(second.id), expected.documents.getValue(second.id).copy(revision = second.revision))
                }
            }
            SqliteWorkbookStore(path).use { assertEquals(expected, it.loadWorkbookBundle()) }
        } finally { deleteSqliteArtifacts(path) }
    }

    @Test
    fun `invalid model wire declarations are rejected atomically by lifecycle admission`() = testWorkbookApplication { application ->
        val before = application.loadWorkbookBundle()
        val valid = WorkbookReadTransportAdapter.dataModel(model)
        val first = valid.columns.first()
        val invalid = listOf(
            valid.copy(id = "not-a-uuid"), valid.copy(name = " "),
            valid.copy(columns = listOf(first.copy(type = "decimal"))),
            valid.copy(columns = listOf(first.copy(kind = "unknown"))),
            valid.copy(columns = listOf(first.copy(formula = "=1"))),
            valid.copy(columns = listOf(first.copy(kind = "calculated", formula = " "))),
            valid.copy(columns = listOf(first, first.copy(name = "Duplicate ID"))),
            valid.copy(columns = listOf(first, valid.columns[1].copy(name = first.name))),
        )
        val wire = WorkbookReadTransportAdapter.bundle(before)
        for (declaration in invalid) {
            val response = client.put("/api/workbook/model-lifecycle") { jsonBody(Json.encodeToString(ModelLifecycleRequest(UUID.randomUUID().toString(), wire, wire.copy(dataModels = listOf(declaration))))) }
            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertEquals(before, application.loadWorkbookBundle())
        }
        val removedRoute = client.put("/api/data-models/$id") { jsonBody("{}") }
        assertTrue(removedRoute.status.value in 400..499)
        assertEquals(before, application.loadWorkbookBundle())
    }
}

private fun shapedZeroRowSheet(): SheetDocument {
    val content = TabularContent(columnCount = 3, rowCount = 0)
    return testDocument(
        TEST_SHEET_1,
        "Inputs",
        FrameState(WorkspacePosition(12.0, 34.0), SheetFrameSize(480.0, 260.0), 1.25, 2),
        content,
    ).copy(
        presentation = SheetPresentation(
            columnWidths = mapOf(content.columns[0].value to 144.0),
            formatOverrides = SheetFormatOverrides(
                columns = mapOf(content.columns[1].value to CellFormat(fontWeight = "bold")),
            ),
        ),
    )
}

private fun shapedSheetWithValuesAndFormula(): SheetDocument {
    val content = TabularContent(
        columnCount = 2,
        rowCount = 2,
        cells = mapOf("A1" to "47", "B1" to "=A1*2", "A2" to "Invoice"),
    )
    return testDocument(
        TEST_SHEET_2,
        "Outputs",
        FrameState(WorkspacePosition(-80.0, 56.0), SheetFrameSize(640.0, 320.0), 0.8, 3),
        content,
    ).copy(
        presentation = SheetPresentation(
            rowHeights = mapOf(content.rows[1].value to 42.0),
            columnWidths = mapOf(content.columns[0].value to 180.0),
            formatOverrides = SheetFormatOverrides(
                rows = mapOf(content.rows[0].value to CellFormat(fillColor = "#aabbcc")),
                cells = mapOf("${content.rows[0].value}\u0000${content.columns[1].value}" to CellFormat(horizontalAlignment = "right")),
            ),
        ),
    )
}
