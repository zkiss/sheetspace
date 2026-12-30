package com.sheetspace

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertTrue
import kotlin.test.assertEquals

class MixedCalculatedTransitionTest {
    @Test
    fun `mixed fixture keeps dead target identity and historical bytes after replacement`() {
        val fixture = Json.parseToJsonElement(requireNotNull(javaClass.getResource("/stored-model-instances.json")).readText()).jsonArray.first().jsonObject
        val template = BoundModelFormula(fixture.getValue("template").jsonPrimitive.content.replace("@col1[r1]", "@sheet!col1[sheet:row:1]").replace("[${'$'}r2]", "[${'$'}sheet:row:2]"))
        val initial = lifecycleBoundWorkbook(lifecycleWorkbook())
        val base = initial.removeSheet(initial.sheetsInOrder.last().id)
        val sheet = base.sheetsInOrder.first()
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val property = model.columns.single { it.id == LIFECYCLE_OUTPUT } as CalculatedModelColumn
        val mixedModel = model.copy(columns = model.columns.map { if (it.id == property.id) property.copy(formula = "=@Inputs!A[1]:B[$2]+???😀") else it })
        val rows = listOf(RowId("sheet:row:1"), RowId("sheet:row:2"), RowId("sheet:row:3"))
        val target = SheetDocument(SheetId("sheet"), name = "Inputs", content = TabularContent(rows, listOf(ColumnId("col1"), ColumnId("col2")), emptyMap()))
        val withTarget = base.copy(dataModels = base.dataModels + (model.id to mixedModel)).addSheet(target)
        val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
        val contents = sheet.tabularContent.rows.withIndex().associate { (index, row) ->
            CellCoordinate(row, output) to derivedFormulaRaw(template, withTarget, index, mixedModel.columns.filterIsInstance<CalculatedModelColumn>().single().formula, sheet.id.value)
        }
        val before = withTarget.replaceSheet(sheet.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template), content = TabularContent(sheet.tabularContent.rows, sheet.tabularContent.columns, contents)))
        val replacement = before.removeSheet(target.id).addSheet(target.copy(id = SheetId("replacement")))

        assertEquals(fixture.getValue("expected").jsonPrimitive.content.replace("@col1[r2]", "@sheet!col1[sheet:row:2]").replace("[${'$'}r2]", "[${'$'}sheet:row:2]"), derivedFormulaRaw(template, before, 1, mixedModel.columns.filterIsInstance<CalculatedModelColumn>().single().formula, sheet.id.value))
        assertTrue(calculatedTransitionIsValid(before, replacement))
        assertEquals(contents, replacement.documents.getValue(sheet.id).tabularContent.cellContents)
        val targetId = SheetId.generate()
        val targetRows = rows.map { RowId.generate() }
        val targetColumns = listOf(ColumnId.generate(), ColumnId.generate())
        var persistedTemplate = template.content.replace("sheet!", "${targetId.value}!")
        rows.zip(targetRows).forEach { (old, new) -> persistedTemplate = persistedTemplate.replace(old.value, new.value) }
        listOf("col1", "col2").zip(targetColumns).forEach { (old, new) -> persistedTemplate = persistedTemplate.replace(old, new.value) }
        val persistedTarget = target.copy(id = targetId, content = TabularContent(targetRows, targetColumns, emptyMap()))
        val live = withTarget.removeSheet(target.id).addSheet(persistedTarget)
        val persistedContents = sheet.tabularContent.rows.withIndex().associate { (index, row) ->
            CellCoordinate(row, output) to derivedFormulaRaw(BoundModelFormula(persistedTemplate), live, index, mixedModel.columns.filterIsInstance<CalculatedModelColumn>().single().formula, sheet.id.value)
        }
        val persistedBefore = live.replaceSheet(sheet.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to BoundModelFormula(persistedTemplate)), content = TabularContent(sheet.tabularContent.rows, sheet.tabularContent.columns, persistedContents)))
        val newTarget = SheetDocument(SheetId.generate(), name = "Inputs", content = TabularContent(
            listOf(RowId.generate()), listOf(ColumnId.generate()), emptyMap(),
        ))
        SqliteWorkbookStore.inMemory().use { store ->
            store.seedWorkbook(persistedBefore)
            store.seedWorkbook(store.loadWorkbookBundle().removeSheet(targetId))
            store.updateWorkbook(null) { it.addSheet(newTarget) }
            assertEquals(persistedContents, store.loadWorkbookBundle().documents.getValue(sheet.id).tabularContent.cellContents)
        }
    }

    @Test
    fun `stored materializers derive appended and missing rows without replacing historical bytes`() {
        val fixture = Json.parseToJsonElement(requireNotNull(javaClass.getResource("/stored-model-instances.json")).readText()).jsonArray.first().jsonObject
        val template = BoundModelFormula(fixture.getValue("template").jsonPrimitive.content.replace("@col1[r1]", "@sheet!col1[sheet:row:1]").replace("[${'$'}r2]", "[${'$'}sheet:row:2]"))
        val initial = lifecycleBoundWorkbook(lifecycleWorkbook())
        val base = initial.removeSheet(initial.sheetsInOrder.last().id)
        val sheet = base.sheetsInOrder.first()
        val target = SheetDocument(SheetId("sheet"), name = "Inputs", content = TabularContent(
            listOf(RowId("sheet:row:1"), RowId("sheet:row:2"), RowId("sheet:row:3")), listOf(ColumnId("col1"), ColumnId("col2")), emptyMap(),
        ))
        val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
        val row = RowId.generate()
        val existing = sheet.tabularContent.rows.first()
        val staged = sheet.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template), content = TabularContent(listOf(existing, row), sheet.tabularContent.columns, mapOf(CellCoordinate(existing, output) to "historic")))
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val changedModel = model.copy(columns = model.columns.map {
            if (it.id == LIFECYCLE_OUTPUT) (it as CalculatedModelColumn).copy(formula = "=@Inputs!A[1]:B[$2]+???😀") else it
        })
        val workbook = base.copy(dataModels = base.dataModels + (model.id to changedModel)).replaceSheet(staged).addSheet(target)
        val appended = materializeCalculatedRow(workbook, staged, row)
        assertEquals("historic", appended.tabularContent.cellContents[CellCoordinate(existing, output)])
        assertEquals(fixture.getValue("expected").jsonPrimitive.content.replace("@col1[r2]", "@sheet!col1[sheet:row:2]").replace("[${'$'}r2]", "[${'$'}sheet:row:2]"), appended.tabularContent.cellContents[CellCoordinate(row, output)])
        val refreshed = materializeDerivedContents(workbook).documents.getValue(sheet.id)
        assertEquals(appended.tabularContent.cellContents, refreshed.tabularContent.cellContents)
    }

}
