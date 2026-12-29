package com.sheetspace

/** Persisted instances, not current positions, authorize surviving calculated cells. */
internal fun calculatedTransitionIsValid(current: WorkbookState, updated: WorkbookState): Boolean =
    calculatedTransitionIsValid(current, updated, false)

private fun calculatedTransitionIsValid(current: WorkbookState, updated: WorkbookState, allowNewCanonicalInstances: Boolean): Boolean =
    calculatedTemplatesAreValid(updated) && calculatedOwnershipIsPreserved(current, updated) && updated.documents.values.all { sheet ->
        val model = sheet.modelId?.let(updated.dataModels::get) ?: return@all true
        val calculated = model.columns.filterIsInstance<CalculatedModelColumn>()
        if (calculated.isEmpty()) return@all true
        val previousRows = current.documents[sheet.id]?.tabularContent?.rows?.toSet().orEmpty()
        calculated.all propertyCheck@ { property ->
            val column = sheet.modelColumnBindings[property.id] ?: return@propertyCheck true
            val template = sheet.modelFormulaBindings.orEmpty().getValue(property.id)
            val previous = continuingCalculatedSheet(current, updated, sheet, property, column, template)
            val oldProperty = current.dataModels[sheet.modelId]?.columns?.find { it.id == property.id } as? CalculatedModelColumn
            if (!preservesTemplate(previous, oldProperty, property, template)) return@propertyCheck false
            sheet.tabularContent.rows.withIndex().all rowCheck@ { (rowIndex, row) ->
                val coordinate = CellCoordinate(row, column)
                val actual = sheet.tabularContent.cellContents[coordinate]
                if (allowNewCanonicalInstances && (previous == null || row !in previousRows)) {
                    return@rowCheck actual != null && compatibleCalculatedInstance(template, property.formula, actual)
                }
                val expected = if (previous != null && row in previousRows) {
                    previous.tabularContent.cellContents[coordinate]
                } else {
                    derivedFormulaRaw(template, updated, rowIndex, property.formula, sheet.id.value)
                }
                expected != null && actual == expected
            }
        }
    }

private fun preservesTemplate(previous: SheetDocument?, oldProperty: CalculatedModelColumn?, property: CalculatedModelColumn, template: BoundModelFormula): Boolean =
    previous == null || oldProperty?.formula != property.formula || previous.modelFormulaBindings.orEmpty()[property.id] == template

internal fun calculatedTemplatesAreValid(workbook: WorkbookState): Boolean =
    workbook.documents.values.all { sheet ->
        val model = sheet.modelId?.let(workbook.dataModels::get) ?: return@all true
        val calculated = model.columns.filterIsInstance<CalculatedModelColumn>().filter { it.id in sheet.modelColumnBindings }
        val templates = sheet.modelFormulaBindings ?: return@all calculated.isEmpty()
        templates.keys == calculated.map(ModelColumn::id).toSet() &&
            calculated.all { boundModelTemplateIsValid(templates.getValue(it.id), it.formula) }
    }

internal fun rejectCalculatedOverrides(current: WorkbookState, updated: WorkbookState) =
    rejectCalculatedOverrides(current, updated, false)

internal fun rejectCalculatedOverrides(current: WorkbookState, updated: WorkbookState, allowNewCanonicalInstances: Boolean) {
    if (!calculatedTransitionIsValid(current, updated, allowNewCanonicalInstances)) {
        throw WorkbookApplicationException(WorkbookApplicationError.CALCULATED_CELL_WRITE)
    }
}

/**
 * A client restoring a row supplies its canonical formula instances. The server has no
 * historical axis order to prove a relative row binding, but it can protect the expression,
 * column/property identity and qualifier, while allowing deleted row references to stay broken.
 */
private fun compatibleCalculatedInstance(template: BoundModelFormula, declaration: String, raw: String): Boolean {
    return try {
        val expected = modelFormulaAssociations(template.content, declaration) ?: return false
        val actual = modelFormulaAssociations(raw, declaration) ?: return false
        expected.zip(actual).all { (source, instance) ->
            val bound = source.stored
            val stored = instance.stored
            stored == null || (bound != null && stored.qualifier == bound.qualifier &&
                stored.endpoints.zip(bound.endpoints).all { (a, b) -> a.column == b.column && a.property == b.property })
        }
    } catch (_: IllegalArgumentException) {
        false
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

private fun continuingCalculatedSheet(
    current: WorkbookState,
    updated: WorkbookState,
    sheet: SheetDocument,
    property: CalculatedModelColumn,
    column: ColumnId,
    template: BoundModelFormula,
): SheetDocument? {
    val previous = current.documents[sheet.id] ?: return null
    if (previous.modelId != sheet.modelId || previous.modelColumnBindings[property.id] != column) return null
    val model = current.dataModels[sheet.modelId] ?: return null
    val declaration = model.columns.find { it.id == property.id }
    if (declaration !is CalculatedModelColumn) return null
    if (declaration.formula == property.formula) return previous
    val oldTemplate = previous.modelFormulaBindings.orEmpty()[property.id] ?: return null
    if (!boundModelTemplateIsValid(oldTemplate, declaration.formula)) return null
    val content = oldTemplate.content
    val edits = renameOnlyEdits(current, updated, sheet, model, declaration.formula, content) ?: return null
    val projected = applyFormulaNameEdits(declaration.formula, edits) == property.formula &&
        projectOpaqueModelTemplate(content, declaration.formula, edits) == template.content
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
