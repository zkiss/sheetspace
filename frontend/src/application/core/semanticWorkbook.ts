import { canonicalFunctions } from '@workbook/core/model';
import type { Workbook, SheetDocument } from '@workbook/core/model';

export function semanticSheet(sheet: SheetDocument): SheetDocument {
    const { columnNames, presentation, ...rest } = sheet;
    const { formatOverrides, ...dimensions } = presentation;
    const hasFormats = formatOverrides && Object.values(formatOverrides).some((entries) => Object.keys(entries).length > 0);
    return { ...rest, revision: 0, ...(columnNames && Object.keys(columnNames).length ? { columnNames } : {}),
      presentation: { ...dimensions, ...(hasFormats ? { formatOverrides } : {}) } };
}

export function semantic(workbook: Workbook): Workbook {
  const { dataModels, functions, ...content } = workbook;
  delete content.modelRevisions;
  delete content.functionRevisions;
  return { ...content, ...(functions?.length ? { functions: canonicalFunctions(functions) } : {}), ...(dataModels && Object.keys(dataModels).length ? { dataModels } : {}), manifest: { ...workbook.manifest, revision: 0 }, documents: Object.fromEntries(Object.entries(workbook.documents).map(([id, sheet]) => [id, semanticSheet(sheet)])) };
}

