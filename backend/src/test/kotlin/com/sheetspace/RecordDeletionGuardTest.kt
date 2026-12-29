package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class RecordDeletionGuardTest {
    @Test
    fun `guards reject changed content and stale sheet revisions without writes`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        val before = store.loadWorkbookBundle()
        val guard = WorkbookReadTransportAdapter.bundle(before)
        val request = RecordDeletionRequest(guard)
        val row = scenario.target.tabularContent.rows.first().value
        val changedContent = guard.copy(documents = guard.documents.map { if (it.id == scenario.target.id.value) it.copy(name = "changed") else it })
        val staleRevision = guard.copy(documents = guard.documents.map { if (it.id == scenario.other.id.value) it.copy(revision = it.revision + 1) else it })
        listOf(changedContent, staleRevision).forEach { altered ->
            assertFailsWith<RuntimeException> { scenario.app.deleteRecord(scenario.target.id.value, row, request.copy(before = altered)) }
        }
        assertEquals(before, store.loadWorkbookBundle())
    }

    @Test
    fun `missing and unbound targets and invalid permutations are rejected`() = withSqliteStore { store ->
        val scenario = AtomicAdmissionScenario(store)
        val before = store.loadWorkbookBundle()
        val request = RecordDeletionRequest(WorkbookReadTransportAdapter.bundle(before))
        val row = scenario.target.tabularContent.rows.first().value
        assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(SheetId.generate().value, row, request) }
        assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(scenario.untouched.id.value, row, request) }
        val rows = scenario.other.tabularContent.rows.map { it.value }
        listOf(
            RecordRowOrder(SheetId.generate().value, rows),
            RecordRowOrder(scenario.other.id.value, List(rows.size) { rows.first() }),
            RecordRowOrder(scenario.other.id.value, rows.dropLast(1) + RowId.generate().value),
        ).forEach { order ->
            assertFailsWith<WorkbookApplicationException> { scenario.app.deleteRecord(scenario.target.id.value, row, request.copy(rowOrders = listOf(order))) }
        }
        val missingModel = before.copy(dataModels = emptyMap())
        val missingModelRequest = prepareRecordDeletion(scenario.target.id.value, row, request.copy(before = WorkbookReadTransportAdapter.bundle(missingModel)))
        assertFailsWith<WorkbookApplicationException> { deleteRecord(missingModel, missingModelRequest) }
        assertEquals(before, store.loadWorkbookBundle())
    }

}
