package com.sheetspace

import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class CalculatedTransitionAuthorityTest {
    @Test
    fun `row reorder retains prior instances and rejects freshly rebound existing rows`() {
        val before = transitionWorkbook(anchored = true)
        val sheet = before.sheetsInOrder.first()
        val reordered = before.replaceSheet(sheet.copy(content = TabularContent(
            sheet.tabularContent.rows.reversed(), sheet.tabularContent.columns, sheet.tabularContent.cellContents,
        )))

        assertTrue(calculatedTransitionIsValid(before, reordered))
        assertFalse(calculatedTransitionIsValid(before, freshlyInstantiated(reordered)))
        assertEquals(reordered, materializeDerivedContents(reordered))
    }

    @Test
    fun `deleted anchored target remains retained after lifecycle mutation`() = withSqliteStore { store ->
        val before = transitionWorkbook(anchored = true)
        store.seedWorkbook(before)
        val sheet = before.sheetsInOrder.first()
        val removed = sheet.tabularContent.rows.first()
        val after = before.replaceSheet(sheet.copy(presentation = SheetPresentation(), content = TabularContent(
            sheet.tabularContent.rows.drop(1), sheet.tabularContent.columns,
            sheet.tabularContent.cellContents.filterKeys { it.rowId != removed },
        )))
        val application = DefaultWorkbookApplication(store)

        val saved = application.saveModelLifecycle(before, after)

        assertEquals(after.documents.getValue(sheet.id).tabularContent, saved.documents.getValue(sheet.id).tabularContent)
        assertFailsWith<SheetRevisionConflict> { application.saveModelLifecycle(before, after) }
        assertEquals(saved, store.loadWorkbookBundle())
        assertFalse(calculatedTransitionIsValid(emptyWorkbookState(), saved))
        assertFalse(calculatedTransitionIsValid(before, freshlyInstantiated(after)))
    }

    @Test
    fun `appended row uses final positions while every surviving output remains byte identical`() = withSqliteStore { store ->
        val before = transitionWorkbook()
        store.seedWorkbook(before)
        val sheet = before.sheetsInOrder.first()
        val row = RowId.generate()
        val withRow = before.replaceSheet(sheet.copy(content = TabularContent(
            listOf(row) + sheet.tabularContent.rows, sheet.tabularContent.columns, sheet.tabularContent.cellContents,
        )))
        val after = materializeDerivedContents(withRow)

        val saved = DefaultWorkbookApplication(store).saveModelLifecycle(before, after)

        assertEquals(sheet.tabularContent.cellContents, saved.documents.getValue(sheet.id).tabularContent.cellContents.filterKeys { it.rowId != row })
        val template = sheet.modelFormulaBindings!!.getValue(LIFECYCLE_OUTPUT)
        val coordinate = CellCoordinate(row, sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT))
        assertEquals(derivedFormulaRaw(template, after, 0, "=@A[1]*2", sheet.id.value), saved.documents.getValue(sheet.id).tabularContent.cellContents[coordinate])
    }

    @Test
    fun `batch restoration cannot supply unrelated formulas or calculated columns`() = withSqliteStore { store ->
        val before = transitionWorkbook()
        store.seedWorkbook(before)
        val sheet = before.sheetsInOrder.first()
        val row = RowId.generate()
        val input = sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT)
        val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
        val appended = materializeDerivedContents(before.replaceSheet(sheet.copy(content = TabularContent(
            sheet.tabularContent.rows + row, sheet.tabularContent.columns, sheet.tabularContent.cellContents,
        ))))
        val newSheet = appended.documents.getValue(sheet.id)
        val coordinate = CellCoordinate(row, output)
        val canonical = newSheet.tabularContent.cellContents.getValue(coordinate)
        val application = DefaultWorkbookApplication(store)
        listOf("=123", canonical.replace(input.value, output.value)).forEach { invalid ->
            val bad = appended.replaceSheet(newSheet.copy(content = TabularContent(
                newSheet.tabularContent.rows, newSheet.tabularContent.columns,
                newSheet.tabularContent.cellContents + (coordinate to invalid),
            )))
            assertEquals(WorkbookApplicationError.CALCULATED_CELL_WRITE,
                assertFailsWith<WorkbookApplicationException> { application.saveModelLifecycle(before, bad) }.error)
            assertEquals(withInitialModelRevisions(before), store.loadWorkbookBundle())
        }
        assertEquals(appended.documents.getValue(sheet.id).tabularContent,
            application.saveModelLifecycle(before, appended).documents.getValue(sheet.id).tabularContent)
    }

    @Test
    fun `restored row requires a compatible calculated instance without rewriting existing rows`() {
        val before = transitionWorkbook()
        val sheet = before.sheetsInOrder.first()
        val row = RowId.generate()
        val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
        val appended = freshlyInstantiated(before.replaceSheet(sheet.copy(content = TabularContent(
            sheet.tabularContent.rows + row, sheet.tabularContent.columns, sheet.tabularContent.cellContents,
        ))))
        val savedSheet = appended.documents.getValue(sheet.id)
        val coordinate = CellCoordinate(row, output)
        val raw = savedSheet.tabularContent.cellContents.getValue(coordinate)
        fun withOutput(value: String?) = appended.replaceSheet(savedSheet.copy(content = TabularContent(
            savedSheet.tabularContent.rows, savedSheet.tabularContent.columns,
            if (value == null) savedSheet.tabularContent.cellContents - coordinate else savedSheet.tabularContent.cellContents + (coordinate to value),
        )))
        rejectCalculatedOverrides(before, appended, allowNewCanonicalInstances = true)
        for (bad in listOf(null, "=123", raw.replace("*2", "*3"))) {
            val failure = assertFailsWith<WorkbookApplicationException> { rejectCalculatedOverrides(before, withOutput(bad), allowNewCanonicalInstances = true) }
            assertEquals(WorkbookApplicationError.CALCULATED_CELL_WRITE, failure.error)
        }
    }

    @Test
    fun `template and output cotampering cannot reset an unchanged declaration even with zero output rows`() = withSqliteStore { store ->
        val before = transitionWorkbook()
        store.seedWorkbook(before)
        val sheet = before.sheetsInOrder.first()
        val template = sheet.modelFormulaBindings!!.getValue(LIFECYCLE_OUTPUT)
        val forged = template.copy(content = template.content.replace(sheet.tabularContent.rows.first().value, sheet.tabularContent.rows.last().value))
        val tampered = freshlyInstantiated(before.replaceSheet(sheet.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to forged))))

        listOf(tampered, tampered.replaceSheet(tampered.documents.getValue(sheet.id).copy(
            content = TabularContent(emptyList(), sheet.tabularContent.columns, emptyMap()),
        ))).forEach { after ->
            assertFalse(calculatedTransitionIsValid(before, after))
            assertRejectedWithoutPersisting<WorkbookApplicationException>(store) { store.updateWorkbook { after } }
            assertRejectedWithoutPersisting<WorkbookApplicationException>(store) { store.updateWorkbook { after } }
        }
    }

    @Test
    fun `actual formula changes regenerate instances but declaration renames retain prior instances`() {
        val before = transitionWorkbook()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val renamed = before.copy(dataModels = before.dataModels + (model.id to model.copy(name = "Renamed", columns = model.columns.map {
            if (it is CalculatedModelColumn) it.copy(name = "Renamed output") else it
        })))
        val changed = renamed.copy(dataModels = renamed.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
            if (it is CalculatedModelColumn) it.copy(formula = "=@A[1]*3") else it
        }) }, documents = renamed.documents.mapValues { (_, sheet) -> sheet.copy(modelFormulaBindings = sheet.modelFormulaBindings!!.mapValues { (_, template) ->
            template.copy(content = template.content.replace("*2", "*3"))
        }) })

        assertTrue(calculatedTransitionIsValid(before, renamed))
        assertFalse(calculatedTransitionIsValid(before, changed))
        assertTrue(calculatedTransitionIsValid(before, freshlyInstantiated(changed)))
    }

    @Test
    fun `missing prior instances never authorize a replacement and missing new instances fail`() {
        val before = transitionWorkbook()
        val sheet = before.sheetsInOrder.first()
        val coordinate = CellCoordinate(sheet.tabularContent.rows.first(), sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT))
        val missing = before.replaceSheet(sheet.copy(content = TabularContent(
            sheet.tabularContent.rows, sheet.tabularContent.columns, sheet.tabularContent.cellContents - coordinate,
        )))

        assertFalse(calculatedTransitionIsValid(missing, before))
        assertFalse(calculatedTransitionIsValid(missing, missing))
        assertFalse(calculatedTransitionIsValid(emptyWorkbookState(), missing))
        assertTrue(calculatedTransitionIsValid(emptyWorkbookState(), before))
        val partiallyBound = before.copy(documents = before.documents.mapValues { (_, document) -> document.copy(
            modelColumnBindings = document.modelColumnBindings - LIFECYCLE_OUTPUT, modelFormulaBindings = emptyMap(),
        ) })
        assertTrue(calculatedTransitionIsValid(emptyWorkbookState(), partiallyBound))
        assertTrue(calculatedTransitionIsValid(partiallyBound, before))
    }

    @Test
    fun `new sheets and newly calculated properties require exact fresh instances`() {
        val after = transitionWorkbook()
        val sheet = after.sheetsInOrder.first()
        val unbound = after.replaceSheet(sheet.copy(modelId = null, modelColumnBindings = emptyMap(), modelFormulaBindings = null))
        val withoutTemplate = after.replaceSheet(sheet.copy(modelFormulaBindings = null))
        val model = after.dataModels.getValue(LIFECYCLE_MODEL)
        val manual = after.copy(dataModels = after.dataModels + (model.id to model.copy(columns = model.columns.map {
            if (it is CalculatedModelColumn) ManualModelColumn(it.id, it.name, it.type) else it
        })), documents = after.documents.mapValues { (_, document) -> document.copy(modelFormulaBindings = emptyMap()) })
        val withoutProperty = after.copy(
            dataModels = after.dataModels + (model.id to model.copy(columns = model.columns.filterNot { it.id == LIFECYCLE_OUTPUT })),
            documents = after.documents.mapValues { (_, document) -> document.copy(
                modelColumnBindings = document.modelColumnBindings - LIFECYCLE_OUTPUT, modelFormulaBindings = emptyMap(),
            ) },
        )

        assertTrue(calculatedTransitionIsValid(after.removeSheet(sheet.id), after))
        assertTrue(calculatedTransitionIsValid(unbound, after))
        assertTrue(calculatedTransitionIsValid(manual, after))
        assertTrue(calculatedTransitionIsValid(withoutProperty, after))
        assertFalse(calculatedTransitionIsValid(withoutTemplate, after))
        assertTrue(calculatedTransitionIsValid(after, unbound))
    }

    @Test
    fun `retained historical identities survive SQLite reopen but cannot seed an empty store`() {
        val path = Files.createTempFile("sheetspace-calculated-transition", ".sqlite")
        try {
            val before = transitionWorkbook(anchored = true)
            val sheet = before.sheetsInOrder.first()
            val after = before.replaceSheet(sheet.copy(content = TabularContent(
                sheet.tabularContent.rows.reversed(), sheet.tabularContent.columns, sheet.tabularContent.cellContents,
            )))
            val saved = SqliteWorkbookStore(path).use { store ->
                store.seedWorkbook(before)
                DefaultWorkbookApplication(store).saveModelLifecycle(before, after)
            }

            SqliteWorkbookStore(path).use { store ->
                assertEquals(saved, store.loadWorkbookBundle())
                assertRejectedWithoutPersisting<WorkbookApplicationException>(store) { store.updateWorkbook { freshlyInstantiated(saved) } }
            }
            withSqliteStore { store ->
                assertRejectedWithoutPersisting<WorkbookApplicationException>(store) { store.updateWorkbook { saved } }
            }
        } finally {
            Files.deleteIfExists(path)
        }
    }
}

internal fun transitionWorkbook(anchored: Boolean = false): WorkbookState {
    val base = lifecycleBoundWorkbook(lifecycleWorkbook())
    if (!anchored) return freshlyInstantiated(base)
    val formula = "=@A[$1]*2"
    return freshlyInstantiated(base.copy(
        dataModels = base.dataModels.mapValues { (_, model) -> model.copy(columns = model.columns.map {
            if (it is CalculatedModelColumn) it.copy(formula = formula) else it
        }) },
        documents = base.documents.mapValues { (_, sheet) -> sheet.copy(modelFormulaBindings = sheet.modelFormulaBindings!!.mapValues { (_, _) ->
            lifecycleTemplate(sheet, sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT), formula, anchored = true)
        }) },
    ))
}

internal fun freshlyInstantiated(workbook: WorkbookState): WorkbookState = workbook.copy(documents = workbook.documents.mapValues { (_, sheet) ->
    if (sheet.modelId == null) return@mapValues sheet
    val output = sheet.modelColumnBindings.getValue(LIFECYCLE_OUTPUT)
    val template = sheet.modelFormulaBindings!!.getValue(LIFECYCLE_OUTPUT)
    val contents = sheet.tabularContent.cellContents.toMutableMap()
    val declaration = (workbook.dataModels.getValue(LIFECYCLE_MODEL).columns.single { it.id == LIFECYCLE_OUTPUT } as CalculatedModelColumn).formula
    sheet.tabularContent.rows.forEachIndexed { index, row -> contents[CellCoordinate(row, output)] = derivedFormulaRaw(template, workbook, index, declaration, sheet.id.value) }
    sheet.copy(content = TabularContent(sheet.tabularContent.rows, sheet.tabularContent.columns, contents))
})
