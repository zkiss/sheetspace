package com.sheetspace

import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeParseException

private val numberLiteral = Regex("-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
private val dateLiteral = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")
private val timeLiteral = Regex("[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\\.[0-9]{1,9})?)?")

/** Unknown formula results are deliberately deferred to the UI calculation engine. */
internal fun matchesStaticType(content: String, expected: ModelColumnType): Boolean {
    if (content.isEmpty()) return true
    val actual = if (content.startsWith('=')) formulaLiteralType(content.drop(1).trim()) else literalType(content)
    return actual == null || actual == expected || actual == ModelColumnType.INT && expected == ModelColumnType.FLOAT
}

private fun formulaLiteralType(expression: String): ModelColumnType? = when {
    isTextLiteral(expression) -> ModelColumnType.STRING
    expression.equals("true", true) || expression.equals("false", true) -> ModelColumnType.BOOLEAN
    else -> numericType(expression)
}

private fun literalType(content: String): ModelColumnType {
    if (isTextLiteral(content)) return ModelColumnType.STRING
    if (content.startsWith("@date:") && validDate(content.removePrefix("@date:"))) return ModelColumnType.DATE
    if (content.startsWith("@datetime:") && validDateTime(content.removePrefix("@datetime:"))) return ModelColumnType.DATETIME
    val trimmed = content.trim()
    if (trimmed.equals("true", true) || trimmed.equals("false", true)) return ModelColumnType.BOOLEAN
    return numericType(trimmed) ?: ModelColumnType.STRING
}

private fun isTextLiteral(content: String): Boolean {
    if (content.length < 2 || content.first() != '"' || content.last() != '"') return false
    var index = 1
    while (index < content.lastIndex) {
        if (content[index] == '"') {
            if (index + 1 >= content.lastIndex || content[index + 1] != '"') return false
            index++
        }
        index++
    }
    return true
}

private fun numericType(content: String): ModelColumnType? {
    if (!numberLiteral.matches(content)) return null
    val number = content.toDoubleOrNull()?.takeIf(Double::isFinite) ?: return null
    return if (number % 1.0 == 0.0) ModelColumnType.INT else ModelColumnType.FLOAT
}

private fun validDate(content: String): Boolean = dateLiteral.matches(content) && try {
    LocalDate.parse(content).year > 0
} catch (_: DateTimeParseException) {
    false
}

private fun validDateTime(content: String): Boolean {
    val parts = content.split(' ')
    if (parts.size != 2 || !validDate(parts[0]) || !timeLiteral.matches(parts[1])) return false
    return try {
        LocalTime.parse(parts[1])
        true
    } catch (_: DateTimeParseException) {
        false
    }
}
