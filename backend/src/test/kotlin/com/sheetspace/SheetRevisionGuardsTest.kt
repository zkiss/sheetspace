package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertFailsWith

class SheetRevisionGuardsTest {
    @Test
    fun `requires exactly one current guard per required sheet`() {
        val sheet = SheetDocument(id = SheetId.generate(), name = "Sheet")
        val guard = ExpectedSheetRevision(sheet.id.value, sheet.revision)
        val current = mapOf(sheet.id.value to sheet)
        val required = current.keys

        requireSheetRevisions(listOf(guard), required, current)
        assertFailsWith<IllegalArgumentException> { requireSheetRevisions(emptyList(), required, current) }
        assertFailsWith<IllegalArgumentException> { requireSheetRevisions(listOf(guard, guard), required, current) }
        assertFailsWith<IllegalArgumentException> { requireSheetRevisions(listOf(guard), emptySet(), current) }
        assertFailsWith<SheetRevisionConflict> { requireSheetRevisions(listOf(guard.copy(revision = guard.revision + 1)), required, current) }
        assertFailsWith<NoSuchElementException> { requireSheetRevisions(listOf(guard), required, emptyMap()) }
    }
}
