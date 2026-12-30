package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class ScopedLifecycleTest {
    @Test
    fun `independent sheet changes preserve unrelated writes without membership guards`() = withSqliteStore { store ->
        val first = testDocument(TEST_SHEET_1, "First")
        val second = testDocument(TEST_SHEET_2, "Second")
        store.seedWorkbook(testWorkbookOf(first, second))
        val app = DefaultWorkbookApplication(store)
        fun rename(sheet: SheetDocument, name: String) = ScopedLifecycleRequest(
            guards = ResourceRevisionGuards(listOf(ResourceRevision(sheet.id.value, sheet.revision)), emptyList(), emptyList()),
            sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, name = name)),
        )
        val revision = store.loadWorkbookBundle().manifest.revision
        app.saveScopedLifecycle(rename(first, "Renamed First"))
        val secondResult = app.saveScopedLifecycle(rename(second, "Renamed Second"))
        val saved = store.loadWorkbookBundle()
        assertEquals("Renamed First", saved.documents.getValue(first.id).name)
        assertEquals("Renamed Second", saved.documents.getValue(second.id).name)
        assertEquals(revision, saved.manifest.revision)
        assertEquals(listOf(SheetRevisionResponse(second.id.value, 1)), secondResult.sheets)
        assertFailsWith<SheetRevisionConflict> { app.saveScopedLifecycle(rename(first, "Stale")) }
        assertEquals(saved, store.loadWorkbookBundle())
    }

    @Test
    fun `ordinary metadata changes cannot use full sheet replacement`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Original")
        store.seedWorkbook(testWorkbookOf(sheet))
        val before = store.loadWorkbookBundle()
        val request = ScopedLifecycleRequest(
            guards = ResourceRevisionGuards(listOf(ResourceRevision(sheet.id.value, 0)), emptyList(), emptyList()),
            documents = listOf(WorkbookReadTransportAdapter.sheetDocument(sheet.rename("Changed"))),
        )
        assertFailsWith<WorkbookApplicationException> { DefaultWorkbookApplication(store).saveScopedLifecycle(request) }
        assertEquals(before, store.loadWorkbookBundle())
    }

    @Test
    fun `sorted cell edits use sparse deltas and reject stale dependencies atomically`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Sorted")
        val other = testDocument(TEST_SHEET_2, "Dependency")
        store.seedWorkbook(testWorkbookOf(sheet, other))
        val row = sheet.tabularContent.rows.first()
        val column = sheet.tabularContent.columns.first()
        val patch = ScopedLifecycleRequest(
            guards = ResourceRevisionGuards(listOf(ResourceRevision(sheet.id.value, 0), ResourceRevision(other.id.value, 0)), emptyList(), emptyList(), 0),
            sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, cells = listOf(CellContentResponse(row.value, column.value, "3")),
                rows = sheet.tabularContent.rows.reversed().map(RowId::value), sorting = listOf(SortCriterion(column.value, "ascending")))),
        )
        val app = DefaultWorkbookApplication(store)
        app.writeOneCell(other.id.value, "A1", "changed", 0)
        val beforeConflict = store.loadWorkbookBundle()
        assertFailsWith<SheetRevisionConflict> { app.saveScopedLifecycle(patch) }
        assertEquals(beforeConflict, store.loadWorkbookBundle())
        val currentGuards = patch.guards.copy(sheets = listOf(ResourceRevision(sheet.id.value, 0), ResourceRevision(other.id.value, 1)))
        val saved = app.saveScopedLifecycle(patch.copy(guards = currentGuards))
        assertEquals(listOf(SheetRevisionResponse(sheet.id.value, 1)), saved.sheets)
        assertEquals("3", store.loadSheet(sheet.id)!!.tabularContent.cellContents[CellCoordinate(row, column)])
        assertEquals(beforeConflict.documents.getValue(other.id), store.loadSheet(other.id))
    }

    @Test
    fun `malformed sparse deltas reject atomically`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Sheet")
        store.seedWorkbook(testWorkbookOf(sheet))
        val before = store.loadWorkbookBundle()
        val row = sheet.tabularContent.rows.first().value
        val column = sheet.tabularContent.columns.first().value
        val write = CellContentResponse(row, column, "value")
        val guard = allResourceGuardsForTest(before)
        val invalid = listOf(
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, cells = listOf(write, write)))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, rows = List(sheet.tabularContent.rows.size) { row }))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, rows = sheet.tabularContent.rows.drop(1).map(RowId::value)))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, columns = sheet.tabularContent.columns.drop(1).map(ColumnId::value)))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, columns = List(sheet.tabularContent.columns.size) { column }))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, cells = listOf(write.copy(rowId = RowId.generate().value))))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, cells = listOf(write.copy(columnId = ColumnId.generate().value))))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(SheetId.generate().value))),
            ScopedLifecycleRequest(guard, sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value), ScopedSheetDelta(sheet.id.value))),
        )
        invalid.forEach { patch ->
            assertFailsWith<WorkbookApplicationException> { DefaultWorkbookApplication(store).saveScopedLifecycle(patch) }
            assertEquals(before, store.loadWorkbookBundle())
        }
    }

    @Test
    fun `structural sheet creation requires a current membership guard`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Created")
        val before = store.loadWorkbookBundle()
        val request = ScopedLifecycleRequest(
            guards = allResourceGuardsForTest(before), documents = listOf(WorkbookReadTransportAdapter.sheetDocument(sheet)),
            sheetIds = listOf(sheet.id.value),
        )
        val app = DefaultWorkbookApplication(store)
        val missingMembership = assertFailsWith<WorkbookApplicationException> { app.saveScopedLifecycle(request.copy(sheetIds = null)) }
        assertEquals(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE, missingMembership.error)
        assertEquals(before, store.loadWorkbookBundle())
        assertEquals(1L, app.saveScopedLifecycle(request).membershipRevision)
        val saved = store.loadWorkbookBundle()
        assertFailsWith<WorkbookApplicationException> { app.saveScopedLifecycle(request) }
        assertEquals(saved, store.loadWorkbookBundle())
    }

    @Test
    fun `independent model edits do not conflict or change membership revision`() = withSqliteStore { store ->
        val first = DataModel("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "First", emptyList())
        val second = DataModel("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "Second", emptyList())
        store.seedWorkbook(emptyWorkbookState().copy(dataModels = mapOf(first.id to first, second.id to second)))
        val app = DefaultWorkbookApplication(store)
        fun rename(model: DataModel, name: String) = ScopedLifecycleRequest(
            guards = ResourceRevisionGuards(emptyList(), listOf(ResourceRevision(model.id, 0)), emptyList()),
            dataModels = listOf(WorkbookReadTransportAdapter.dataModel(model.copy(name = name))),
        )
        app.saveScopedLifecycle(rename(first, "First Updated"))
        app.saveScopedLifecycle(rename(second, "Second Updated"))
        val saved = store.loadWorkbookBundle()
        assertEquals("First Updated", saved.dataModels.getValue(first.id).name)
        assertEquals("Second Updated", saved.dataModels.getValue(second.id).name)
        assertEquals(mapOf(first.id to 1L, second.id to 1L), saved.modelRevisions)
        assertEquals(0L, saved.manifest.revision)
        assertFailsWith<WorkbookApplicationException> { app.saveScopedLifecycle(rename(first, "Stale")) }
        assertEquals(saved, store.loadWorkbookBundle())
    }

    @Test
    fun `model creation enforces unique names inside the transaction`() = withSqliteStore { store ->
        val existing = DataModel("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "Model", emptyList())
        val duplicate = DataModel("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "model", emptyList())
        store.seedWorkbook(emptyWorkbookState().copy(dataModels = mapOf(existing.id to existing)))
        val before = store.loadWorkbookBundle()
        val patch = ScopedLifecycleRequest(
            guards = ResourceRevisionGuards(emptyList(), emptyList(), emptyList()),
            dataModels = listOf(WorkbookReadTransportAdapter.dataModel(duplicate)),
        )
        assertFailsWith<WorkbookApplicationException> { DefaultWorkbookApplication(store).saveScopedLifecycle(patch) }
        assertEquals(before, store.loadWorkbookBundle())
    }

    @Test
    fun `model mutation rejects a newly bound sheet absent from the guard scope`() = withSqliteStore { store ->
        val model = DataModel("00000000-0000-0000-0000-000000000001", "Model", emptyList())
        val sheet = testDocument(TEST_SHEET_1, "Bound").copy(modelId = model.id)
        store.seedWorkbook(emptyWorkbookState().copy(dataModels = mapOf(model.id to model)))
        val app = DefaultWorkbookApplication(store)
        val clientSnapshot = store.loadWorkbookBundle()
        store.updateWorkbook { it.addSheet(sheet) }
        val before = store.loadWorkbookBundle()
        assertEquals(emptyList(), clientSnapshot.manifest.sheetIds)
        val patch = ScopedLifecycleRequest(
            guards = ResourceRevisionGuards(emptyList(), listOf(ResourceRevision(model.id, 0)), emptyList()),
            dataModels = listOf(WorkbookReadTransportAdapter.dataModel(model.copy(name = "Changed"))),
        )
        assertFailsWith<WorkbookApplicationException> { app.saveScopedLifecycle(patch) }
        assertEquals(before, store.loadWorkbookBundle())
        val accepted = patch.copy(guards = patch.guards.copy(sheets = listOf(ResourceRevision(sheet.id.value, sheet.revision))))
        assertEquals(1L, app.saveScopedLifecycle(accepted).modelRevisions[model.id])
    }
    @Test
    fun `malformed identities and overlapping topology roll back pending changes`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Original")
        val model = DataModel("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "Model", emptyList())
        store.seedWorkbook(testWorkbookOf(sheet).copy(dataModels = mapOf(model.id to model)))
        val before = store.loadWorkbookBundle()
        val guards = allResourceGuardsForTest(before)
        val document = WorkbookReadTransportAdapter.sheetDocument(sheet)
        val modelDocument = WorkbookReadTransportAdapter.dataModel(model)
        val delta = ScopedSheetDelta(sheet.id.value, name = "Pending")
        val invalid = listOf(
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta.copy(sheetId = "bad"))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta.copy(cells = listOf(CellContentResponse(sheet.tabularContent.rows.first().value, "bad", "x"))))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta.copy(rows = listOf("bad")))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta.copy(columns = listOf("bad")))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta.copy(columnNames = mapOf("bad" to "X")))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta.copy(cells = listOf(CellContentResponse("bad", sheet.tabularContent.columns.first().value, "x"))))),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(id = "bad")), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(modelId = "bad")), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(content = document.content.copy(rows = listOf("bad")))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(content = document.content.copy(columns = listOf("bad")))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(content = document.content.copy(cells = listOf(CellContentResponse("bad", sheet.tabularContent.columns.first().value, "x"))))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(content = document.content.copy(cells = listOf(CellContentResponse(sheet.tabularContent.rows.first().value, "bad", "x"))))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(modelColumnBindings = mapOf(model.id to "bad"))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(modelColumnBindings = mapOf("bad" to sheet.tabularContent.columns.first().value))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(columnNames = mapOf("bad" to "Name"))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document.copy(modelFormulaBindings = mapOf("bad" to BoundModelFormula("=1")))), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument.copy(id = "bad"))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument.copy(revision = -1))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument.copy(columns = listOf(ModelColumnResponse("bad", "Name", "manual", "string"))))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf("bad")),
            ScopedLifecycleRequest(guards, documents = listOf(document, document), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, documents = listOf(document), sheetDeltas = listOf(delta)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(sheet.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(sheet.id.value, sheet.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument, modelDocument)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument), deletedModelIds = listOf(model.id)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedModelIds = listOf(model.id, model.id)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedModelIds = listOf("bad")),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument.copy(columns = listOf(ModelColumnResponse("ffffffff-ffff-ffff-ffff-ffffffffffff", "Name", "unknown", "string"))))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), dataModels = listOf(modelDocument.copy(columns = listOf(ModelColumnResponse("ffffffff-ffff-ffff-ffff-ffffffffffff", "Name", "manual", "unknown"))))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), sheetIds = listOf("bad")),
        )
        val app = DefaultWorkbookApplication(store)
        invalid.forEach { request ->
            val error = assertFailsWith<WorkbookApplicationException> { app.saveScopedLifecycle(request) }
            assertEquals(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE, error.error)
            assertEquals(before, store.loadWorkbookBundle())
        }
    }

    @Test
    fun `membership and deletion errors leave a pending rename unchanged`() = withSqliteStore { store ->
        val first = testDocument(TEST_SHEET_1, "First")
        val second = testDocument(TEST_SHEET_2, "Second")
        store.seedWorkbook(testWorkbookOf(first, second))
        val before = store.loadWorkbookBundle()
        val guards = allResourceGuardsForTest(before)
        val delta = ScopedSheetDelta(second.id.value, name = "Pending")
        val unknownSheet = SheetId.generate().value
        val unknownModel = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
        val invalid = listOf(
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), sheetIds = listOf(first.id.value, second.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(unknownSheet), sheetIds = listOf(second.id.value, first.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(first.id.value, first.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), documents = listOf(WorkbookReadTransportAdapter.sheetDocument(first), WorkbookReadTransportAdapter.sheetDocument(first))),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), documents = listOf(WorkbookReadTransportAdapter.sheetDocument(first)), deletedSheetIds = listOf(first.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(first.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(unknownSheet), sheetIds = listOf(first.id.value, second.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedModelIds = listOf(unknownModel)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(first.id.value), sheetIds = listOf(second.id.value, second.id.value)),
            ScopedLifecycleRequest(guards, sheetDeltas = listOf(delta), deletedSheetIds = listOf(first.id.value), sheetIds = listOf(first.id.value)),
        )
        val app = DefaultWorkbookApplication(store)
        invalid.forEach { request ->
            val failure = assertFailsWith<WorkbookApplicationException> { app.saveScopedLifecycle(request) }
            assertEquals(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE, failure.error)
            assertEquals(before, store.loadWorkbookBundle())
        }
    }

    @Test
    fun `structural replacement can remove a row or column without changing membership`() {
        for (removeRow in listOf(true, false)) withSqliteStore { store ->
            val sheet = testDocument(TEST_SHEET_1, "Sheet", tabular = TabularContent(rowCount = 3, columnCount = 3, cells = mapOf("A1" to "keep")))
            store.seedWorkbook(testWorkbookOf(sheet))
            val before = store.loadWorkbookBundle()
            val content = sheet.tabularContent
            val replacement = sheet.copy(content = TabularContent(
                if (removeRow) content.rows.dropLast(1) else content.rows,
                if (removeRow) content.columns else content.columns.dropLast(1),
                content.cellContents,
            ))
            val result = DefaultWorkbookApplication(store).saveScopedLifecycle(ScopedLifecycleRequest(
                guards = allResourceGuardsForTest(before), documents = listOf(WorkbookReadTransportAdapter.sheetDocument(replacement)),
            ))
            assertEquals(listOf(SheetRevisionResponse(sheet.id.value, 1)), result.sheets)
            assertEquals(null, result.membershipRevision)
            assertEquals(replacement.copy(revision = 1), store.loadSheet(sheet.id))
            assertEquals(before.manifest, store.loadWorkbookBundle().manifest)
        }
    }

    @Test
    fun `deleting an unused model changes only the model collection`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Sheet")
        val model = DataModel("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "Unused", emptyList())
        store.seedWorkbook(testWorkbookOf(sheet).copy(dataModels = mapOf(model.id to model)))
        val before = store.loadWorkbookBundle()
        val result = DefaultWorkbookApplication(store).saveScopedLifecycle(ScopedLifecycleRequest(
            guards = allResourceGuardsForTest(before), deletedModelIds = listOf(model.id),
        ))
        assertEquals(listOf(model.id), result.deletedModelIds)
        assertEquals(emptyList(), result.sheets)
        assertEquals(sheet, store.loadSheet(sheet.id))
        assertEquals(emptyMap(), store.loadWorkbookBundle().dataModels)
    }

    @Test
    fun `malformed structural document cannot commit alongside a valid delta`() = withSqliteStore { store ->
        val existing = testDocument(TEST_SHEET_1, "Existing")
        val newSheet = testDocument(TEST_SHEET_2, "New")
        store.seedWorkbook(testWorkbookOf(existing))
        val before = store.loadWorkbookBundle()
        val document = WorkbookReadTransportAdapter.sheetDocument(newSheet)
        val row = document.content.rows.first()
        val col = document.content.columns.first()
        val cell = CellContentResponse(row, col, "value")
        val invalid = listOf(
            document.copy(content = document.content.copy(kind = "unknown")),
            document.copy(content = document.content.copy(cells = listOf(cell, cell))),
            document.copy(content = document.content.copy(cells = listOf(cell.copy(content = "")))),
        )
        invalid.forEach { bad ->
            val request = ScopedLifecycleRequest(
                guards = allResourceGuardsForTest(before), documents = listOf(bad),
                sheetDeltas = listOf(ScopedSheetDelta(existing.id.value, name = "Pending")),
                sheetIds = listOf(existing.id.value, newSheet.id.value),
            )
            val failure = assertFailsWith<WorkbookApplicationException> { DefaultWorkbookApplication(store).saveScopedLifecycle(request) }
            assertEquals(WorkbookApplicationError.INVALID_MODEL_LIFECYCLE, failure.error)
            assertEquals(before, store.loadWorkbookBundle())
        }
    }

    @Test
    fun `sparse column permutation and clearing preserve grid identities and other cells`() = withSqliteStore { store ->
        val sheet = testDocument(TEST_SHEET_1, "Inputs", tabular = TabularContent(rowCount = 2, columnCount = 2, cells = mapOf("A1" to "clear", "B1" to "keep")))
        store.seedWorkbook(testWorkbookOf(sheet))
        val before = store.loadWorkbookBundle()
        val row = sheet.tabularContent.rows.first()
        val columns = sheet.tabularContent.columns
        val request = ScopedLifecycleRequest(
            guards = allResourceGuardsForTest(before),
            sheetDeltas = listOf(ScopedSheetDelta(sheet.id.value, cells = listOf(CellContentResponse(row.value, columns.first().value, "")),
                columns = columns.reversed().map(ColumnId::value), columnNames = mapOf(columns.last().value to "Named"))),
        )
        val result = DefaultWorkbookApplication(store).saveScopedLifecycle(request)
        val saved = store.loadSheet(sheet.id)!!
        assertEquals(listOf(SheetRevisionResponse(sheet.id.value, 1)), result.sheets)
        assertEquals(columns.reversed(), saved.tabularContent.columns)
        assertEquals(null, saved.tabularContent.cellContents[CellCoordinate(row, columns.first())])
        assertEquals("keep", saved.tabularContent.cellContents[CellCoordinate(row, columns.last())])
        assertEquals("Named", saved.columnNames[columns.last().value])
    }

}
