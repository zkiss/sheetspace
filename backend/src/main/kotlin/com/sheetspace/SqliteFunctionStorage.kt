package com.sheetspace

import java.sql.Connection
import java.util.UUID
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

internal data class FunctionRecord(val declaration: CustomFunction, val version: FunctionRevision)

internal class SqliteFunctionStorage(private val connection: Connection) {
    fun load(): List<FunctionRecord> =
        connection.prepareStatement("SELECT id, name, revision, parameters, body FROM workbook_functions ORDER BY name COLLATE NOCASE").use { statement ->
            statement.executeQuery().use { rs -> buildList {
                while (rs.next()) add(FunctionRecord(
                    CustomFunction(rs.getString("name"), Json.decodeFromString(rs.getString("parameters")), rs.getString("body")),
                    FunctionRevision(rs.getString("id"), rs.getLong("revision")),
                ))
            } }
        }

    fun persist(current: WorkbookState, updated: WorkbookState) {
        val existing = load().associateBy { it.version.id }
        val desired = updated.functions.map { declaration ->
            val supplied = updated.functionRevisions[declaration.name]
            val previous = current.functionRevisions[declaration.name]
            val version = supplied ?: previous ?: FunctionRevision(UUID.randomUUID().toString(), 0)
            val old = existing[version.id]
            val revision = old?.let { it.version.revision + if (it.declaration == declaration) 0 else 1 } ?: version.revision
            declaration to version.copy(revision = revision)
        }
        val desiredIds = desired.map { it.second.id }.toSet()
        for (id in existing.keys - desiredIds) delete(id)

        for ((declaration, version) in desired) {
            val old = existing[version.id]
            val record = FunctionRecord(declaration, version)
            when {
                old == null -> save(record, new = true)
                old != record -> save(record, new = false)
            }
        }
    }

    private fun delete(id: String) {
        connection.prepareStatement("DELETE FROM workbook_functions WHERE id = ?").use { statement ->
            statement.setString(1, id)
            statement.executeUpdate()
        }
    }

    private fun save(record: FunctionRecord, new: Boolean) {
        val sql = if (new) "INSERT INTO workbook_functions (name, revision, parameters, body, id) VALUES (?, ?, ?, ?, ?)"
            else "UPDATE workbook_functions SET name = ?, revision = ?, parameters = ?, body = ? WHERE id = ?"
        connection.prepareStatement(sql).use {
            it.setString(1, record.declaration.name)
            it.setLong(2, record.version.revision)
            it.setString(3, Json.encodeToString(record.declaration.parameters))
            it.setString(4, record.declaration.body)
            it.setString(5, record.version.id)
            it.executeUpdate()
        }
    }
}
