package com.sheetspace

/** Persist reference identities, not evaluated formula values. */
internal fun bindFunctionBody(
    workbook: WorkbookState,
    caller: SheetId,
    definition: CustomFunction,
    retained: Map<Int, String> = emptyMap(),
    excludedQualifiedSheetId: SheetId? = null,
): String {
    val source = definition.body
    val references = functionReferences(definition).associateBy { it.start }
    return buildString {
        var cursor = 0
        var quoted = false
        while (cursor < source.length) {
            val reference = references[cursor]
            val character = source[cursor]
            when {
                reference != null -> {
                    val sheet = targetSheet(workbook, caller, reference, excludedQualifiedSheetId)
                    val edit = referenceBindingEdit(workbook, sheet, source, reference, retained[cursor])
                    append(edit.text)
                    cursor = edit.end
                }
                character == '"' -> {
                    append(character)
                    cursor++
                    if (quoted && source.getOrNull(cursor) == '"') { append('"'); cursor++ } else quoted = !quoted
                }
                !quoted && (character == '@' && !parameterAt(definition, cursor) || source.startsWith("~{", cursor)) -> {
                    append(StoredFormulaCodec.escape(character.toString()))
                    cursor++
                }
                else -> { append(character); cursor++ }
            }
        }
    }
}

private fun functionReferences(definition: CustomFunction): List<InlineFormulaReference> =
    inlineFormulaReferences(definition.body, false).filter { reference ->
        !parameterAt(definition, reference.start) && completeReferenceStart(definition.body, reference.start) && definition.body.substring(reference.end).trimStart().firstOrNull().let { next ->
            next == null || next in "+-*/=<>),"
        }
    }

private fun completeReferenceStart(source: String, start: Int): Boolean {
    val previous = source.substring(0, start).trimEnd().last()
    return previous in "+-*/=<>(," || source[start - 1].isWhitespace() && previous !in ":!@\$[]'"
}

private fun parameterAt(definition: CustomFunction, start: Int): Boolean {
    val match = Regex("@([A-Za-z][A-Za-z0-9_]*)").find(definition.body, start)?.takeIf { it.range.first == start } ?: return false
    val next = definition.body.substring(match.range.last + 1).trimStart().firstOrNull()
    return next !in listOf('!', '[', ':') && definition.parameters.any { it.name.equals(match.groupValues[1], ignoreCase = true) }
}

private fun targetSheet(workbook: WorkbookState, caller: SheetId, reference: InlineFormulaReference, excluded: SheetId?): SheetDocument? =
    if (reference.qualifier == null) workbook.findSheet(caller) else workbook.documents.values.find { it.id != excluded && it.name == reference.qualifier }

private fun referenceBindingEdit(workbook: WorkbookState, sheet: SheetDocument?, source: String, reference: InlineFormulaReference, retained: String?): FormulaNameEdit {
    if (retained != null) return FormulaNameEdit(reference.start, reference.end, retained)
    if (!publicReferenceSyntax(workbook, sheet, source, reference)) return FormulaNameEdit(reference.start, reference.start + 1, StoredFormulaCodec.escape("@"))
    val binding = bindReference(workbook, sheet, reference) ?: StoredFormulaCodec.escape(source.substring(reference.start, reference.end))
    return FormulaNameEdit(reference.start, reference.end, binding)
}

private fun publicReferenceSyntax(workbook: WorkbookState, sheet: SheetDocument?, source: String, reference: InlineFormulaReference): Boolean {
    val names = sheet?.let { namedColumnTargets(workbook, it) }.orEmpty()
    return reference.endpoints.withIndex().all { (index, endpoint) ->
        val quoted = source[endpoint.columnNameStart] == '\''
        val named = !endpoint.escaped && (quoted || names.any { it.name == endpoint.column })
        val bareProperty = index == 0 && endpoint.property != null && !endpoint.escaped
        named || bareProperty || Regex("[A-Za-z]+").matches(endpoint.column)
    }
}

private fun bindReference(workbook: WorkbookState, sheet: SheetDocument?, reference: InlineFormulaReference): String? {
    if (sheet == null) return null
    val endpoints = reference.endpoints.map { bindEndpoint(workbook, sheet, it) ?: return null }
    return "@" + (if (reference.qualifier == null) "" else "${sheet.id.value}!") + endpoints.joinToString(":")
}

private fun bindEndpoint(workbook: WorkbookState, sheet: SheetDocument, endpoint: InlineFormulaEndpoint): String? {
    val names = namedColumnTargets(workbook, sheet)
    val named = names.find { !endpoint.escaped && it.name == endpoint.column }
    val column = named?.column ?: positionalColumn(sheet, endpoint, names) ?: return null
    val row = when {
        endpoint.open -> "1"
        endpoint.positional -> endpoint.row
        else -> endpoint.row.toLong().takeIf { it <= Int.MAX_VALUE }?.let { sheet.tabularContent.rows.getOrNull(it.toInt() - 1)?.value } ?: return null
    }
    return formatInlineEndpoint(endpoint.copy(column = column, property = named?.let { it.propertyId ?: it.column }), row)
}

private fun positionalColumn(sheet: SheetDocument, endpoint: InlineFormulaEndpoint, names: List<NamedColumnTarget>): String? {
    if (endpoint.property != null && !endpoint.open || !Regex("[A-Za-z]+").matches(endpoint.column)) return null
    val index = endpoint.column.uppercase().fold(0L) { acc, c -> (acc * 26 + (c - 'A' + 1)).coerceAtMost(Int.MAX_VALUE.toLong()) } - 1
    return sheet.tabularContent.columns.getOrNull(index.toInt())?.value?.takeIf { column -> names.none { it.column == column } }
}

/** Pair retained references by unchanged spelling and occurrence, including unresolved ones. */
internal fun retainFunctionReferences(previous: CustomFunction, binding: String, next: CustomFunction): Map<Int, String> {
    val old = functionReferences(previous).associateBy { it.start }
    val canonical = inlineFormulaReferences(binding, true).map { OpaqueFormulaText(it.start, it.end, "") }
    val replacements = (canonical + StoredFormulaCodec.opaqueText(binding)).sortedBy { it.start }
    val occurrences = mutableMapOf<String, ArrayDeque<String>>()
    var storedCursor = 0
    var rawCursor = 0
    for (replacement in replacements) {
        rawCursor += replacement.start - storedCursor
        val reference = old[rawCursor]
        val length = replacement.text.length.takeIf { it > 0 } ?: reference?.let { it.end - it.start } ?: 0
        if (reference != null && length == reference.end - reference.start) {
            val token = previous.body.substring(reference.start, reference.end)
            occurrences.getOrPut(token) { ArrayDeque() }.addLast(binding.substring(replacement.start, replacement.end))
        }
        rawCursor += length
        storedCursor = replacement.end
    }
    return functionReferences(next).mapNotNull { reference ->
        occurrences[next.body.substring(reference.start, reference.end)]?.removeFirstOrNull()?.let { reference.start to it }
    }.toMap()
}
