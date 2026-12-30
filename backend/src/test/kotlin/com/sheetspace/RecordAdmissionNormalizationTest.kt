package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class RecordAdmissionNormalizationTest {
    @Test
    fun `record identities and orders are normalized and duplicate orders rejected`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        assertFailsWith<WorkbookApplicationException> { recordIdentity("bad") }
        val order = scenario.request.rowOrders.first()
        assertFailsWith<WorkbookApplicationException> { normalizeRecordOrders(listOf(order, order)) }
        assertEquals(scenario.target.id.value, recordIdentity(scenario.target.id.value.uppercase()))
        assertEquals(order, normalizeRecordOrders(listOf(order.copy(sheetId = order.sheetId.uppercase(), order = order.order.map(String::uppercase)))).single())
    }

    @Test
    fun `record guards accept canonical UUID aliases but reject duplicate aliases`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        val guards = allResourceGuardsForTest(scenario.before)
        val upper = guards.copy(sheets = guards.sheets.map { it.copy(id = it.id.uppercase()) }, models = guards.models.map { it.copy(id = it.id.uppercase()) })
        val request = ScopedRecordAdmissionRequest(scenario.row.value.uppercase(), scenario.request.values.mapKeys { it.key.uppercase() }, upper, scenario.request.rowOrders)
        assertEquals(scenario.row.value, scenario.app.admitScopedRecord(scenario.target.id.value.uppercase(), request).rowId)
        val duplicate = guards.copy(sheets = guards.sheets + guards.sheets.first().copy(id = guards.sheets.first().id.uppercase()))
        assertFailsWith<WorkbookApplicationException> { requireResourceRevisions(scenario.before, duplicate, RequiredResources()) }
    }

    @Test
    fun `duplicate property UUID aliases reject before any write`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        val alias = "abcdefab-cdef-4abc-8def-abcdefabcdef"
        val values = scenario.request.values + mapOf(alias to "one", alias.uppercase() to "two")
        val request = ScopedRecordAdmissionRequest(scenario.row.value, values, allResourceGuardsForTest(scenario.before), scenario.request.rowOrders)
        assertFailsWith<WorkbookApplicationException> { scenario.app.admitScopedRecord(scenario.target.id.value, request) }
        assertEquals(scenario.before, store.loadWorkbookBundle())
    }
}
