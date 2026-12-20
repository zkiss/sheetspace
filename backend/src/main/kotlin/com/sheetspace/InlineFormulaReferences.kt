package com.sheetspace

internal data class InlineFormulaEndpoint(val start: Int, val end: Int, val columnAnchor: Boolean, val rowAnchor: Boolean, val column: String, val row: String, val property: String? = null)
internal data class InlineFormulaReference(val start: Int, val end: Int, val qualifier: String?, val endpoints: List<InlineFormulaEndpoint>)

/** Small boundary scanner for declaration association, not a calculation parser. */
internal fun inlineFormulaReferences(text: String, stored: Boolean): List<InlineFormulaReference> {
    val result = mutableListOf<InlineFormulaReference>()
    val opaque = if (stored) StoredFormulaCodec.opaqueText(text) else emptyList()
    var index = 0
    var quoted = false
    while (index < text.length) {
        val raw = opaque.firstOrNull { it.start == index }
        if (raw != null) { index = raw.end; continue }
        if (text[index] == '"') {
            if (quoted && text.getOrNull(index + 1) == '"') index++ else quoted = !quoted
        } else if (!quoted && text[index] == '@') {
            val reference = readInlineReference(text, index, stored)
            if (reference != null) { result.add(reference); index = reference.end; continue }
        }
        index++
    }
    return result
}

private fun readInlineReference(text: String, start: Int, stored: Boolean): InlineFormulaReference? {
    var cursor = start + 1
    val qualifierMatch = Regex("(?:'((?:[^']|'')*)'|([A-Za-z0-9_:.\\-]+))!").find(text, cursor)?.takeIf { it.range.first == cursor }
    val qualifier = qualifierMatch?.let { it.groups[1]?.value?.replace("''", "'") ?: it.groupValues[2] }
    if (qualifierMatch != null) cursor = qualifierMatch.range.last + 1
    val first = readInlineEndpoint(text, cursor, stored) ?: return null
    cursor = first.end
    val after = text.substring(cursor).takeWhile(Char::isWhitespace).length + cursor
    val second = if (text.getOrNull(after) == ':') {
        cursor = after + 1
        while (text.getOrNull(cursor)?.isWhitespace() == true) cursor++
        readInlineEndpoint(text, cursor, stored) ?: return null
    } else null
    if (second != null) cursor = second.end
    if (stored && second != null && (first.property != null) != (second.property != null)) return null
    return InlineFormulaReference(start, cursor, qualifier, listOfNotNull(first, second))
}

private fun readInlineEndpoint(text: String, start: Int, stored: Boolean): InlineFormulaEndpoint? {
    val expression = if (stored) "(\\$?)(?:~([0-9a-f]+)~([0-9a-f]+)|([A-Za-z0-9_:\\-]+))\\[(\\$?)([A-Za-z0-9_:\\-]+)]"
        else "(\\$?)(?:'((?:[^']|'')*)'|([A-Za-z][A-Za-z0-9_]*))(?:\\[(\\$?)([1-9][0-9]*)])?"
    val match = Regex(expression).find(text, start)?.takeIf { it.range.first == start } ?: return null
    val end = match.range.last + 1
    return if (stored) readStoredEndpoint(match.groupValues, start, end) else readDeclaredEndpoint(match.groupValues, start, end)
}

private fun readStoredEndpoint(groups: List<String>, start: Int, end: Int): InlineFormulaEndpoint? {
    val named = groups[2].isNotEmpty()
    val column = if (named) decodeStoredCoordinate(groups[3]) ?: return null else groups[4]
    val row = if (named) decodeStoredCoordinate(groups[6]) ?: return null else groups[6]
    if (!named && Regex("[A-Za-z]+").matches(column)) return null
    val property = if (named) decodeStoredCoordinate(groups[2]) ?: return null else null
    return InlineFormulaEndpoint(start, end, groups[1].isNotEmpty(), groups[5].isNotEmpty(), column, row, property)
}

private fun decodeStoredCoordinate(value: String): String? {
    if (value.length % 4 != 0 || value.isEmpty() || !Regex("[0-9a-f]+").matches(value)) return null
    return value.chunked(4).map { it.toInt(16).toChar() }.joinToString("")
}

private fun readDeclaredEndpoint(groups: List<String>, start: Int, end: Int): InlineFormulaEndpoint? {
    if (groups[5].isNotEmpty() && groups[5].toLongOrNull()?.let { it <= 9007199254740991L } != true) return null
    val column = groups[2].replace("''", "'").ifEmpty { groups[3] }
    val property = if (groups[2].isNotEmpty() || groups[5].isEmpty()) column else null
    return InlineFormulaEndpoint(start, end, groups[1].isNotEmpty(), groups[4].isNotEmpty(), column, groups[5].ifEmpty { "1" }, property)
}

internal val InlineFormulaEndpoint.columnNameStart: Int get() = start + if (columnAnchor) 1 else 0

internal fun InlineFormulaEndpoint.columnNameEnd(text: String): Int {
    val start = columnNameStart
    if (text[start] != '\'') return start + column.length
    var cursor = start + 1
    while (cursor < text.length) {
        if (text[cursor++] == '\'') {
            if (text.getOrNull(cursor) != '\'') break
            cursor++
        }
    }
    return cursor
}
