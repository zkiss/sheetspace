package com.sheetspace

/** Checks the exact operation scope against transaction-local documents before any writes. */
internal fun requireSheetRevisions(
    expected: List<ExpectedSheetRevision>,
    required: Set<String>,
    current: Map<String, SheetDocument>,
) {
    require(expected.map(ExpectedSheetRevision::sheetId).distinct().size == expected.size) {
        "Expected sheet revisions must be distinct"
    }
    require(expected.map(ExpectedSheetRevision::sheetId).toSet() == required) {
        "Expected revisions must match required sheets"
    }
    expected.forEach { guard ->
        val sheet = current[guard.sheetId] ?: throw NoSuchElementException("Sheet not found: ${guard.sheetId}")
        if (sheet.revision != guard.revision) {
            throw SheetRevisionConflict(guard.sheetId, guard.revision, sheet.revision)
        }
    }
}
