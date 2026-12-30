package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class CalculatedMissingHistoryTest {
    @Test
    fun `persisted missing history and forged templates cannot authorize calculated output`() {
        val initial = lifecycleBoundWorkbook(lifecycleWorkbook())
        val base = initial.removeSheet(initial.sheetsInOrder.last().id)
        val sheet = base.sheetsInOrder.first()
        val property = base.dataModels.getValue(LIFECYCLE_MODEL).columns.single { it.id == LIFECYCLE_OUTPUT } as CalculatedModelColumn
        val template = BoundModelFormula(property.formula)
        val forgedTemplate = BoundModelFormula(property.formula + " ")
        val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
        val contents = sheet.tabularContent.rows.withIndex().associate { (index, row) ->
            CellCoordinate(row, output) to derivedFormulaRaw(template, base, index, template.content, sheet.id.value)
        }
        val missing = base.replaceSheet(sheet.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template), content = TabularContent(sheet.tabularContent.rows, sheet.tabularContent.columns, emptyMap())))
        val restored = base.replaceSheet(sheet.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template), content = TabularContent(sheet.tabularContent.rows, sheet.tabularContent.columns, contents)))
        var enforce = false
        SqliteWorkbookStore.inMemory(calculatedAdmission = { current, updated ->
            if (enforce) rejectCalculatedOverrides(current, updated)
        }).use { store ->
            store.seedWorkbook(missing)
            enforce = true
            val persisted = store.loadWorkbookBundle()
            assertFailsWith<WorkbookApplicationException> { store.updateWorkbook { restored } }
            assertEquals(persisted, store.loadWorkbookBundle())
            val forged = persisted.replaceSheet(persisted.documents.getValue(sheet.id).copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to forgedTemplate)))
            assertFailsWith<WorkbookApplicationException> { store.updateWorkbook { forged } }
            assertEquals(persisted, store.loadWorkbookBundle())
        }
    }

}
