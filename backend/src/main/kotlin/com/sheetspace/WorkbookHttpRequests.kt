package com.sheetspace

import kotlinx.serialization.Serializable

@Serializable
data class HealthResponse(val status: String, val service: String)

@Serializable
data class FunctionWriteRequest(val declaration: CustomFunction, val previousName: String? = null, val expected: FunctionRevision? = null)

@Serializable
data class FunctionDeleteRequest(val name: String, val expected: FunctionRevision)

@Serializable
data class CreateSheetRequest(
    val expectedMembershipRevision: Long,
    val name: String,
    val position: WorkspacePosition = WorkspacePosition(),
    val frameSize: SheetFrameSize = SheetFrameSize(),
    val visualScale: Double = DEFAULT_SHEET_VISUAL_SCALE,
    val zIndex: Int? = null,
)
