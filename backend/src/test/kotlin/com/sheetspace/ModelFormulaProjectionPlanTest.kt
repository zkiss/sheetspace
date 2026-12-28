package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ModelFormulaProjectionPlanTest {
    @Test
    fun `projection ignores removed or rebound identities and follows quoted old names`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val input = model.columns.single { it.id == LIFECYCLE_INPUT } as ManualModelColumn
        val quotedModel = model.copy(columns = model.columns.map { if (it.id == input.id) input.copy(name = "O'Brien") else it })
        val named = before.copy(dataModels = before.dataModels + (model.id to quotedModel))
        val renamed = quotedModel.copy(columns = quotedModel.columns.map { if (it.id == input.id) input.copy(name = "Next") else it })
        val after = named.copy(dataModels = named.dataModels + (model.id to renamed))
        val local = "=@\$'O''Brien'[1]"
        val qualified = "=@'${sheet.name}'!'O''Brien'[1]"
        fun project(workbook: WorkbookState, formula: String) = applyFormulaNameEdits(formula, renamedDeclarationEdits(named, workbook, quotedModel, formula))

        assertEquals("=@\$Next[1]", project(after, local))
        assertEquals("=@'${sheet.name}'!Next[1]", project(after, qualified))
        assertEquals(local, project(named, local))
        assertEquals(local, project(after.copy(dataModels = emptyMap()), local))
        val removed = renamed.copy(columns = renamed.columns.filterNot { it.id == input.id })
        assertEquals(local, project(after.copy(dataModels = after.dataModels + (model.id to removed)), local))
        assertEquals(qualified, project(after.removeSheet(sheet.id), qualified))
        assertEquals(qualified, project(after.replaceSheet(sheet.copy(modelId = null, modelColumnBindings = emptyMap())), qualified))
        assertEquals(qualified, project(after.replaceSheet(sheet.copy(modelColumnBindings = sheet.modelColumnBindings + (input.id to ColumnId.generate()))), qualified))
        assertEquals("=@Unknown!Input[1]", project(after, "=@Unknown!Input[1]"))
    }

    @Test
    fun `unbound property names produce identity based edits without changing literals`() {
        val old = DataModel("model", "Model", listOf(ManualModelColumn("input", "Old", ModelColumnType.INT)))
        val updated = old.copy(columns = listOf(ManualModelColumn("input", "O'Brien total", ModelColumnType.INT)))
        val before = emptyWorkbookState().copy(dataModels = mapOf(old.id to old))
        val after = before.copy(dataModels = mapOf(updated.id to updated))
        val formula = "=@Old[1]+\"Old\""

        val edits = renamedDeclarationEdits(before, after, old, formula)

        assertEquals("=@'O''Brien total'[1]+\"Old\"", applyFormulaNameEdits(formula, edits))
    }

    @Test
    fun `qualified property and ordinary names follow bound sheet identities`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val column = sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT)
        val ordinary = sheet.tabularContent.columns.last()
        val named = before.replaceSheet(sheet.copy(columnNames = mapOf(ordinary.value to "Local")))
        val afterModel = model.copy(columns = model.columns.map {
            if (it.id == LIFECYCLE_INPUT) (it as ManualModelColumn).copy(name = "New name") else it
        })
        val after = named.copy(dataModels = named.dataModels + (model.id to afterModel)).replaceSheet(
            named.documents.getValue(sheet.id).copy(columnNames = mapOf(ordinary.value to "Local2")),
        )
        val formula = "=@'${sheet.name}'!\$Input[1]:Local[2]+@Missing[1]"

        val edits = renamedDeclarationEdits(named, after, model, formula)

        assertEquals("=@'${sheet.name}'!\$'New name'[1]:Local2[2]+@Missing[1]", applyFormulaNameEdits(formula, edits))
        val unbound = after.replaceSheet(after.documents.getValue(sheet.id).copy(modelColumnBindings = sheet.modelColumnBindings - LIFECYCLE_INPUT))
        assertEquals("=@'${sheet.name}'!\$Input[1]:Local2[2]+@Missing[1]", applyFormulaNameEdits(formula, renamedDeclarationEdits(named, unbound, model, formula)))
        assertEquals(column, sheet.modelColumnBindings[LIFECYCLE_INPUT])
    }

    @Test
    fun `opaque range projection changes only associated name payloads`() {
        val declaration = "=@Old[1]:Missing[2]+\"Old\""
        val content = "=" + StoredFormulaCodec.escape("@Old[1]:Missing[2]") + "+\"Old\""
        val start = declaration.indexOf("Old")
        val edits = listOf(FormulaNameEdit(start, start + 3, "'O''Brien'"))

        assertEquals("=" + StoredFormulaCodec.escape("@'O''Brien'[1]:Missing[2]") + "+\"Old\"", projectOpaqueModelTemplate(content, declaration, edits))
        assertEquals(content, projectOpaqueModelTemplate(content, declaration, emptyList()))
        assertNull(projectOpaqueModelTemplate(content, declaration.replace("+", "-"), edits))
    }

    @Test
    fun `qualified ordinary name projection requires the same surviving sheet and column`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val column = sheet.tabularContent.columns.last()
        val named = before.replaceSheet(sheet.copy(columnNames = mapOf(column.value to "Local")))
        val formula = "=@'${sheet.name}'!Local[1]"
        fun project(workbook: WorkbookState) = applyFormulaNameEdits(formula, renamedDeclarationEdits(named, workbook, model, formula))
        val renamed = named.replaceSheet(named.documents.getValue(sheet.id).copy(columnNames = mapOf(column.value to "New")))

        assertEquals("=@'${sheet.name}'!New[1]", project(renamed))
        assertEquals(formula, project(named))
        assertEquals(formula, project(named.removeSheet(sheet.id)))
        assertEquals("=@'${sheet.name}'!C[1]", project(named.replaceSheet(sheet.copy(columnNames = emptyMap()))))
        assertEquals("=@'${sheet.name}'!C[1]", project(named.replaceSheet(sheet.copy(columnNames = mapOf(ColumnId.generate().value to "New")))))
        val content = sheet.tabularContent
        val removed = sheet.copy(content = TabularContent(content.rows, content.columns.dropLast(1), content.cellContents))
        assertEquals(formula, project(named.replaceSheet(removed)))
    }

    @Test
    fun `qualified references require a surviving model and property`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val formula = "=@'${sheet.name}'!Input[1]"
        fun project(workbook: WorkbookState) = applyFormulaNameEdits(formula, renamedDeclarationEdits(before, workbook, model, formula))
        val withoutProperty = model.copy(columns = model.columns.filterNot { it.id == LIFECYCLE_INPUT })

        assertEquals(formula, project(before.copy(dataModels = emptyMap())))
        assertEquals(formula, project(before.copy(dataModels = before.dataModels + (model.id to withoutProperty))))
        assertEquals(formula, project(before.replaceSheet(sheet.copy(modelId = "other"))))
        assertEquals(formula, project(before.replaceSheet(sheet.copy(modelColumnBindings = emptyMap()))))
    }

    @Test
    fun `unbound names and quoted names without escapes stay unchanged when not renamed`() {
        val old = DataModel("model", "Model", listOf(ManualModelColumn("input", "Old name", ModelColumnType.INT)))
        val before = emptyWorkbookState().copy(dataModels = mapOf(old.id to old))
        val next = old.copy(columns = listOf(ManualModelColumn("input", "New", ModelColumnType.INT)))
        val after = before.copy(dataModels = mapOf(next.id to next))
        val formula = "=@'Old name'[1]+@Unknown[2]"

        assertEquals("=@New[1]+@Unknown[2]", applyFormulaNameEdits(formula, renamedDeclarationEdits(before, after, old, formula)))
        assertEquals(formula, applyFormulaNameEdits(formula, renamedDeclarationEdits(before, before, old, formula)))
    }

    @Test
    fun `qualified ordinary references do not infer a missing or detached model property`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val column = sheet.tabularContent.columns.last()
        val detached = before.replaceSheet(sheet.copy(modelId = null, modelColumnBindings = emptyMap(), columnNames = mapOf(column.value to "Local")))
        val renamed = detached.replaceSheet(detached.documents.getValue(sheet.id).copy(columnNames = mapOf(column.value to "New")))
        val formula = "=@'${sheet.name}'!Local[1]"

        assertEquals("=@'${sheet.name}'!New[1]", applyFormulaNameEdits(formula, renamedDeclarationEdits(detached, renamed, model, formula)))
        val missingModel = detached.replaceSheet(detached.documents.getValue(sheet.id).copy(modelId = "missing"))
        assertEquals("=@'${sheet.name}'!New[1]", applyFormulaNameEdits(formula, renamedDeclarationEdits(missingModel, renamed, model, formula)))
        assertEquals(formula, applyFormulaNameEdits(formula, renamedDeclarationEdits(detached, detached, model, formula)))
    }

    @Test
    fun `opaque projection leaves canonical references and unrelated edits unchanged`() {
        val declaration = "=@Old[1]+@Missing[2]"
        val canonical = lifecycleBoundWorkbook(lifecycleWorkbook()).sheetsInOrder.first().modelFormulaBindings!!.getValue(LIFECYCLE_OUTPUT).content
        assertNull(projectOpaqueModelTemplate(canonical, declaration, emptyList()))
        val content = "=" + StoredFormulaCodec.escape("@Old[1]") + "+" + StoredFormulaCodec.escape("@Missing[2]")
        val outside = FormulaNameEdit(declaration.length + 1, declaration.length + 1, "ignored")
        assertEquals(content, projectOpaqueModelTemplate(content, declaration, listOf(outside)))
    }

    @Test
    fun `qualified projection uses only names actually bound on the target sheet`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val local = sheet.tabularContent.columns.last()
        val detached = before.replaceSheet(sheet.copy(modelId = null, modelColumnBindings = emptyMap(), columnNames = mapOf(local.value to "Input")))
        val renamed = detached.replaceSheet(detached.documents.getValue(sheet.id).copy(columnNames = mapOf(local.value to "Next")))
        val formula = "=@'${sheet.name}'!Input[1]+@'${sheet.name}'!Unknown[1]"
        assertEquals("=@'${sheet.name}'!Next[1]+@'${sheet.name}'!Unknown[1]", applyFormulaNameEdits(formula, renamedDeclarationEdits(detached, renamed, model, formula)))
        val missing = before.replaceSheet(sheet.copy(modelId = "missing", columnNames = emptyMap()))
        assertEquals(formula, applyFormulaNameEdits(formula, renamedDeclarationEdits(missing, missing, model, formula)))
    }

    @Test
    fun `qualified positional projections reject aliases and preserve stable surviving columns`() {
        val base = workbookWithOrdinaryColumn()
        val original = base.sheetsInOrder.first()
        val sheet = original.copy(name = "Source", modelId = null, modelColumnBindings = emptyMap(), columnNames = emptyMap())
        val before = base.replaceSheet(sheet)
        val model = before.dataModels.getValue(LIFECYCLE_MODEL)
        val first = sheet.tabularContent.columns.first()
        val second = sheet.tabularContent.columns[1]
        val renamed = before.replaceSheet(sheet.copy(columnNames = mapOf(first.value to "Revenue", second.value to "Other")))
        fun project(text: String, from: WorkbookState = before, to: WorkbookState = renamed): String =
            applyFormulaNameEdits(text, renamedDeclarationEdits(from, to, model, text))

        assertEquals("=@Source!Revenue[1]:Other[2]", project("=@Source!A[1]:B[2]"))
        assertEquals("=@Source!\$Revenue[1]", project("=@Source!%\$a[1]"))
        assertEquals("=@Source!Revenue[1]:Other", project("=@Source!A[1]:B"))
        assertEquals("=@Source!'A'[1]", project("=@Source!'A'[1]"))
        assertEquals("=@Source!ZZZ[1]", project("=@Source!ZZZ[1]"))
        assertEquals("=@Source!A[1]", project("=@Source!A[1]", renamed, before))
        assertEquals("=@Source!%A[1]", project("=@Source!%A[1]", renamed, before))
        assertEquals("Revenue", projectedColumnToken(renamed, renamed.documents.getValue(sheet.id), first.value))
        assertNull(projectedColumnToken(renamed, renamed.documents.getValue(sheet.id), "not-a-column"))
    }

    @Test
    fun `live property names override stale ordinary names and removed names do not shadow defaults`() {
        val before = workbookWithOrdinaryColumn()
        val sheet = before.sheetsInOrder.first()
        val bound = sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT)
        val other = sheet.tabularContent.columns.last()
        val named = sheet.copy(columnNames = mapOf(bound.value to "Stale", ColumnId.generate().value to "C"))
        assertEquals("Input", projectedColumnToken(before, named, bound.value))
        assertEquals("C", projectedColumnToken(before, named, other.value))
        val shadowed = named.copy(columnNames = mapOf(bound.value to "Stale", other.value to "A"))
        assertEquals("A", projectedColumnToken(before, shadowed, other.value))
    }

    @Test
    fun `qualified name resolution ignores detached or stale bindings before positional fallback`() {
        val base = workbookWithOrdinaryColumn()
        val sheet = base.sheetsInOrder.first()
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val bound = sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT)
        val ordinary = sheet.tabularContent.columns.last()
        val name = "=@'${sheet.name}'!Input[1]"
        fun project(from: WorkbookState, to: WorkbookState, formula: String = name) =
            applyFormulaNameEdits(formula, renamedDeclarationEdits(from, to, model, formula))
        val noBinding = base.replaceSheet(sheet.copy(modelColumnBindings = sheet.modelColumnBindings - LIFECYCLE_INPUT,
            columnNames = mapOf(ordinary.value to "Input")))
        val renamed = noBinding.replaceSheet(noBinding.documents.getValue(sheet.id).copy(columnNames = mapOf(ordinary.value to "New")))
        assertEquals("=@'${sheet.name}'!New[1]", project(noBinding, renamed))
        val missingColumn = ColumnId.generate()
        val orphan = base.replaceSheet(sheet.copy(modelColumnBindings = sheet.modelColumnBindings + (LIFECYCLE_INPUT to missingColumn)))
        assertEquals(name, project(orphan, renamed))
        val staleName = base.replaceSheet(sheet.copy(columnNames = mapOf(missingColumn.value to "Input")))
        assertEquals(name, project(staleName, staleName))
        val overridden = base.replaceSheet(sheet.copy(columnNames = mapOf(bound.value to "Other")))
        assertEquals("=@'${sheet.name}'!Other[1]", project(overridden, overridden, "=@'${sheet.name}'!Other[1]"))
        assertEquals("=@'${sheet.name}'!A[1]", project(base, renamed, "=@'${sheet.name}'!A[1]"))
        assertEquals("=@'${sheet.name}'!A1[1]", project(base, renamed, "=@'${sheet.name}'!A1[1]"))
    }

}

private fun workbookWithOrdinaryColumn(): WorkbookState {
    val workbook = lifecycleBoundWorkbook(lifecycleWorkbook())
    val sheet = workbook.sheetsInOrder.first()
    val content = sheet.tabularContent
    return workbook.replaceSheet(sheet.copy(content = TabularContent(
        content.rows, content.columns + ColumnId.generate(), content.cellContents,
    )))
}
