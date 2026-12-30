package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertFailsWith

class ResourceRevisionGuardsTest {
    @Test
    fun `guards require exactly the current resources and versions`() {
        val sheet = SheetDocument(SheetId.generate(), name = "Sheet")
        val model = DataModel("00000000-0000-0000-0000-000000000001", "Model", emptyList())
        val function = CustomFunction("f", emptyList(), "=1")
        val version = FunctionRevision("function-id", 2)
        val workbook = WorkbookState().addSheet(sheet).copy(
            dataModels = mapOf(model.id to model), modelRevisions = mapOf(model.id to 3),
            functions = listOf(function), functionRevisions = mapOf(function.name to version),
        )
        val guards = ResourceRevisionGuards(
            sheets = listOf(ResourceRevision(sheet.id.value, 0)), models = listOf(ResourceRevision(model.id, 3)),
            functions = listOf(ExpectedFunctionRevision(function.name, version)), membership = 1,
        )
        val required = RequiredResources(setOf(sheet.id.value), setOf(model.id), setOf(function.name), true)
        requireResourceRevisions(workbook, guards, required)
        assertFailsWith<WorkbookApplicationException> { requireResourceRevisions(workbook, guards.copy(sheets = guards.sheets + guards.sheets), required) }
        assertFailsWith<WorkbookApplicationException> { requireResourceRevisions(workbook, guards.copy(models = emptyList()), required) }
        assertFailsWith<WorkbookApplicationException> { requireResourceRevisions(workbook, guards.copy(functions = listOf(ExpectedFunctionRevision("f", version.copy(id = "old")))), required) }
        assertFailsWith<WorkbookApplicationException> { requireResourceRevisions(workbook, guards.copy(membership = 0), required) }
        assertFailsWith<SheetRevisionConflict> { requireResourceRevisions(workbook, guards.copy(sheets = listOf(ResourceRevision(sheet.id.value, 1))), required) }
    }
    @Test
    fun `missing malformed duplicate and stale supplied dependencies conflict`() {
        val sheet = SheetDocument(SheetId.generate(), name = "Sheet")
        val model = DataModel("00000000-0000-0000-0000-000000000001", "Model", emptyList())
        val function = CustomFunction("f", emptyList(), "=1")
        val version = FunctionRevision("function-id", 2)
        val current = WorkbookState().addSheet(sheet).copy(
            dataModels = mapOf(model.id to model), modelRevisions = mapOf(model.id to 3),
            functions = listOf(function), functionRevisions = mapOf(function.name to version),
        )
        val guards = ResourceRevisionGuards(
            sheets = listOf(ResourceRevision(sheet.id.value, 0)), models = listOf(ResourceRevision(model.id, 3)),
            functions = listOf(ExpectedFunctionRevision("f", version)), membership = 1,
        )
        val required = RequiredResources(setOf(sheet.id.value), setOf(model.id), setOf("f"), true)
        val invalid = listOf(
            guards.copy(sheets = listOf(ResourceRevision("not-a-uuid", 0))),
            guards.copy(models = listOf(ResourceRevision("not-a-uuid", 0))),
            guards.copy(functions = emptyList()),
            guards.copy(functions = guards.functions + guards.functions),
            guards.copy(membership = null),
            guards.copy(models = listOf(ResourceRevision(model.id, 4))),
            guards.copy(models = listOf(ResourceRevision("00000000-0000-0000-0000-000000000002", 3))),
            guards.copy(sheets = listOf(ResourceRevision("00000000-0000-0000-0000-000000000002", 0))),
        )
        invalid.forEach { assertFailsWith<WorkbookApplicationException> { requireResourceRevisions(current, it, required) } }
        // An optional guard still has to refer to an existing resource.
        assertFailsWith<WorkbookApplicationException> {
            requireResourceRevisions(current, guards.copy(sheets = listOf(ResourceRevision("00000000-0000-0000-0000-000000000002", 0))), RequiredResources())
        }
        assertFailsWith<WorkbookApplicationException> {
            requireResourceRevisions(current, guards.copy(models = listOf(ResourceRevision("00000000-0000-0000-0000-000000000002", 3))), RequiredResources())
        }
        requireResourceRevisions(current, guards.copy(membership = null), RequiredResources())
        // Supplied extra dependencies are checked too, even when not required by the operation.
        assertFailsWith<WorkbookApplicationException> {
            requireResourceRevisions(current, guards.copy(models = listOf(ResourceRevision(model.id, 4))), RequiredResources())
        }
    }

}
