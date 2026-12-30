import { canonicalFunctions } from '@workbook/core/model';
import type { Workbook, FunctionRevision } from '@workbook/core/model';
import type { DataModelResponse, SheetDocumentResponse, WorkbookBundleResponse } from './workbookWireTypes';

type Revision = { id: string; revision: number };
type FunctionGuard = { name: string; version: FunctionRevision };
type SheetDelta = { sheetId: string; cells: { rowId: string; columnId: string; content: string }[]; name?: string; columnNames?: Record<string, string>; rows?: string[]; columns?: string[]; sorting?: NonNullable<SheetDocumentResponse['sorting']> };
export type ScopedLifecycleRequest = {
  guards: { sheets: Revision[]; models: Revision[]; functions: FunctionGuard[]; membership?: number };
  documents: SheetDocumentResponse[]; sheetDeltas: SheetDelta[]; deletedSheetIds: string[];
  dataModels: DataModelResponse[]; deletedModelIds: string[];
  sheetIds?: string[]; functions?: NonNullable<Workbook['functions']>;
};
export type ScopedLifecycleResponse = {
  sheets: { sheetId: string; revision: number }[]; deletedSheetIds: string[];
  modelRevisions: Record<string, number>; deletedModelIds: string[];
  membershipRevision?: number; functionRevisions?: Record<string, FunctionRevision>;
};

function semantic(value: unknown): string {
  return JSON.stringify(value, (name, field: unknown) => {
    if (name === 'revision') return undefined;
    if (name === 'cells' && Array.isArray(field)) return [...field].sort((a, b) =>
      `${a.rowId}\u0000${a.columnId}`.localeCompare(`${b.rowId}\u0000${b.columnId}`));
    if (field && typeof field === 'object' && !Array.isArray(field)) return Object.fromEntries(Object.entries(field).sort(([a], [b]) => a.localeCompare(b)));
    return field;
  });
}
function changes<T>(before: readonly T[], after: readonly T[], id: (value: T) => string) {
  const old = new Map(before.map((value) => [id(value), value]));
  const next = new Map(after.map((value) => [id(value), value]));
  return { changed: after.filter((value) => !old.has(id(value)) || semantic(old.get(id(value))) !== semantic(value)), deleted: before.filter((value) => !next.has(id(value))) };
}

function sheetDelta(before: SheetDocumentResponse, after: SheetDocumentResponse): SheetDelta | undefined {
  const { name: oldName, columnNames: oldNames, sorting: oldSorting, content: oldContent, ...oldStructure } = before;
  const { name: newName, columnNames: newNames, sorting: newSorting, content: newContent, ...newStructure } = after;
  const sameMembers = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === a.length && a.every((id) => b.includes(id));
  if (semantic(oldStructure) !== semantic(newStructure) || oldContent.kind !== newContent.kind
    || !sameMembers(oldContent.rows, newContent.rows) || !sameMembers(oldContent.columns, newContent.columns)) return undefined;
  const id = (cell: { rowId: string; columnId: string }) => `${cell.rowId}\u0000${cell.columnId}`;
  const oldCells = new Map(oldContent.cells.map((cell) => [id(cell), cell]));
  const newCells = new Map(newContent.cells.map((cell) => [id(cell), cell]));
  const cells = [...new Set([...oldCells.keys(), ...newCells.keys()])].flatMap((key) => {
    const old = oldCells.get(key), next = newCells.get(key);
    if (old?.content === next?.content) return [];
    const cell = next ?? old!;
    return [{ rowId: cell.rowId, columnId: cell.columnId, content: next?.content ?? '' }];
  });
  return { sheetId: after.id, cells,
    ...(oldName !== newName ? { name: newName } : {}),
    ...(semantic(oldNames ?? {}) !== semantic(newNames ?? {}) ? { columnNames: newNames ?? {} } : {}),
    ...(semantic(oldContent.rows) !== semantic(newContent.rows) ? { rows: newContent.rows } : {}),
    ...(semantic(oldContent.columns) !== semantic(newContent.columns) ? { columns: newContent.columns } : {}),
    ...(semantic(oldSorting ?? []) !== semantic(newSorting ?? []) ? { sorting: newSorting ?? [] } : {}) };
}

export function scopedLifecycleRequest(before: WorkbookBundleResponse, after: WorkbookBundleResponse): ScopedLifecycleRequest {
  const sheets = changes(before.documents, after.documents, (item) => item.id);
  const models = changes(before.dataModels, after.dataModels, (item) => item.id);
  const oldSheets = new Map(before.documents.map((sheet) => [sheet.id, sheet]));
  const deltas = sheets.changed.flatMap((sheet) => { const old = oldSheets.get(sheet.id); const delta = old && sheetDelta(old, sheet); return delta ? [delta] : []; });
  const deltaIds = new Set(deltas.map(({ sheetId }) => sheetId));
  const documents = sheets.changed.filter((sheet) => !deltaIds.has(sheet.id));
  const functionsChanged = semantic(canonicalFunctions(before.functions)) !== semantic(canonicalFunctions(after.functions));
  const membershipChanged = semantic(before.manifest.sheetIds) !== semantic(after.manifest.sheetIds);
  const changedModels = new Set([...models.changed, ...models.deleted].map((model) => model.id));
  const changedSheets = new Set([...sheets.changed, ...sheets.deleted].map((sheet) => sheet.id));
  for (const sheet of before.documents) if (sheet.modelId && changedModels.has(sheet.modelId)) changedSheets.add(sheet.id);
  const requiredModels = new Set([...changedModels, ...sheets.changed.flatMap((sheet) => sheet.modelId ? [sheet.modelId] : []),
    ...before.documents.filter((sheet) => changedSheets.has(sheet.id) && sheet.modelId).map((sheet) => sheet.modelId!)]);
  // Multi-resource, calculated, sorting and membership operations can depend on the whole workbook.
  const broad = membershipChanged || functionsChanged || sheets.changed.length + sheets.deleted.length > 1
    || before.documents.some((sheet) => Boolean(sheet.sorting?.length)) || deltas.some((delta) => delta.sorting !== undefined)
    || sheets.changed.some((sheet) => Boolean(sheet.modelFormulaBindings) || Boolean(sheet.sorting?.length))
    || [...models.changed, ...before.dataModels.filter((model) => changedModels.has(model.id))].some((model) => model.columns.some((column) => column.kind === 'calculated'));
  const guardedSheets = before.documents.filter((sheet) => broad || changedSheets.has(sheet.id));
  const guardedModels = before.dataModels.filter((model) => broad || requiredModels.has(model.id));
  const guardedFunctions = broad ? before.functions : [];
  const functionRevisions = before.functionRevisions ?? {};
  return {
    guards: {
      sheets: guardedSheets.map(({ id, revision }) => ({ id, revision })),
      models: guardedModels.map(({ id, revision }) => { if (revision === undefined) throw new Error('Missing model revision.'); return { id, revision }; }),
      functions: guardedFunctions.map(({ name }) => { const version = functionRevisions[name]; if (!version) throw new Error('Missing function revision.'); return { name, version }; }),
      ...(broad ? { membership: before.manifest.revision } : {}),
    },
    documents, sheetDeltas: deltas, deletedSheetIds: sheets.deleted.map(({ id }) => id),
    dataModels: models.changed, deletedModelIds: models.deleted.map(({ id }) => id),
    ...(membershipChanged ? { sheetIds: after.manifest.sheetIds } : {}),
    ...(functionsChanged ? { functions: canonicalFunctions(after.functions) } : {}),
  };
}

export function settleScopedLifecycle(before: Workbook, after: Workbook, request: ScopedLifecycleRequest, response: ScopedLifecycleResponse): Workbook {
  const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set(a).size === a.length && a.every((id) => b.includes(id));
  if (!response || !Array.isArray(response.sheets) || !sameIds(response.sheets.map((sheet) => sheet.sheetId), [...request.documents.map((sheet) => sheet.id), ...request.sheetDeltas.map((sheet) => sheet.sheetId)])
    || !sameIds(response.deletedSheetIds, request.deletedSheetIds) || !sameIds(response.deletedModelIds, request.deletedModelIds)
    || !sameIds(Object.keys(response.modelRevisions), request.dataModels.map((model) => model.id))
    || (request.sheetIds !== undefined && (!Number.isSafeInteger(response.membershipRevision) || response.membershipRevision !== request.guards.membership! + 1))
    || (request.sheetIds === undefined && response.membershipRevision !== undefined)
    || (request.functions !== undefined) !== (response.functionRevisions !== undefined)) throw new Error('Invalid scoped lifecycle response.');
  if (response.functionRevisions) {
    const names = request.functions!.map(({ name }) => name), versions = Object.values(response.functionRevisions);
    if (!sameIds(Object.keys(response.functionRevisions), names) || new Set(versions.map(({ id }) => id)).size !== versions.length
      || versions.some(({ id, revision }) => !id || !Number.isSafeInteger(revision) || revision < 0)
      || request.functions!.some((declaration) => {
        const old = before.functions?.find(({ name }) => name === declaration.name);
        const prior = old && before.functionRevisions?.[old.name];
        const version = response.functionRevisions![declaration.name];
        return prior ? version.id !== prior.id || version.revision !== prior.revision + (semantic(old) === semantic(declaration) ? 0 : 1)
          : version.revision !== 0 || request.guards.functions.some((guard) => guard.version.id === version.id);
      })) throw new Error('Invalid scoped lifecycle response.');
  }
  const documents = { ...after.documents };
  for (const { sheetId, revision } of response.sheets) {
    const sheet = documents[sheetId];
    const guard = request.guards.sheets.find((item) => item.id === sheetId);
    if (!sheet || !Number.isSafeInteger(revision) || revision !== (guard ? guard.revision + 1 : 0)) throw new Error('Invalid scoped lifecycle response.');
    documents[sheetId] = { ...sheet, revision };
  }
  const modelRevisions = { ...after.modelRevisions, ...response.modelRevisions };
  for (const id of response.deletedModelIds) delete modelRevisions[id];
  if (request.dataModels.some((model) => {
    const guard = request.guards.models.find((item) => item.id === model.id);
    return response.modelRevisions[model.id] !== (guard ? guard.revision + 1 : 0);
  }) || Object.values(modelRevisions).some((revision) => !Number.isSafeInteger(revision) || revision < 0)) throw new Error('Invalid scoped lifecycle response.');
  const functionRevisions = response.functionRevisions ?? Object.fromEntries(
    (after.functions ?? []).flatMap(({ name }) => {
      const version = before.functionRevisions?.[name];
      return version ? [[name, version]] : [];
    }),
  );
  return { ...after, ...(after.functions && { functions: canonicalFunctions(after.functions) }), documents, modelRevisions, functionRevisions, manifest: { ...after.manifest, revision: response.membershipRevision ?? after.manifest.revision }, };
}
