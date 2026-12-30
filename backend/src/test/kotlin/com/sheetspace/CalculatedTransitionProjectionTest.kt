package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class CalculatedTransitionProjectionTest {
    @Test
    fun `escaped label cannot bind a column already bearing that custom name`() {
        val base = transitionWorkbook()
        val sheet = base.sheetsInOrder.first().copy(name = "Source", modelId = null, modelColumnBindings = emptyMap())
        val second = sheet.tabularContent.columns[1].value
        val before = base.replaceSheet(sheet.copy(columnNames = mapOf(second to "B")))
        val after = before.replaceSheet(sheet.copy(columnNames = mapOf(second to "Sales")))
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        assertTrue(renamedDeclarationEdits(before, after, model, "=@Source!%B[1]").isEmpty())
    }

    @Test
    fun `ordinary shadow projects escaped anchored positional token in both directions`() {
        val base = transitionWorkbook()
        val sheet = base.sheetsInOrder.first().copy(name = "Source", modelId = null, modelColumnBindings = emptyMap(), columnNames = emptyMap())
        val before = base.replaceSheet(sheet)
        val first = sheet.tabularContent.columns[0].value
        val after = before.replaceSheet(sheet.copy(columnNames = mapOf(first to "B")))
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val formula = "=@Source!\$B[1]"
        val projected = applyFormulaNameEdits(formula, renamedDeclarationEdits(before, after, model, formula))
        assertEquals("=@Source!%\$B[1]", projected)
        assertEquals(formula, applyFormulaNameEdits(projected, renamedDeclarationEdits(after, before, model, projected)))
    }

    @Test
    fun `lowercase positional labels project across shadow transitions without changing custom name matching`() {
        val base = transitionWorkbook()
        val sheet = base.sheetsInOrder.first().copy(name = "Source", modelId = null, modelColumnBindings = emptyMap(), columnNames = emptyMap())
        val before = base.replaceSheet(sheet)
        val first = sheet.tabularContent.columns[0].value
        val second = sheet.tabularContent.columns[1].value
        val after = before.replaceSheet(sheet.copy(columnNames = mapOf(first to "B")))
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        for (formula in listOf("=@Source!b[1]", "=@Source!%b[1]")) {
            val projected = applyFormulaNameEdits(formula, renamedDeclarationEdits(before, after, model, formula))
            assertEquals("=@Source!%B[1]", projected)
            assertEquals("=@Source!B[1]", applyFormulaNameEdits(projected.lowercase().replace("source", "Source"), renamedDeclarationEdits(after, before, model, projected.lowercase().replace("source", "Source"))))
            assertEquals("%B", projectedColumnToken(after, after.documents.getValue(sheet.id), second))
        }
        assertEquals("B", projectedColumnToken(after, after.documents.getValue(sheet.id), first))
    }

    @Test
    fun `exact custom names and positional case are resolved before projection`() {
        val base = transitionWorkbook()
        val sheet = base.sheetsInOrder.first().copy(name = "Source", modelId = null, modelColumnBindings = emptyMap())
        val first = sheet.tabularContent.columns[0].value
        val second = sheet.tabularContent.columns[1].value
        val before = base.replaceSheet(sheet.copy(columnNames = mapOf(first to "B")))
        val after = before.replaceSheet(sheet.copy(columnNames = mapOf(first to "B", second to "Sales")))
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        fun project(text: String) = applyFormulaNameEdits(text, renamedDeclarationEdits(before, after, model, text))
        assertEquals("=@Source!Sales[1]", project("=@Source!b[1]"))
        assertEquals("=@Source!Sales[1]", project("=@Source!%b[1]"))
        assertEquals("=@Source!B[1]", project("=@Source!B[1]"))
        assertEquals("=@Source!'b'[1]", project("=@Source!'b'[1]"))
        val release = before.replaceSheet(sheet.copy(columnNames = mapOf(first to "Other")))
        val quoted = "=@Source!'B'[1]"
        assertEquals("=@Source!Other[1]", applyFormulaNameEdits(quoted, renamedDeclarationEdits(before, release, model, quoted)))
    }

    @Test
    fun `bound lowercase positional reference keeps its exact column identity across shadow`() {
        val base = transitionWorkbook()
        val sheet = base.sheetsInOrder.first().copy(name = "Source", modelId = null, modelColumnBindings = emptyMap(), columnNames = emptyMap())
        val before = base.replaceSheet(sheet)
        val first = sheet.tabularContent.columns[0].value
        val target = sheet.tabularContent.columns[1]
        val after = before.replaceSheet(sheet.copy(columnNames = mapOf(first to "B")))
        fun hex(value: String) = value.map { it.code.toString(16).padStart(4, '0') }.joinToString("")
        val storedText = "=@'${sheet.id.value}'!~${hex(target.value)}~${hex(target.value)}[#1]"
        val stored = inlineFormulaReferences(storedText, true).single()
        fun project(from: WorkbookState, to: WorkbookState, formula: String): String {
            val reference = inlineFormulaReferences(formula, false).single()
            return applyFormulaNameEdits(formula, boundReferenceNameEdits(from, to, sheet.id, formula, reference, stored))
        }
        assertEquals("=@Source!%B[1]", project(before, after, "=@Source!b[1]"))
        assertEquals("=@Source!B[1]", project(after, before, "=@Source!%b[1]"))
        assertEquals(target.value, stored.endpoints.single().column)
    }

    @Test
    fun `opaque lowercase qualified range retains historical authority under shadow`() = withSqliteStore { store ->
        val base = transitionWorkbook()
        val source = base.sheetsInOrder.last().copy(name = "Source", modelId = null, modelColumnBindings = emptyMap(), modelFormulaBindings = null)
        val first = source.tabularContent.columns[0].value
        val second = source.tabularContent.columns[1].value
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val declaration = "=@Source!b[1]:Missing[1]"
        val projected = "=@Source!Sales[1]:Missing[1]"
        val template = BoundModelFormula("=" + StoredFormulaCodec.escape(declaration.drop(1)))
        val before = freshlyInstantiated(base.replaceSheet(source.copy(columnNames = mapOf(first to "B"))).copy(
            dataModels = base.dataModels + (model.id to model.copy(columns = model.columns.map {
                if (it is CalculatedModelColumn) it.copy(formula = declaration) else it
            })),
            documents = base.replaceSheet(source.copy(columnNames = mapOf(first to "B"))).documents.mapValues { (_, document) ->
                if (document.id == source.id) document else document.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template))
            },
        ))
        val reordered = before.copy(documents = before.documents.mapValues { (_, document) ->
            if (document.id == source.id) document else document.copy(content = TabularContent(
                document.tabularContent.rows.reversed(), document.tabularContent.columns, document.tabularContent.cellContents,
            ))
        })
        val renamed = reordered.copy(
            dataModels = reordered.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                if (it is CalculatedModelColumn) it.copy(formula = projected) else it
            }) },
            documents = reordered.documents.mapValues { (_, document) ->
                if (document.id == source.id) document.copy(columnNames = mapOf(first to "B", second to "Sales"))
                else document.copy(modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to BoundModelFormula("=" + StoredFormulaCodec.escape(projected.drop(1)))))
            },
        )
        store.seedWorkbook(before)
        val application = DefaultWorkbookApplication(store)
        val reorderedSaved = application.saveModelLifecycle(before, reordered)
        assertTrue(calculatedTransitionIsValid(reordered, renamed))
        val saved = application.saveModelLifecycle(reorderedSaved, renamed)
        assertEquals(renamed.documents.mapValues { it.value.tabularContent }, saved.documents.mapValues { it.value.tabularContent })
        assertEquals(saved, store.loadWorkbookBundle())
    }

    @Test
    fun `partial binding rename persists associated opaque template and retains historical cells`() = withSqliteStore { store ->
        val base = transitionWorkbook().let { it.removeSheet(it.sheetsInOrder.last().id) }
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val declaration = "=@Input[1]*2"
        val template = BoundModelFormula("=" + StoredFormulaCodec.escape("@Input[1]") + "*2")
        val before = freshlyInstantiated(base.copy(
            dataModels = base.dataModels + (model.id to model.copy(columns = model.columns.map {
                if (it is CalculatedModelColumn) it.copy(formula = declaration) else it
            })),
            documents = base.documents.mapValues { (_, sheet) -> sheet.copy(
                modelColumnBindings = sheet.modelColumnBindings - LIFECYCLE_INPUT,
                modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template),
            ) },
        ))
        store.seedWorkbook(before)
        val renamed = before.copy(
            dataModels = before.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                when (it) {
                    is CalculatedModelColumn -> it.copy(formula = "=@'O''Brien total'[1]*2")
                    else -> (it as ManualModelColumn).copy(name = "O'Brien total")
                }
            }) },
            documents = before.documents.mapValues { (_, sheet) -> sheet.copy(modelFormulaBindings = mapOf(
                LIFECYCLE_OUTPUT to BoundModelFormula("=" + StoredFormulaCodec.escape("@'O''Brien total'[1]") + "*2"),
            )) },
        )
        val saved = DefaultWorkbookApplication(store).saveModelLifecycle(before, renamed)
        assertEquals(saved, store.loadWorkbookBundle())
        assertEquals(before.sheetsInOrder.first().tabularContent.cellContents, saved.sheetsInOrder.first().tabularContent.cellContents)
        val twice = saved.copy(
            dataModels = saved.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                when (it) {
                    is CalculatedModelColumn -> it.copy(formula = "=@Again[1]*2")
                    else -> (it as ManualModelColumn).copy(name = "Again")
                }
            }) },
            documents = saved.documents.mapValues { (_, document) -> document.copy(modelFormulaBindings = mapOf(
                LIFECYCLE_OUTPUT to BoundModelFormula("=" + StoredFormulaCodec.escape("@Again[1]") + "*2"),
            )) },
        )
        val savedTwice = DefaultWorkbookApplication(store).saveModelLifecycle(saved, twice)
        assertEquals(savedTwice, store.loadWorkbookBundle())
        assertEquals(saved.sheetsInOrder.first().tabularContent.cellContents, savedTwice.sheetsInOrder.first().tabularContent.cellContents)
        val forged = twice.copy(documents = twice.documents.mapValues { (_, document) -> document.copy(modelFormulaBindings = mapOf(
            LIFECYCLE_OUTPUT to BoundModelFormula("=" + StoredFormulaCodec.escape("@Wrong[1]") + "*2"),
        )) })
        assertFalse(calculatedTransitionIsValid(saved, forged))
        val sheet = saved.sheetsInOrder.first()
        val row = RowId.generate()
        val appended = materializeDerivedContents(saved.replaceSheet(sheet.copy(content = TabularContent(
            sheet.tabularContent.rows + row, sheet.tabularContent.columns, sheet.tabularContent.cellContents,
        ))))
        assertTrue(calculatedTransitionIsValid(saved, appended))
    }

    @Test
    fun `projected property and ordinary names preserve reordered calculated instances on save`() {
        listOf(false to false, false to true, true to false, true to true).forEach { (ordinary, anchoredColumn) ->
            withSqliteStore { store ->
                val full = transitionWorkbook()
                val base = if (ordinary) full.removeSheet(full.sheetsInOrder.last().id) else full
                val sheet = base.sheetsInOrder.first()
                val input = sheet.modelColumnBindings.getValue(LIFECYCLE_INPUT)
                val target = if (ordinary) ColumnId.generate() else input
                val identity = if (ordinary) target.value else LIFECYCLE_INPUT
                val anchor = if (anchoredColumn) "$" else ""
                val template = projectionBinding(anchor, identity, target, sheet.tabularContent.rows.first())
                val prepared = prepareProjectionWorkbook(base, sheet.id, target, ordinary, anchor)
                val instantiated = freshlyInstantiated(prepared)
                val reordered = instantiated.copy(documents = instantiated.documents.mapValues { (_, document) -> document.copy(content = TabularContent(
                    document.tabularContent.rows.reversed(), document.tabularContent.columns, document.tabularContent.cellContents,
                )) })
                val renamedModel = reordered.dataModels.getValue(LIFECYCLE_MODEL).copy(columns = reordered.dataModels.getValue(LIFECYCLE_MODEL).columns.map {
                    when {
                        it is CalculatedModelColumn -> it.copy(formula = "=@${anchor}Revenue[$1]*2")
                        !ordinary && it.id == LIFECYCLE_INPUT -> (it as ManualModelColumn).copy(name = "Revenue")
                        else -> it
                    }
                })
                val renamed = reordered.copy(dataModels = reordered.dataModels + (renamedModel.id to renamedModel), documents = reordered.documents.mapValues { (_, document) ->
                    document.copy(columnNames = if (ordinary && document.id == sheet.id) mapOf(target.value to "Revenue") else document.columnNames)
                })
                store.seedWorkbook(instantiated)
                val application = DefaultWorkbookApplication(store)
                val reorderedSaved = application.saveModelLifecycle(instantiated, reordered)
                val saved = application.saveModelLifecycle(reorderedSaved, renamed)
                assertEquals(saved, store.loadWorkbookBundle())
                assertEquals(renamed.documents.mapValues { it.value.tabularContent }, saved.documents.mapValues { it.value.tabularContent })
                assertFalse(calculatedTransitionIsValid(reordered, freshlyInstantiated(renamed)))
                assertEquals(template, prepared.documents.getValue(sheet.id).modelFormulaBindings!!.getValue(LIFECYCLE_OUTPUT))
                val edited = renamed.copy(dataModels = renamed.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                    if (it is CalculatedModelColumn) it.copy(formula = it.formula.replace("[$1]", "[$3]")) else it
                }) })
                assertFalse(calculatedTransitionIsValid(reordered, edited))
                assertQuotedNameProjection(renamed, renamedModel, sheet.id, target, ordinary, anchor)
            }
        }
    }

    @Test
    fun `escaped default column rename preserves authority and removes escape`() {
        listOf(false, true).forEach { anchored ->
            val base = transitionWorkbook().let { it.removeSheet(it.sheetsInOrder.last().id) }
            val sheet = base.sheetsInOrder.first()
            val target = ColumnId.generate()
            val anchor = if (anchored) "$" else ""
            val prepared = prepareProjectionWorkbook(base, sheet.id, target, true, anchor)
            val label = ('A' + sheet.tabularContent.columns.size).toString()
            val model = prepared.dataModels.getValue(LIFECYCLE_MODEL)
            val before = freshlyInstantiated(prepared.copy(
                dataModels = prepared.dataModels + (model.id to model.copy(columns = model.columns.map {
                    if (it is CalculatedModelColumn) it.copy(formula = "=@%${anchor}${label}[$1]*2") else it
                })),
                documents = prepared.documents.mapValues { (_, document) -> document.copy(columnNames = emptyMap()) },
            ))
            val renamed = before.copy(
                dataModels = before.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                    if (it is CalculatedModelColumn) it.copy(formula = "=@${anchor}Revenue[$1]*2") else it
                }) },
                documents = before.documents.mapValues { (_, document) -> document.copy(columnNames = mapOf(target.value to "Revenue")) },
            )
            assertTrue(calculatedTransitionIsValid(before, renamed))
            val forged = renamed.copy(dataModels = renamed.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                if (it is CalculatedModelColumn) it.copy(formula = it.formula.replace("*2", "*3")) else it
            }) })
            assertFalse(calculatedTransitionIsValid(before, forged))
        }
    }

    @Test
    fun `canonical default column rename and opaque property rename retain historical instances together`() {
        val base = transitionWorkbook().let { it.removeSheet(it.sheetsInOrder.last().id) }
        val sheet = base.sheetsInOrder.first()
        val target = ColumnId.generate()
        val columnName = ('A' + sheet.tabularContent.columns.size).toString()
        val template = projectionBinding("", target.value, target, sheet.tabularContent.rows.first())
            .copy(content = projectionBinding("", target.value, target, sheet.tabularContent.rows.first()).content.replace("[$", "[").replace("*2", "+" + StoredFormulaCodec.escape("@Input[1]")))
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val before = freshlyInstantiated(base.copy(
            dataModels = base.dataModels + (model.id to model.copy(columns = model.columns.map {
                if (it is CalculatedModelColumn) it.copy(formula = "=@$columnName[1]+@Input[1]") else it
            })),
            documents = base.documents.mapValues { (_, document) -> document.copy(
                modelColumnBindings = document.modelColumnBindings - LIFECYCLE_INPUT,
                modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template),
                content = TabularContent(document.tabularContent.rows, document.tabularContent.columns + target, document.tabularContent.cellContents),
            ) },
        )).let { instantiated -> instantiated.copy(documents = instantiated.documents.mapValues { (_, document) -> document.copy(
            content = TabularContent(document.tabularContent.rows.reversed(), document.tabularContent.columns, document.tabularContent.cellContents),
        ) }) }
        val renamed = before.copy(
            dataModels = before.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
                when (it) {
                    is CalculatedModelColumn -> it.copy(formula = "=@Revenue[1]+@Renamed[1]")
                    else -> (it as ManualModelColumn).copy(name = "Renamed")
                }
            }) },
            documents = before.documents.mapValues { (_, document) -> document.copy(
                columnNames = mapOf(target.value to "Revenue"),
                modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to template.copy(content = template.content.replace(StoredFormulaCodec.escape("@Input[1]"), StoredFormulaCodec.escape("@Renamed[1]")))),
            ) },
        )
        assertTrue(calculatedTransitionIsValid(before, renamed))
        val forged = renamed.copy(dataModels = renamed.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
            if (it is CalculatedModelColumn) it.copy(formula = it.formula.replace("Revenue", "Wrong")) else it
        }) })
        assertFalse(calculatedTransitionIsValid(before, forged))
        val replacement = ColumnId.generate()
        val dangling = renamed.copy(documents = renamed.documents.mapValues { (_, document) -> document.copy(
            columnNames = mapOf(replacement.value to "Revenue"),
            content = TabularContent(document.tabularContent.rows, document.tabularContent.columns.map { if (it == target) replacement else it }, document.tabularContent.cellContents),
        ) })
        // A replacement with the same spelling cannot take over the missing canonical target.
        assertFalse(calculatedTransitionIsValid(before, dangling))
    }

    private fun prepareProjectionWorkbook(
        base: WorkbookState,
        sheetId: SheetId,
        target: ColumnId,
        ordinary: Boolean,
        anchor: String,
    ): WorkbookState {
        val formula = "=@${anchor}Input[$1]*2"
        val model = base.dataModels.getValue(LIFECYCLE_MODEL)
        val updatedModel = model.copy(columns = model.columns.map {
            if (it is CalculatedModelColumn) it.copy(formula = formula)
            else if (ordinary && it.id == LIFECYCLE_INPUT) (it as ManualModelColumn).copy(name = "Other")
            else it
        })
        val documents = base.documents.mapValues { (_, document) ->
            val column = if (document.id == sheetId) target else document.modelColumnBindings.getValue(LIFECYCLE_INPUT)
            val useOrdinaryColumn = ordinary && document.id == sheetId
            val identity = if (useOrdinaryColumn) column.value else LIFECYCLE_INPUT
            val binding = projectionBinding(anchor, identity, column, document.tabularContent.rows.first())
            document.copy(
                modelFormulaBindings = mapOf(LIFECYCLE_OUTPUT to binding),
                columnNames = if (useOrdinaryColumn) mapOf(target.value to "Input") else emptyMap(),
                content = TabularContent(
                    document.tabularContent.rows,
                    document.tabularContent.columns + if (useOrdinaryColumn) listOf(target) else emptyList(),
                    document.tabularContent.cellContents,
                ),
            )
        }
        return base.copy(dataModels = base.dataModels + (model.id to updatedModel), documents = documents)
    }

    private fun projectionBinding(anchor: String, identity: String, column: ColumnId, row: RowId): BoundModelFormula {
        fun hex(value: String) = value.map { it.code.toString(16).padStart(4, '0') }.joinToString("")
        return BoundModelFormula("=@${anchor}~${hex(identity)}~${hex(column.value)}[$${hex(row.value)}]*2")
    }

    private fun assertQuotedNameProjection(
        renamed: WorkbookState,
        renamedModel: DataModel,
        sheetId: SheetId,
        target: ColumnId,
        ordinary: Boolean,
        anchor: String,
    ) {
        val quotedModel = renamedModel.copy(columns = renamedModel.columns.map {
            when {
                it is CalculatedModelColumn -> it.copy(formula = "=@${anchor}'O''Brien total'[$1]*2")
                !ordinary && it.id == LIFECYCLE_INPUT -> (it as ManualModelColumn).copy(name = "O'Brien total")
                else -> it
            }
        })
        val quoted = renamed.copy(dataModels = renamed.dataModels + (renamedModel.id to quotedModel), documents = renamed.documents.mapValues { (_, document) ->
            document.copy(columnNames = if (ordinary && document.id == sheetId) mapOf(target.value to "O'Brien total") else document.columnNames)
        })
        assertTrue(calculatedTransitionIsValid(renamed, quoted))
        val forgedName = quoted.copy(dataModels = quoted.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
            if (it is CalculatedModelColumn) it.copy(formula = "=@${anchor}'Not the target'[$1]*2") else it
        }) })
        assertFalse(calculatedTransitionIsValid(renamed, forgedName))
        val forgedOperator = quoted.copy(dataModels = quoted.dataModels.mapValues { (_, value) -> value.copy(columns = value.columns.map {
            if (it is CalculatedModelColumn) it.copy(formula = it.formula.replace("*2", "+2")) else it
        }) })
        assertFalse(calculatedTransitionIsValid(renamed, forgedOperator))
    }

    @Test
    fun `bound projections refuse dangling and contradictory endpoint identities`() {
        fun h(value: String) = value.map { it.code.toString(16).padStart(4, '0') }.joinToString("")
        val base = transitionWorkbook()
        val original = base.sheetsInOrder.first()
        val sheet = original.copy(name = "Source", modelId = null, modelColumnBindings = emptyMap(), columnNames = emptyMap())
        val target = sheet.tabularContent.columns.first()
        val before = base.replaceSheet(sheet)
        val after = before.replaceSheet(sheet.copy(columnNames = mapOf(target.value to "Revenue")))
        val identity = h(target.value)
        val stored = inlineFormulaReferences("=@~$identity~$identity[#1]", true).single()
        fun project(from: WorkbookState, to: WorkbookState, text: String, targetSheet: SheetId = sheet.id, binding: InlineFormulaReference = stored): String {
            val reference = inlineFormulaReferences(text, false).single()
            return applyFormulaNameEdits(text, boundReferenceNameEdits(from, to, targetSheet, text, reference, binding))
        }
        assertEquals("=@Revenue[1]", project(before, after, "=@A[1]"))
        assertEquals("=@A[1]", project(before.removeSheet(sheet.id), after, "=@A[1]"))
        assertEquals("=@A[1]", project(before, after.removeSheet(sheet.id), "=@A[1]"))
        assertEquals("=@B[1]", project(before, after, "=@B[1]"))
        assertEquals("=@'A'[1]", project(before, after, "=@'A'[1]"))
        assertEquals("=@A", project(before, after, "=@A"))
        val missing = ColumnId.generate().value.let(::h)
        val dangling = inlineFormulaReferences("=@~$missing~$missing[#1]", true).single()
        assertEquals("=@A[1]", project(before, after, "=@A[1]", binding = dangling))
        val wrongProperty = h("different-property")
        val mismatched = inlineFormulaReferences("=@~$wrongProperty~$identity[#1]", true).single()
        assertEquals("=@A[1]", project(before, after, "=@A[1]", binding = mismatched))
        assertEquals("=@Revenue[1]", project(after, after, "=@Revenue[1]"))
        assertEquals("=@%Revenue[1]", project(after, before, "=@%Revenue[1]"))
    }

}
