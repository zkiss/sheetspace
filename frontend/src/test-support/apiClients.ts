import { canonicalFunctions } from '@workbook/core/model';
import { applyAxisSizeWrites } from '@workbook/core/axisSizePolicy';
import { cellIdentityFromKey, cellIdentityKey } from '@workbook/core/cellIdentity';
import { deleteRow } from '@application/core/deleteRow';
import type { AxisSizeWrite } from '@workbook/core/model';
import { applyFormatWrites } from '@workbook/core/numberFormat';
import type { FormatWrite } from '@workbook/core/model';
import { vi } from 'vitest';
import { appendColumn, appendRow, renameSheet, validateSheetName } from '@workbook/mutations/operations';
import { instantiateModelFormula } from '@workbook/formula/modelTemplate';
import { findSheetById, sheetsInOrder } from '@workbook/read/queries';
import { type SheetDocument, type SheetFrameSize, type Workbook, type WorkspacePosition } from '@workbook/core/model';
import { encodeWorkbookBundle, type WorkbookApi } from '@infrastructure/persistence/workbookApi';
import { scopedLifecycleRequest, settleScopedLifecycle } from '@infrastructure/persistence/scopedLifecycle';
import { sheetDocument, workbookWithSheets } from './workbookFactories';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

const defaultLoaders = new WeakSet<WorkbookApi['loadWorkbook']>();
const seededLoaders = new WeakSet<WorkbookApi['loadWorkbook']>();

export function seedDefaultLoader(api: Partial<WorkbookApi>, workbook: Workbook) {
  if (api.loadWorkbook && defaultLoaders.has(api.loadWorkbook) && !seededLoaders.has(api.loadWorkbook)) {
    vi.mocked(api.loadWorkbook).mockResolvedValue(workbook);
    seededLoaders.add(api.loadWorkbook);
  }
}

export function autosaveClient(overrides: Partial<WorkbookApi> = {}) {
  const next = (sheetId: string, options?: { revision?: number }) => ({ sheetId, revision: (options?.revision ?? -1) + 1 });
  const loadWorkbook = vi.fn().mockResolvedValue(workbookWithSheets([]));
  defaultLoaders.add(loadWorkbook);
  return {
    writeAxisSizes: vi.fn().mockImplementation(async (sheetId: string, _writes, options) => next(sheetId, options)),
    writeNumberFormats: vi.fn().mockImplementation(async (sheetId: string, _writes, options) => next(sheetId, options)),
    loadWorkbook,
    loadSheet: vi.fn(),
    createSheet: vi.fn(),
    renameSheet: vi.fn().mockImplementation(async (sheetId: string, _name, options) => next(sheetId, options)),
    updateSheetPosition: vi.fn().mockImplementation(async (sheetId: string, _position, options) => next(sheetId, options)),
    updateSheetFrameLayout: vi.fn().mockImplementation(async (sheetId: string, _position, _size, options) => next(sheetId, options)),
    updateSheetZOrder: vi.fn().mockImplementation(async (updates: Array<{ sheetId: string; expectedRevision: number }>) => ({
      sheets: updates.map(({ sheetId, expectedRevision }) => ({ sheetId, revision: expectedRevision + 1 })),
    })),
    writeCells: vi.fn().mockImplementation(async (expectedRevisions: readonly { sheetId: string; revision: number }[]) => ({
      sheets: expectedRevisions.map(({ sheetId, revision }) => ({ sheetId, revision: revision + 1 })),
    })),
    appendRow: vi.fn().mockImplementation(async (sheetId: string, options) => ({ ...next(sheetId, options), rowCount: 0, rowId: 'row-appended' })),
    appendColumn: vi.fn().mockImplementation(async (sheetId: string, options) => ({ ...next(sheetId, options), columnCount: 0, columnId: 'column-appended' })),
    writeAxisOrder: vi.fn().mockImplementation(async (sheetId: string, _axis, _order, revision: number) => ({ sheetId, revision: revision + 1 })),
    admitModelLifecycle: vi.fn().mockImplementation(async (before: Workbook, after: Workbook) => scopedTestLifecycle(before, after)),
    ...overrides,
  } satisfies Partial<WorkbookApi>;
}

export function persistedWorkbookClient(initialWorkbook: Workbook = workbookWithSheets([])) {
  let persistedWorkbook = initialWorkbook;
  let nextSheetId = sheetsInOrder(initialWorkbook).length + 1;
  const updateSheet = (sheetId: string, update: (sheet: SheetDocument) => SheetDocument) => {
    const sheet = findSheetById(persistedWorkbook, sheetId);
    if (!sheet) throw new Error('sheet-not-found');
    persistedWorkbook = {
      ...persistedWorkbook,
      documents: { ...persistedWorkbook.documents, [sheetId]: update(sheet) },
    };
    return persistedWorkbook;
  };

  const advance = (ids: readonly string[]) => {
    for (const id of new Set(ids)) updateSheet(id, (sheet) => ({ ...sheet, revision: sheet.revision + 1 }));
  };
  const mutateSheet = (id: string, update: (sheet: SheetDocument) => SheetDocument) => {
    updateSheet(id, update);
    advance([id]);
    return persistedWorkbook;
  };
  const changedReceipt = (before: Workbook, rowId: string, sheetId: string, cells: { rowId: string; columnId: string; content: string }[]) => {
    const sheets = Object.values(persistedWorkbook.documents).filter((sheet) => sheet.id === sheetId || JSON.stringify(sheet.content.rows) !== JSON.stringify(before.documents[sheet.id]?.content.rows)).map(({ id }) => id);
    advance(sheets);
    return { rowId, cells, sheets: sheets.map((id) => revisionResponse(persistedWorkbook, id)) };
  };

  return {
    writeAxisOrder: vi.fn().mockImplementation(async (sheetId: string, axis: 'row' | 'column', order: string[]) => {
      updateSheet(sheetId, (sheet) => ({ ...sheet, content: { ...sheet.content, [axis === 'row' ? 'rows' : 'columns']: [...order] } }));
      advance([sheetId]);
      return revisionResponse(persistedWorkbook, sheetId);
    }),
    writeAxisSizes: vi.fn().mockImplementation(async (sheetId: string, writes: readonly AxisSizeWrite[]) =>
      revisionResponse(mutateSheet(sheetId, (sheet) => ({ ...sheet, presentation: applyAxisSizeWrites(sheet.presentation, writes) })), sheetId)),
    writeNumberFormats: vi.fn().mockImplementation(async (sheetId: string, writes: readonly FormatWrite[]) =>
      revisionResponse(mutateSheet(sheetId, (sheet) => ({ ...sheet, presentation: { ...sheet.presentation, formatOverrides: applyFormatWrites(sheet.presentation.formatOverrides, writes) } })), sheetId)),
    loadWorkbook: vi.fn().mockImplementation(async () => persistedWorkbook),
    loadSheet: vi.fn().mockImplementation(async (sheetId: string) => {
      const sheet = findSheetById(persistedWorkbook, sheetId);
      if (!sheet) throw new Error('sheet-not-found');
      return sheet;
    }),
    createSheet: vi.fn().mockImplementation(async (sheet: Parameters<WorkbookApi['createSheet']>[0]) => {
      if (sheet.expectedMembershipRevision !== persistedWorkbook.manifest.revision) throw new Error('membership-conflict');
      const existingSheets = sheetsInOrder(persistedWorkbook);
      const validation = validateSheetName(sheet.name, existingSheets);
      if (!validation.ok) throw new Error('invalid-sheet');
      const created = sheetDocument({
        id: deterministicSheetId(nextSheetId++),
        name: validation.name,
        position: sheet.position,
        frameSize: sheet.frameSize,
        visualScale: sheet.visualScale,
        zIndex: sheet.zIndex ?? Math.max(0, ...existingSheets.map((existing) => existing.frame.zIndex)) + 1,
      });
      persistedWorkbook = { ...persistedWorkbook, manifest: { ...persistedWorkbook.manifest, revision: persistedWorkbook.manifest.revision + 1, sheetIds: [...persistedWorkbook.manifest.sheetIds, created.id] }, documents: { ...persistedWorkbook.documents, [created.id]: created } };
      return { sheet: created, membershipRevision: persistedWorkbook.manifest.revision };
    }),
    renameSheet: vi.fn().mockImplementation(async (sheetId: string, name: string) => {
      const result = renameSheet(persistedWorkbook, sheetId, name);
      if (result.ok) { persistedWorkbook = result.value; advance([sheetId]); }
      return revisionResponse(persistedWorkbook, sheetId);
    }),
    updateSheetPosition: vi.fn().mockImplementation(async (sheetId: string, position: WorkspacePosition) =>
      revisionResponse(mutateSheet(sheetId, (sheet) => ({
        ...sheet,
        frame: { ...sheet.frame, position },
      })), sheetId)),
    updateSheetFrameLayout: vi.fn().mockImplementation(async (
      sheetId: string,
      position: WorkspacePosition,
      frameSize: SheetFrameSize,
    ) =>
      revisionResponse(mutateSheet(sheetId, (sheet) => ({
        ...sheet,
        frame: { ...sheet.frame, position, size: frameSize },
      })), sheetId)),
    updateSheetVisualScale: vi.fn().mockImplementation(async (sheetId: string, visualScale: number, _options?: unknown, position?: WorkspacePosition) =>
      revisionResponse(mutateSheet(sheetId, (sheet) => ({
        ...sheet,
        frame: { ...sheet.frame, visualScale, ...(position && { position }) },
      })), sheetId)),
    updateSheetZOrder: vi.fn().mockImplementation(async (
      updates: Array<{ sheetId: string; zIndex: number }>,
    ) => {
      for (const { sheetId, zIndex } of updates) {
        updateSheet(sheetId, (sheet) => ({ ...sheet, frame: { ...sheet.frame, zIndex } }));
      }
      advance(updates.map(({ sheetId }) => sheetId));
      return { sheets: updates.map(({ sheetId }) => revisionResponse(persistedWorkbook, sheetId)) };
    }),
    writeCells: vi.fn().mockImplementation(async (
      expectedRevisions: readonly { sheetId: string }[],
      cells: readonly { sheetId: string; rowId: string; columnId: string; raw: string }[],
    ) => {
      for (const cell of cells) {
        updateSheet(cell.sheetId, (sheet) => {
          const key = cellIdentityKey(cell);
          const nextCells = { ...sheet.content.cells };
          if (cell.raw.length === 0) delete nextCells[key]; else nextCells[key] = cell.raw;
          return { ...sheet, content: { ...sheet.content, cells: nextCells } };
        });
      }
      advance(expectedRevisions.map(({ sheetId }) => sheetId));
      return { sheets: expectedRevisions.map(({ sheetId }) => revisionResponse(persistedWorkbook, sheetId)) };
    }),
    deleteRecord: vi.fn().mockImplementation(async (sheetId: string, rowId: string, request: Parameters<WorkbookApi['deleteRecord']>[2]) => {
      const before = persistedWorkbook;
      const deleted = deleteRow(before, sheetId, rowId);
      if (!deleted.ok) throw new Error(deleted.reason);
      persistedWorkbook = deleted.value;
      for (const { sheetId: id, order } of request.rowOrders) updateSheet(id, (sheet) => ({ ...sheet, content: { ...sheet.content, rows: [...order] } }));
      const receipt = changedReceipt(before, rowId, sheetId, []);
      return { rowId, workbook: persistedWorkbook, receipt };
    }),
    admitRecord: vi.fn().mockImplementation(async (sheetId: string, request: Parameters<WorkbookApi['admitRecord']>[1]) => {
      const { rowId, values } = request;
      const before = persistedWorkbook;
      updateSheet(sheetId, (sheet) => {
        const cells = { ...sheet.content.cells };
        for (const [propertyId, value] of Object.entries(values)) {
          const columnId = sheet.modelColumnBindings?.[propertyId];
          if (columnId && value !== '') cells[cellIdentityKey({ rowId, columnId })] = value;
        }
        return { ...sheet, content: { ...sheet.content, rows: [...sheet.content.rows, rowId], cells } };
      });
      updateSheet(sheetId, (sheet) => materializeCalculatedRow(persistedWorkbook, sheet, rowId));
      for (const { sheetId: id, order } of request.rowOrders) {
        updateSheet(id, (sheet) => ({ ...sheet, content: { ...sheet.content, rows: [...order] } }));
      }
      const cells = Object.entries(persistedWorkbook.documents[sheetId].content.cells).flatMap(([key, content]) => {
        const identity = cellIdentityFromKey(key);
        return identity?.rowId === rowId ? [{ ...identity, content }] : [];
      });
      const receipt = changedReceipt(before, rowId, sheetId, cells);
      return { rowId, workbook: persistedWorkbook, receipt };
    }),
    appendRow: vi.fn().mockImplementation(async (sheetId: string) => {
      const current = findSheetById(persistedWorkbook, sheetId)!;
      const rowId = `${sheetId}:row:${current.content.rows.length + 1}`;
      const appended = appendRow(current, rowId);
      const withRow = { ...persistedWorkbook, documents: { ...persistedWorkbook.documents, [sheetId]: appended } };
      persistedWorkbook = { ...withRow, documents: { ...withRow.documents, [sheetId]: materializeCalculatedRow(withRow, appended, rowId) } };
      advance([sheetId]);
      const sheet = findSheetById(persistedWorkbook, sheetId);
      return {
        ...revisionResponse(persistedWorkbook, sheetId),
        rowCount: sheet?.content.rows.length ?? 0,
        rowId,
      };
    }),
    appendColumn: vi.fn().mockImplementation(async (sheetId: string) => {
      const columnId = `${sheetId}:column:${findSheetById(persistedWorkbook, sheetId)!.content.columns.length + 1}`;
      const sheet = findSheetById(mutateSheet(sheetId, (current) => appendColumn(current, columnId)), sheetId);
      return {
        ...revisionResponse(persistedWorkbook, sheetId),
        columnCount: sheet?.content.columns.length ?? 0,
        columnId,
      };
    }),
    admitModelLifecycle: vi.fn().mockImplementation(async (before: Workbook, after: Workbook) => {
      const result = scopedTestLifecycle(before, after);
      persistedWorkbook = result.workbook;
      return result;
    }),
    setFunction: vi.fn().mockImplementation(async (_before, declaration, previousName) => {
      const oldName = previousName ?? declaration.name;
      const retained = (persistedWorkbook.functions ?? []).filter((fn) => fn.name.toUpperCase() !== oldName.toUpperCase());
      const functionRevisions = { ...persistedWorkbook.functionRevisions };
      const previous = functionRevisions[oldName];
      const old = (persistedWorkbook.functions ?? []).find((fn) => fn.name.toUpperCase() === oldName.toUpperCase());
      delete functionRevisions[oldName];
      functionRevisions[declaration.name] = previous ? { ...previous, revision: previous.revision + (JSON.stringify(old) === JSON.stringify(declaration) ? 0 : 1) } : { id: crypto.randomUUID(), revision: 0 };
      persistedWorkbook = { ...persistedWorkbook, functions: canonicalFunctions([...retained, declaration]), functionRevisions };
      return persistedWorkbook;
    }),
    deleteFunction: vi.fn().mockImplementation(async (_before, name) => {
      const functionRevisions = { ...persistedWorkbook.functionRevisions };
      delete functionRevisions[name];
      persistedWorkbook = { ...persistedWorkbook, functions: (persistedWorkbook.functions ?? []).filter((fn) => fn.name.toUpperCase() !== name.toUpperCase()), functionRevisions };
      return persistedWorkbook;
    }),
  } satisfies WorkbookApi;
}

/** Produce the same compact lifecycle settlement as the HTTP adapter, without a server. */
export function scopedTestLifecycle(before: Workbook, after: Workbook) {
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  const changedSheets = [...patch.documents.map(({ id }) => id), ...patch.sheetDeltas.map(({ sheetId }) => sheetId)];
  const response = {
    sheets: changedSheets.map((sheetId) => ({ sheetId, revision: (patch.guards.sheets.find(({ id }) => id === sheetId)?.revision ?? -1) + 1 })),
    deletedSheetIds: patch.deletedSheetIds,
    modelRevisions: Object.fromEntries(patch.dataModels.map(({ id }) => [id, (patch.guards.models.find((model) => model.id === id)?.revision ?? -1) + 1])),
    deletedModelIds: patch.deletedModelIds,
    ...(patch.sheetIds && { membershipRevision: patch.guards.membership! + 1 }),
    ...(patch.functions && { functionRevisions: Object.fromEntries(patch.functions.map((declaration) => {
      const old = before.functions?.find(({ name }) => name === declaration.name);
      const version = before.functionRevisions?.[declaration.name];
      return [declaration.name, version ? { ...version, revision: version.revision + (JSON.stringify(old) === JSON.stringify(declaration) ? 0 : 1) } : { id: crypto.randomUUID(), revision: 0 }];
    })) }),
  };
  return { workbook: settleScopedLifecycle(before, after, patch, response), scope: { changedSheets, deletedSheets: patch.deletedSheetIds, changedModels: patch.dataModels.map(({ id }) => id), deletedModels: patch.deletedModelIds, membershipChanged: patch.sheetIds !== undefined, functionsChanged: patch.functions !== undefined } };
}

function revisionResponse(workbook: Workbook, sheetId: string) {
  return { sheetId, revision: findSheetById(workbook, sheetId)?.revision ?? 0 };
}

/** Mirrors the backend, which materializes the derived contents of an appended row itself. */
function materializeCalculatedRow(workbook: Workbook, sheet: SheetDocument, rowId: string): SheetDocument {
  const model = sheet.modelId ? workbook.dataModels?.[sheet.modelId] : undefined;
  const templates = sheet.modelFormulaBindings;
  if (!model || !templates) return sheet;
  const rowIndex = sheet.content.rows.indexOf(rowId);
  if (rowIndex < 0) return sheet;
  const cells = { ...sheet.content.cells };
  for (const property of model.columns) {
    if (property.kind !== 'calculated') continue;
    const columnId = sheet.modelColumnBindings?.[property.id];
    const template = templates[property.id];
    if (!columnId || !template) continue;
    cells[cellIdentityKey({ rowId, columnId })] = instantiateModelFormula(template, workbook, rowIndex, property.formula, sheet.id);
  }
  return { ...sheet, content: { ...sheet.content, cells } };
}

export function deterministicSheetId(index: number) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}
