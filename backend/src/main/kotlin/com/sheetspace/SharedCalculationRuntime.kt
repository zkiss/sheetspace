package com.sheetspace

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.graalvm.polyglot.Context
import org.graalvm.polyglot.Engine
import org.graalvm.polyglot.HostAccess
import org.graalvm.polyglot.Source
import org.graalvm.polyglot.Value
import org.graalvm.polyglot.io.IOAccess

/** One process-local interpreter; request data is JSON and formulas never execute as JavaScript. */
internal object SharedCalculationRuntime {
    private val context by lazy {
        val engine = Engine.newBuilder().option("engine.WarnInterpreterOnly", "false").build()
        Context.newBuilder("js").engine(engine).allowHostAccess(HostAccess.NONE).allowHostClassLookup { false }.allowIO(IOAccess.NONE).build()
    }

    private val module by lazy {
        val source = Source.newBuilder("js", requireNotNull(javaClass.getResource("/calculation/record-admission.js")).readText(), "record-admission.js").build()
        context.eval(source)
        context.getBindings("js").getMember("RecordAdmission")
    }

    @Synchronized
    fun warmUp() {
        module.getMember("validate")
    }

    fun validate(workbook: WorkbookState, sheetId: SheetId, values: Map<String, String>): Boolean =
        execute(workbook, "validate", Value::asBoolean, sheetId.value, Json.encodeToString(values))

    fun executeString(workbook: WorkbookState, method: String, vararg args: Any?): String =
        execute(workbook, method, Value::asString, *args)

    // Graal permits sequential access from different threads, not concurrent context execution.
    @Synchronized
    private fun <T> execute(workbook: WorkbookState, method: String, decode: (Value) -> T, vararg args: Any?): T =
        decode(module.getMember(method).execute(Json.encodeToString(WorkbookReadTransportAdapter.bundle(workbook)), *args))
}
