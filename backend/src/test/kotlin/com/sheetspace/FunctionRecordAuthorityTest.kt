package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FunctionRecordAuthorityTest {
    @Test
    fun `custom functions persist as supplied and are not evaluated to admit records`() {
        SqliteWorkbookStore.inMemory().use { store ->
            val workbook = lifecycleBoundWorkbook(lifecycleWorkbook())
            store.saveWorkbook(workbook)
            val app = DefaultWorkbookApplication(store)
            val declaration = CustomFunction("f", emptyList(), "=UNKNOWN(1)/0")
            val saved = app.setFunction(workbook, declaration, null)
            val sheet = saved.sheetsInOrder.first()
            assertEquals(declaration.body, store.loadWorkbookBundle().functions.single().body)
            val result = app.admitRecord(sheet.id.value, sheet.revision, RowId.generate().value,
                mapOf(LIFECYCLE_INPUT to "=f()"), WorkbookReadTransportAdapter.bundle(saved))
            assertEquals(sheet.tabularContent.rowCount + 1, result.sheet.tabularContent.rowCount)
            assertTrue(result.sheet.tabularContent.cellContents.values.contains("=f()"))
        }
    }
}
