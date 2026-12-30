package com.sheetspace

import java.sql.DriverManager

/** Seeds fixture state directly; behavioral assertions must use real mutation operations. */
internal fun SqliteWorkbookStore.seedWorkbook(workbook: WorkbookState) {
    DriverManager.getConnection(jdbcUrl).use { connection ->
        connection.createStatement().use { it.execute("PRAGMA foreign_keys = ON") }
        connection.autoCommit = false
        try {
            val reader = SqliteWorkbookReader(connection)
            SqliteWorkbookWriter(connection, reader).persistChanges(reader.loadWorkbookBundle(), workbook)
            connection.commit()
        } catch (failure: Exception) {
            connection.rollback()
            throw failure
        }
    }
}
