import type { Workbook } from '@workbook/core/model';

export function seedTestWorkbook(workbook: Workbook): Workbook {
  const missingModels = Object.keys(workbook.dataModels ?? {}).some((id) => workbook.modelRevisions?.[id] === undefined);
  const missingFunctions = (workbook.functions ?? []).some(({ name }) => !workbook.functionRevisions?.[name]);
  if (!missingModels && !missingFunctions) return workbook;
  return {
    ...workbook,
    ...(workbook.dataModels && { modelRevisions: Object.fromEntries(Object.keys(workbook.dataModels).map((id) => [id, workbook.modelRevisions?.[id] ?? 0])) }),
    ...(workbook.functions && { functionRevisions: Object.fromEntries(workbook.functions.map(({ name }) => [name, workbook.functionRevisions?.[name] ?? { id: crypto.randomUUID(), revision: 0 }])) }),
  };
}

