package com.sheetspace

import io.ktor.client.request.put
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class WorkbookModelColumnBindingRoutesTest {
    private val modelId = "30000000-0000-0000-0000-000000000001"
    private val revenueId = "31000000-0000-0000-0000-000000000001"
    private val costId = "31000000-0000-0000-0000-000000000002"
    private val unknownId = "31000000-0000-0000-0000-000000000003"
    private val model = DataModel(modelId, "Budget", listOf(
        ManualModelColumn(revenueId, "Revenue", ModelColumnType.FLOAT),
        ManualModelColumn(costId, "Cost", ModelColumnType.FLOAT),
    ))

    @Test
    fun `lifecycle requests round trip stable associations and remove bindings on unbind`() = testWorkbookApplication { application ->
        val sheet = client.createSheet()
        val before = application.loadWorkbookBundle()
        val columnId = ColumnId(sheet.content.columns[1])
        val document = application.loadSheet(sheet.id)
        val bound = before.copy(dataModels = mapOf(modelId to model)).replaceSheet(document.copy(modelId = modelId, modelColumnBindings = mapOf(revenueId to columnId)))
        val response = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, bound)) }
        assertEquals(HttpStatusCode.OK, response.status)
        val saved = response.decodeBody<ModelLifecycleResponse>().workbook.toLifecycleWorkbook()
        assertEquals(mapOf(revenueId to columnId), saved.documents.getValue(document.id).modelColumnBindings)
        val unbound = saved.replaceSheet(saved.documents.getValue(document.id).copy(modelId = null, modelColumnBindings = emptyMap()))
        assertEquals(HttpStatusCode.OK, client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(saved, unbound)) }.status)
        assertEquals(emptyMap(), application.loadSheet(sheet.id).modelColumnBindings)
        assertTrue(client.put("/api/sheets/${sheet.id}/model") { jsonBody("""{"modelId":"$modelId"}""") }.status.value in 400..499)
    }

    @Test
    fun `invalid lifecycle association requests leave workbook unchanged`() = testWorkbookApplication { application ->
        val sheet = client.createSheet()
        val before = application.changeModelDeclaration(model)
        val document = application.loadSheet(sheet.id)
        val column = document.tabularContent.columns.first()
        val invalid = listOf(
            document.copy(modelId = modelId, modelColumnBindings = mapOf(unknownId to column)),
            document.copy(modelId = modelId, modelColumnBindings = mapOf(revenueId to ColumnId(unknownId))),
            document.copy(modelId = modelId, modelColumnBindings = mapOf(revenueId to column, costId to column)),
            document.copy(modelId = null, modelColumnBindings = mapOf(revenueId to column)),
            document.copy(modelId = unknownId),
        )
        for (candidate in invalid) {
            val response = client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, before.replaceSheet(candidate))) }
            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertEquals(before, application.loadWorkbookBundle())
        }
    }

    @Test
    fun `binding and declaration changes reject ordinary column name collisions atomically`() = testWorkbookApplication { application ->
        val sheet = client.createSheet()
        val initial = application.changeModelDeclaration(model)
        val document = application.loadSheet(sheet.id)
        val first = document.tabularContent.columns[0]
        val second = document.tabularContent.columns[1]
        val before = application.saveModelLifecycle(initial, initial.replaceSheet(document.copy(columnNames = mapOf(first.value to "Revenue"))))
        val named = before.documents.getValue(document.id)
        for (column in listOf(first, second)) {
            val invalid = named.copy(modelId = modelId, modelColumnBindings = mapOf(revenueId to column))
            assertEquals(HttpStatusCode.BadRequest, client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(before, before.replaceSheet(invalid))) }.status)
            assertEquals(before, application.loadWorkbookBundle())
        }
        val accepted = named.copy(modelId = modelId, modelColumnBindings = mapOf(costId to second))
        val saved = application.saveModelLifecycle(before, before.replaceSheet(accepted))
        val changed = model.copy(columns = model.columns.map { if (it.id == costId) ManualModelColumn(costId, "Revenue", it.type) else ManualModelColumn(it.id, "Other", it.type) })
        val invalid = saved.copy(dataModels = mapOf(modelId to changed))
        assertEquals(HttpStatusCode.BadRequest, client.put("/api/workbook/model-lifecycle") { jsonBody(lifecycleBody(saved, invalid)) }.status)
        assertEquals(saved, application.loadWorkbookBundle())
    }
}
