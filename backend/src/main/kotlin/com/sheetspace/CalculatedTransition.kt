package com.sheetspace

/** Persisted instances, not current positions, authorize surviving calculated cells. */
internal fun calculatedTransitionIsValid(current: WorkbookState, updated: WorkbookState): Boolean =
    calculatedTransitionIsValid(current, updated, StoredCalculatedTemplates)

internal interface CalculatedTemplates<T> {
    fun templates(sheet: SheetDocument): Map<String, T>?
    fun valid(template: T, declaration: String): Boolean
    fun derive(template: T, workbook: WorkbookState, rowIndex: Int, declaration: String, sheetId: String): String
    fun content(template: T): String
}

internal object StoredCalculatedTemplates : CalculatedTemplates<BoundModelFormula> {
    override fun content(template: BoundModelFormula) = template.content
    override fun templates(sheet: SheetDocument) = sheet.modelFormulaBindings
    override fun valid(template: BoundModelFormula, declaration: String) = preparedModelTemplateIsValid(template, declaration)
    override fun derive(template: BoundModelFormula, workbook: WorkbookState, rowIndex: Int, declaration: String, sheetId: String) = derivedFormulaRaw(template, workbook, rowIndex, declaration, sheetId)
}

internal fun rejectCalculatedOverrides(current: WorkbookState, updated: WorkbookState) =
    rejectCalculatedOverrides(current, updated, StoredCalculatedTemplates)

internal fun <T> calculatedTransitionIsValid(current: WorkbookState, updated: WorkbookState, rules: CalculatedTemplates<T>): Boolean =
    calculatedTemplatesAreValid(updated, rules) && calculatedOwnershipIsPreserved(current, updated) && updated.documents.values.all { sheet ->
        val model = sheet.modelId?.let(updated.dataModels::get) ?: return@all true
        model.columns.filterIsInstance<CalculatedModelColumn>().all propertyCheck@ { property ->
            val column = sheet.modelColumnBindings[property.id] ?: return@propertyCheck true
            val template = rules.templates(sheet).orEmpty().getValue(property.id)
            val previous = continuingCalculatedSheet(current, updated, sheet, property, column, template, rules)
            val oldProperty = current.dataModels[sheet.modelId]?.columns?.find { it.id == property.id } as? CalculatedModelColumn
            if (previous != null && oldProperty?.formula == property.formula && rules.templates(previous).orEmpty()[property.id] != template) return@propertyCheck false
            sheet.tabularContent.rows.withIndex().all { (rowIndex, row) ->
                val coordinate = CellCoordinate(row, column)
                val expected = if (previous != null && row in previous.tabularContent.rows) {
                    previous.tabularContent.cellContents[coordinate]
                } else {
                    rules.derive(template, updated, rowIndex, property.formula, sheet.id.value)
                }
                expected != null && sheet.tabularContent.cellContents[coordinate] == expected
            }
        }
    }

internal fun <T> calculatedTemplatesAreValid(workbook: WorkbookState, rules: CalculatedTemplates<T>): Boolean =
    workbook.documents.values.all { sheet ->
        val model = sheet.modelId?.let(workbook.dataModels::get) ?: return@all true
        val calculated = model.columns.filterIsInstance<CalculatedModelColumn>().filter { it.id in sheet.modelColumnBindings }
        val templates = rules.templates(sheet) ?: return@all calculated.isEmpty()
        templates.keys == calculated.map(ModelColumn::id).toSet() &&
            calculated.all { rules.valid(templates.getValue(it.id), it.formula) }
    }

internal fun preparedCalculatedTemplates(templates: (SheetDocument) -> Map<String, PreparedModelFormula>?) =
    object : CalculatedTemplates<PreparedModelFormula> {
        override fun content(template: PreparedModelFormula) = template.content
        override fun templates(sheet: SheetDocument) = templates(sheet)
        override fun valid(template: PreparedModelFormula, declaration: String) = preparedModelTemplateIsValid(template, declaration)
        override fun derive(template: PreparedModelFormula, workbook: WorkbookState, rowIndex: Int, declaration: String, sheetId: String) =
            derivedPreparedFormulaRaw(template, workbook, rowIndex, declaration, sheetId)
    }

internal fun <T> retainDeclaredCalculatedTemplates(
    model: DataModel,
    templates: Map<String, T>?,
    matches: (T, String) -> Boolean,
): Map<String, T>? = templates?.filter { (propertyId, template) ->
    model.columns.any { it.id == propertyId && it is CalculatedModelColumn && matches(template, it.formula) }
}

internal fun <T> rejectCalculatedOverrides(current: WorkbookState, updated: WorkbookState, rules: CalculatedTemplates<T>) {
    if (!calculatedTransitionIsValid(current, updated, rules)) {
        throw WorkbookApplicationException(WorkbookApplicationError.CALCULATED_CELL_WRITE)
    }
}

private fun calculatedOwnershipIsPreserved(current: WorkbookState, updated: WorkbookState): Boolean =
    current.documents.values.all { previous ->
        val sheet = updated.documents[previous.id] ?: return@all true
        if (previous.modelId != sheet.modelId) return@all true
        val beforeModel = current.dataModels[previous.modelId] ?: return@all true
        val afterModel = updated.dataModels[sheet.modelId] ?: return@all true
        val calculatedIds = afterModel.columns.filterIsInstance<CalculatedModelColumn>().map { it.id }.toSet()
        beforeModel.columns.filterIsInstance<CalculatedModelColumn>().all propertyCheck@ { property ->
            val column = previous.modelColumnBindings[property.id] ?: return@propertyCheck true
            property.id !in calculatedIds || sheet.modelColumnBindings[property.id] == column
        }
    }

private fun <T> continuingCalculatedSheet(
    current: WorkbookState,
    updated: WorkbookState,
    sheet: SheetDocument,
    property: CalculatedModelColumn,
    column: ColumnId,
    template: T,
    rules: CalculatedTemplates<T>,
): SheetDocument? {
    val previous = current.documents[sheet.id] ?: return null
    if (previous.modelId != sheet.modelId || previous.modelColumnBindings[property.id] != column) return null
    val model = current.dataModels[sheet.modelId] ?: return null
    val declaration = model.columns.find { it.id == property.id }
    if (declaration !is CalculatedModelColumn) return null
    if (declaration.formula == property.formula) return previous
    val oldTemplate = rules.templates(previous).orEmpty()[property.id] ?: return null
    if (!rules.valid(oldTemplate, declaration.formula)) return null
    val content = rules.content(oldTemplate)
    val edits = renameOnlyEdits(current, updated, sheet, model, declaration.formula, content) ?: return null
    val projected = applyFormulaNameEdits(declaration.formula, edits) == property.formula &&
        projectOpaqueModelTemplate(content, declaration.formula, edits) == rules.content(template)
    return if (projected) previous else null
}

private fun renameOnlyEdits(
    current: WorkbookState,
    updated: WorkbookState,
    sheet: SheetDocument,
    model: DataModel,
    declaration: String,
    content: String,
): List<FormulaNameEdit>? {
    val associations = modelFormulaAssociations(content, declaration) ?: return null
    val lexicalEdits = renamedDeclarationEdits(current, updated, model, declaration)
    val edits = mutableListOf<FormulaNameEdit>()
    for (association in associations) {
        val stored = association.stored
        if (stored == null) {
            edits.addAll(lexicalEdits.filter { it.start >= association.declaration.start && it.end <= association.declaration.end })
            continue
        }
        edits.addAll(boundReferenceNameEdits(current, updated, sheet.id, declaration, association.declaration, stored))
    }
    return edits
}

internal fun boundReferenceNameEdits(
    current: WorkbookState,
    updated: WorkbookState,
    sheetId: SheetId,
    declaration: String,
    reference: InlineFormulaReference,
    stored: InlineFormulaReference,
): List<FormulaNameEdit> {
    val targetId = SheetId(stored.qualifier ?: sheetId.value)
    val oldSheet = current.documents[targetId] ?: return emptyList()
    val newSheet = updated.documents[targetId] ?: return emptyList()
    return reference.endpoints.mapIndexedNotNull { index, endpoint ->
        val target = stored.endpoints[index]
        val oldToken = projectedEndpointToken(current, oldSheet, target) ?: return@mapIndexedNotNull null
        val newToken = projectedEndpointToken(updated, newSheet, target) ?: return@mapIndexedNotNull null
        if (!matchesBoundEndpoint(current, oldSheet, target, oldToken, declaration, endpoint, index)) return@mapIndexedNotNull null
        val edit = columnTokenEdit(endpoint, declaration, newToken)
        if (declaration.substring(edit.start, edit.end) == edit.text) null else edit
    }
}

private fun matchesBoundEndpoint(
    workbook: WorkbookState,
    sheet: SheetDocument,
    target: InlineFormulaEndpoint,
    token: String,
    declaration: String,
    endpoint: InlineFormulaEndpoint,
    index: Int,
): Boolean {
    val name = token.removePrefix("%").removeSurrounding("'").replace("''", "'")
    val named = sheet.columnNames.containsKey(target.column) ||
        sheet.modelId?.let(workbook.dataModels::get)?.columns.orEmpty().any {
            sheet.modelColumnBindings[it.id]?.value == target.column
        }
    if (named) return !endpoint.escaped && name == endpoint.column
    val quoted = declaration[endpoint.columnNameStart] == '\''
    val hasRow = declaration.substring(endpoint.columnNameEnd(declaration), endpoint.end).contains('[')
    return !quoted && (hasRow || index != 0) && Regex("[A-Za-z]+").matches(endpoint.column) &&
        name.equals(endpoint.column, ignoreCase = true)
}

private fun projectedEndpointToken(workbook: WorkbookState, document: SheetDocument, target: InlineFormulaEndpoint): String? {
    val property = document.modelId?.let(workbook.dataModels::get)?.columns?.find {
        document.modelColumnBindings[it.id]?.value == target.column
    }
    if (target.property != null && target.property != (property?.id ?: target.column)) return null
    return projectedColumnToken(workbook, document, target.column)
}
