package com.sheetspace

internal fun validModelColumnBindings(sheet: SheetDocument, models: Map<String, DataModel>): Boolean {
    val model = sheet.modelId?.let(models::get)
    if (sheet.modelId != null && model == null) return false
    val propertyIds = model?.columns?.map(ModelColumn::id)?.toSet().orEmpty()
    return sheet.modelColumnBindings.keys.all(propertyIds::contains) &&
        sheet.modelColumnBindings.values.all(sheet.tabularContent.columns::contains) &&
        sheet.modelColumnBindings.values.distinct().size == sheet.modelColumnBindings.size
}

/** Columns owned by declarations, never by their displayed text. */
internal fun calculatedModelColumns(sheet: SheetDocument, models: Map<String, DataModel>): Set<ColumnId> {
    val model = sheet.modelId?.let(models::get) ?: return emptySet()
    return model.columns.filterIsInstance<CalculatedModelColumn>()
        .mapNotNull { property -> sheet.modelColumnBindings[property.id] }.toSet()
}

internal fun boundModelTemplateIsValid(template: BoundModelFormula, declaration: String): Boolean = try {
    modelFormulaRecipes(template.content, declaration) != null
} catch (_: IllegalArgumentException) {
    false
}

internal fun derivedFormulaRaw(template: BoundModelFormula, workbook: WorkbookState, rowIndex: Int, declaration: String, sheetId: String): String =
    instantiateStoredModelFormula(template.content, declaration, sheetId, rowIndex) { target ->
        workbook.findSheet(SheetId(target))?.tabularContent?.rows?.map { it.value }
    }
