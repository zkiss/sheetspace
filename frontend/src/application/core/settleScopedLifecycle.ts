import type { Workbook } from '@workbook/core/model';
type LifecycleResult = { workbook: Workbook; scope?: { changedSheets: string[]; deletedSheets: string[]; changedModels: string[]; deletedModels: string[]; membershipChanged: boolean; functionsChanged: boolean } };

/** Apply only the resources acknowledged by a scoped mutation, preserving later optimistic edits. */
export function settleScopedLifecycle(current: Workbook, before: Workbook, receipt: LifecycleResult): Workbook {
  const scope = receipt.scope;
  if (!scope) throw new Error('Invalid scoped lifecycle response.');
  const saved = receipt.workbook;
  const same = (a: unknown, b: unknown) => JSON.stringify(a, (name, value) => name === 'revision' ? undefined : value)
    === JSON.stringify(b, (name, value) => name === 'revision' ? undefined : value);
  const documents = { ...current.documents };
  for (const id of scope.deletedSheets) delete documents[id];
  for (const id of scope.changedSheets) {
    const savedSheet = saved.documents[id];
    const currentSheet = documents[id];
    const selected = !currentSheet || same(currentSheet, before.documents[id]) ? savedSheet : currentSheet;
    documents[id] = { ...selected, revision: savedSheet.revision };
  }
  const dataModels = { ...current.dataModels }, modelRevisions = { ...current.modelRevisions };
  for (const id of scope.deletedModels) { delete dataModels[id]; delete modelRevisions[id]; }
  for (const id of scope.changedModels) {
    if (!dataModels[id] || same(dataModels[id], before.dataModels?.[id])) dataModels[id] = saved.dataModels![id];
    modelRevisions[id] = saved.modelRevisions![id];
  }
  const sheetIds = scope.membershipChanged
    ? [...current.manifest.sheetIds.filter((id) => documents[id]), ...saved.manifest.sheetIds.filter((id) => documents[id] && !current.manifest.sheetIds.includes(id))]
    : current.manifest.sheetIds;
  return {
    ...current, documents, dataModels, modelRevisions,
    manifest: { ...current.manifest, sheetIds, revision: scope.membershipChanged ? saved.manifest.revision : current.manifest.revision },
    ...(scope.functionsChanged ? { functions: saved.functions, functionRevisions: saved.functionRevisions } : {}),
  };
}
