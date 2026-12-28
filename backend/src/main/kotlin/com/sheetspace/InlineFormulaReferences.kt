package com.sheetspace

internal data class InlineFormulaEndpoint(val start: Int, val end: Int, val columnAnchor: Boolean, val rowAnchor: Boolean, val column: String, val row: String, val property: String? = null, val positional: Boolean = false, val open: Boolean = false, val escaped: Boolean = false, val markedOpen: Boolean = false)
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
    val qualifierMatch = Regex("(?:'((?:[^']|'')*)'|([A-Za-z0-9_:.\\-]+|#REF))\\s*!\\s*").find(text, cursor)?.takeIf { it.range.first == cursor }
    val qualifier = qualifierMatch?.let { it.groups[1]?.value?.replace("''", "'") ?: it.groupValues[2] }
    if (qualifierMatch != null) cursor = qualifierMatch.range.last + 1
    val first = (readInlineEndpoint(text, cursor, stored) ?: return null).copy(open = false)
    cursor = first.end
    val after = text.substring(cursor).takeWhile(Char::isWhitespace).length + cursor
    val second = if (text.getOrNull(after) == ':') {
        cursor = after + 1
        while (text.getOrNull(cursor)?.isWhitespace() == true) cursor++
        readInlineEndpoint(text, cursor, stored) ?: return null
    } else null
    if (second != null) cursor = second.end
    if (stored && second?.open == true && !second.markedOpen && first.property == null && second.property == second.column) {
        return InlineFormulaReference(start, cursor, qualifier, listOf(first, second.copy(property = null)))
    }
    return InlineFormulaReference(start, cursor, qualifier, listOfNotNull(first, second))
}

private fun readInlineEndpoint(text: String, start: Int, stored: Boolean): InlineFormulaEndpoint? {
    val expression = if (stored) """(\$?)(?:~(n?)([0-9a-f]*)~([0-9a-f]+)|([A-Za-z0-9_:\-]+))(?:\[(#?)(\$?)([A-Za-z0-9_:\-]+)])?"""
        else """(%?)(\$?)(?:'((?:[^']|'')*)'|([A-Za-z][A-Za-z0-9_]*))(?:\[(#?)(\$?)([1-9][0-9]*)])?"""
    val match = Regex(expression).find(text, start)?.takeIf { it.range.first == start } ?: return null
    val g = match.groupValues
    val end = match.range.last + 1
    return if (stored) readStoredEndpoint(start, end, g) else readPublicEndpoint(start, end, g)
}

private fun readPublicEndpoint(start: Int, end: Int, g: List<String>): InlineFormulaEndpoint? {
    if (g[7].isNotEmpty() && g[7].toLongOrNull()?.let { it <= 9007199254740991L } != true) return null
    val column = g[3].replace("''", "'").ifEmpty { g[4] }
    val property = if (g[3].isNotEmpty() || g[7].isEmpty()) column else null
    return InlineFormulaEndpoint(start, end, g[2].isNotEmpty(), g[6].isNotEmpty(), column, g[7].ifEmpty { "1" }, property, g[5].isNotEmpty(), g[7].isEmpty(), g[1].isNotEmpty())
}

private fun readStoredEndpoint(start: Int, end: Int, g: List<String>): InlineFormulaEndpoint? {
    val encoded = g[4].isNotEmpty()
    val column = if (encoded) decodeStoredCoordinate(g[4]) ?: return null else g[5]
    val open = g[8].isEmpty()
    if (!encoded && (open || Regex("[A-Za-z]+").matches(column))) return null
    val positional = g[6].isNotEmpty()
    val row = if (open) "1" else if (encoded && !positional) decodeStoredCoordinate(g[8]) ?: return null else g[8]
    val property = if (encoded && g[3].isNotEmpty()) decodeStoredCoordinate(g[3]) ?: return null else null
    return InlineFormulaEndpoint(start, end, g[1].isNotEmpty(), g[7].isNotEmpty(), column, row, property, positional, open, false, g[2].isNotEmpty())
}

private fun decodeStoredCoordinate(value: String): String? {
    if (value.length % 4 != 0 || value.isEmpty() || !Regex("[0-9a-f]+").matches(value)) return null
    return value.chunked(4).map { it.toInt(16).toChar() }.joinToString("")
}

internal val InlineFormulaEndpoint.columnNameStart: Int get() = start + (if (escaped) 1 else 0) + (if (columnAnchor) 1 else 0)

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
