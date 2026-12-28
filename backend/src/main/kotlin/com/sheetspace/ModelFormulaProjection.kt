package com.sheetspace

internal data class FormulaNameEdit(val start: Int, val end: Int, val text: String)

internal fun applyFormulaNameEdits(text: String, edits: List<FormulaNameEdit>): String =
    edits.sortedByDescending { it.start }.fold(text) { result, edit ->
        result.substring(0, edit.start) + edit.text + result.substring(edit.end)
    }

internal fun projectOpaqueModelTemplate(content: String, declaration: String, edits: List<FormulaNameEdit>): String? {
    val associations = modelFormulaAssociations(content, declaration) ?: return null
    val replacements = associations.mapNotNull { association ->
        if (association.stored != null) return@mapNotNull null
        val reference = association.declaration
        val matching = edits.filter { it.start >= reference.start && it.end <= reference.end }
        if (matching.isEmpty()) return@mapNotNull null
        val relative = matching.map { FormulaNameEdit(it.start - reference.start, it.end - reference.start, it.text) }
        val source = declaration.substring(reference.start, reference.end)
        FormulaNameEdit(association.start, association.end, StoredFormulaCodec.escape(applyFormulaNameEdits(source, relative)))
    }
    return applyFormulaNameEdits(content, replacements)
}

internal data class NamedColumnTarget(val column: String, val name: String, val propertyId: String?)

internal fun namedColumnTargets(workbook: WorkbookState, sheet: SheetDocument): List<NamedColumnTarget> {
    val properties = sheet.modelId?.let(workbook.dataModels::get)?.columns.orEmpty()
    val bound = properties.mapNotNull { property ->
        sheet.modelColumnBindings[property.id]?.takeIf { it in sheet.tabularContent.columns }?.let { NamedColumnTarget(it.value, property.name, property.id) }
    }
    return bound + sheet.columnNames.mapNotNull { (column, name) ->
        if (ColumnId(column) in sheet.tabularContent.columns && bound.none { it.column == column }) NamedColumnTarget(column, name, null) else null
    }
}

internal fun projectedColumnToken(workbook: WorkbookState, sheet: SheetDocument, column: String): String? {
    val index = sheet.tabularContent.columns.indexOfFirst { it.value == column }
    if (index < 0) return null
    val names = namedColumnTargets(workbook, sheet)
    val name = names.find { it.column == column }?.name
    if (name != null) return if (Regex("[A-Za-z][A-Za-z0-9_]*").matches(name)) name else "'${name.replace("'", "''")}'"
    var number = index + 1
    val label = buildString {
        while (number > 0) {
            number--
            append('A' + number % 26)
            number /= 26
        }
    }.reversed()
    return (if (names.any { it.name == label }) "%" else "") + label
}

internal fun columnTokenEdit(endpoint: InlineFormulaEndpoint, declaration: String, token: String): FormulaNameEdit =
    FormulaNameEdit(endpoint.start, endpoint.columnNameEnd(declaration),
        (if (token.startsWith("%")) "%" else "") + (if (endpoint.columnAnchor) "$" else "") + token.removePrefix("%"))

internal fun renamedDeclarationEdits(before: WorkbookState, after: WorkbookState, model: DataModel, declaration: String): List<FormulaNameEdit> =
    inlineFormulaReferences(declaration, false).flatMap { reference ->
        reference.endpoints.mapIndexedNotNull { index, endpoint ->
            val token = resolveProjectedToken(before, after, model, reference.qualifier, endpoint, declaration, index > 0) ?: return@mapIndexedNotNull null
            val edit = columnTokenEdit(endpoint, declaration, token)
            if (declaration.substring(edit.start, edit.end) == edit.text) null else edit
        }
    }

private fun resolveProjectedToken(before: WorkbookState, after: WorkbookState, model: DataModel, qualifier: String?, endpoint: InlineFormulaEndpoint, declaration: String, rangeEndpoint: Boolean): String? {
    val name = endpoint.column
    if (qualifier == null) {
        if (endpoint.escaped) return null
        val property = model.columns.find { it.name == name } ?: return null
        val next = after.dataModels[model.id]?.columns?.find { it.id == property.id }?.name ?: return null
        return if (Regex("[A-Za-z][A-Za-z0-9_]*").matches(next)) next else "'${next.replace("'", "''")}'"
    }
    val sheet = before.documents.values.find { it.name == qualifier } ?: return null
    val next = after.documents[sheet.id] ?: return null
    val named = resolveNamedTarget(before, sheet, name, endpoint.escaped)
    if (named != null) {
        val (column, propertyId) = named
        if (propertyId.isNotEmpty() && (next.modelId != sheet.modelId || next.modelColumnBindings[propertyId]?.value != column ||
                after.dataModels[next.modelId]?.columns?.none { it.id == propertyId } != false)) return null
        return projectedColumnToken(after, next, column)
    }
    return resolvePositionalTarget(before, after, sheet, next, endpoint, declaration, rangeEndpoint)
}

private fun resolveNamedTarget(before: WorkbookState, sheet: SheetDocument, name: String, escaped: Boolean): Pair<String, String>? {
    if (escaped) return null
    return namedColumnTargets(before, sheet).find { it.name == name }?.let { it.column to it.propertyId.orEmpty() }
}

private fun resolvePositionalTarget(before: WorkbookState, after: WorkbookState, sheet: SheetDocument, next: SheetDocument, endpoint: InlineFormulaEndpoint, declaration: String, rangeEndpoint: Boolean): String? {
    val name = endpoint.column
    if ((!rangeEndpoint && !declaration.substring(endpoint.columnNameEnd(declaration), endpoint.end).contains('[')) || declaration[endpoint.columnNameStart] == '\'' || !Regex("[A-Za-z]+").matches(name)) return null
    val label = name.uppercase()
    val index = label.fold(0L) { acc, c -> (acc * 26 + (c - 'A' + 1)).coerceAtMost(Int.MAX_VALUE.toLong()) } - 1
    val id = sheet.tabularContent.columns.getOrNull(index.toInt())?.value ?: return null
    if (sheet.columnNames.containsKey(id) || sheet.modelId?.let(before.dataModels::get)?.columns.orEmpty().any { sheet.modelColumnBindings[it.id]?.value == id }) return null
    return projectedColumnToken(after, next, id)
}
