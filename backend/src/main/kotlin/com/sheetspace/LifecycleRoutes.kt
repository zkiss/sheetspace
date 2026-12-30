package com.sheetspace

import io.ktor.server.application.call
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.put

internal fun Route.lifecycleRoutes(workbookApplication: WorkbookApplication) {
    put("/api/workbook/model-lifecycle") {
        val request = call.receiveRequest<ScopedLifecycleRequest>("invalid-model-lifecycle") ?: return@put
        call.respondApplicationResult {
            call.respond(workbookApplication.saveScopedLifecycle(request))
        }
    }

}
