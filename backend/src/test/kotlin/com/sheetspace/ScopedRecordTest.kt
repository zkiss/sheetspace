package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class ScopedRecordTest {
    @Test
    fun `simple record admission and deletion use target sheet and model revisions`() = withSqliteStore { store ->
        val modelId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        val propertyId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
        val rowId = "cccccccc-cccc-cccc-cccc-cccccccccccc"
        val model = DataModel(modelId, "Model", listOf(ManualModelColumn(propertyId, "Name", ModelColumnType.STRING)))
        val original = testDocument(TEST_SHEET_1, "Bound")
        val sheet = original.copy(modelId = modelId, modelColumnBindings = mapOf(propertyId to original.tabularContent.columns.first()))
        val other = testDocument(TEST_SHEET_2, "Other")
        store.seedWorkbook(testWorkbookOf(sheet, other).copy(dataModels = mapOf(modelId to model)))
        val app = DefaultWorkbookApplication(store)
        fun guards(revision: Long) = ResourceRevisionGuards(listOf(ResourceRevision(sheet.id.value, revision)), listOf(ResourceRevision(modelId, 0)), emptyList())
        val created = app.admitScopedRecord(sheet.id.value, ScopedRecordAdmissionRequest(rowId, mapOf(propertyId to "value"), guards(0)))
        assertEquals(listOf(SheetRevisionResponse(sheet.id.value, 1)), created.sheets)
        assertEquals(listOf(CellContentResponse(rowId, sheet.tabularContent.columns.first().value, "value")), created.cells)
        assertEquals(other, store.loadSheet(other.id))
        val saved = store.loadWorkbookBundle()
        assertFailsWith<SheetRevisionConflict> { app.deleteScopedRecord(sheet.id.value, rowId, ScopedRecordDeletionRequest(guards(0))) }
        assertEquals(saved, store.loadWorkbookBundle())
        val deleted = app.deleteScopedRecord(sheet.id.value, rowId, ScopedRecordDeletionRequest(guards(1)))
        assertEquals(emptyList(), deleted.cells)
        assertEquals(listOf(SheetRevisionResponse(sheet.id.value, 2)), deleted.sheets)
    }
    @Test
    fun `broad record guards include membership models and functions and roll back stale requests`() = withSqliteStore { store ->
        val modelId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        val propertyId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
        val rowId = "cccccccc-cccc-cccc-cccc-cccccccccccc"
        val model = DataModel(modelId, "Model", listOf(ManualModelColumn(propertyId, "Name", ModelColumnType.STRING)))
        val original = testDocument(TEST_SHEET_1, "Bound")
        val sheet = original.copy(modelId = modelId, modelColumnBindings = mapOf(propertyId to original.tabularContent.columns.first()))
        val other = testDocument(TEST_SHEET_2, "Other")
        val fn = CustomFunction("F", emptyList(), "=1")
        store.seedWorkbook(testWorkbookOf(sheet, other).copy(dataModels = mapOf(modelId to model), functions = listOf(fn)))
        val before = store.loadWorkbookBundle()
        val guards = allResourceGuardsForTest(before)
        val orders = listOf(RecordRowOrder(other.id.value, other.tabularContent.rows.map(RowId::value)))
        val request = ScopedRecordAdmissionRequest(rowId, mapOf(propertyId to "value"), guards, orders)
        val app = DefaultWorkbookApplication(store)
        val invalid = listOf(
            guards.copy(sheets = guards.sheets.mapIndexed { index, guard -> if (index == 0) guard.copy(revision = -1) else guard }),
            guards.copy(models = guards.models.map { it.copy(revision = -1) }),
            guards.copy(functions = guards.functions.map { it.copy(version = it.version.copy(revision = -1)) }),
            guards.copy(membership = -1),
            guards.copy(membership = null),
            guards.copy(models = emptyList()),
            guards.copy(models = guards.models.map { it.copy(revision = it.revision + 1) }),
            guards.copy(functions = emptyList()),
            guards.copy(functions = guards.functions.map { it.copy(version = it.version.copy(revision = it.version.revision + 1)) }),
        )
        invalid.forEach { missing ->
            assertFailsWith<WorkbookApplicationException> { app.admitScopedRecord(sheet.id.value, request.copy(guards = missing)) }
            assertEquals(before, store.loadWorkbookBundle())
        }
        val receipt = app.admitScopedRecord(sheet.id.value, request)
        assertEquals(listOf(SheetRevisionResponse(sheet.id.value, 1)), receipt.sheets)
        assertEquals(other, store.loadSheet(other.id))
        assertEquals(listOf(CellContentResponse(rowId, sheet.tabularContent.columns.first().value, "value")), receipt.cells)
    }

    @Test
    fun `calculated model and sorted workbook require broad guards even without row order changes`() {
        val calculated = withInitialModelRevisions(transitionWorkbook())
        val calculatedSheet = calculated.sheetsInOrder.first()
        val calculatedGuards = allResourceGuardsForTest(calculated)
        assertFailsWith<WorkbookApplicationException> {
            requireRecordScope(calculated, calculatedSheet, emptyList(), calculatedGuards.copy(membership = null))
        }
        assertEquals(calculated.dataModels.getValue(calculatedSheet.modelId!!), requireRecordScope(calculated, calculatedSheet, emptyList(), calculatedGuards))

        val modelId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        val model = DataModel(modelId, "Manual", emptyList())
        val sheet = testDocument(TEST_SHEET_1, "Bound").copy(modelId = modelId)
        val other = testDocument(TEST_SHEET_2, "Sorted")
        val sorted = other.copy(sorting = listOf(SortCriterion(other.tabularContent.columns.first().value, "ascending")))
        val workbook = withInitialModelRevisions(testWorkbookOf(sheet, sorted).copy(dataModels = mapOf(modelId to model)))
        val guards = allResourceGuardsForTest(workbook)
        assertFailsWith<WorkbookApplicationException> { requireRecordScope(workbook, sheet, emptyList(), guards.copy(membership = null)) }
        assertEquals(model, requireRecordScope(workbook, sheet, emptyList(), guards))
    }

}
