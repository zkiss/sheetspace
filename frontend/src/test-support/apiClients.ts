import { bindCustomFunctionsForSheet, removeCustomFunctionSheetBindings } from '@calculation/customFunctions';
import { applyAxisSizeWrites } from '@workbook/core/axisSizePolicy';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import type { AxisSizeWrite, DataModel } from '@workbook/core/model';
import { applyFormatWrites } from '@workbook/core/numberFormat';
import type { FormatWrite } from '@workbook/core/model';
import { vi } from 'vitest';
import { appendColumn, appendRow, renameSheet, validateSheetName } from '@workbook/mutations/operations';
import { instantiateModelFormula } from '@workbook/formula/modelTemplate';
import { findSheetById, sheetsInOrder } from '@workbook/read/queries';
import { type SheetDocument, type SheetFrameSize, type Workbook, type WorkspacePosition } from '@workbook/core/model';
import type { WorkbookApi } from '@infrastructure/persistence/workbookApi';
import { replayDelta, semantic } from '@application/core/extractionHistory';
import { sheetDocument, workbookWithSheets } from './workbookFactories';

function reconcileMockLifecycleFunctions(current: Workbook, target: Workbook): Workbook {
  if (!target.functions?.length) return target;
  const removed = current.manifest.sheetIds.filter((id) => !target.documents[id]);
  const functions = (removeCustomFunctionSheetBindings(target, removed).functions ?? []).map((fn) => ({
    ...fn, identity: fn.identity ?? crypto.randomUUID(),
  }));
  return target.manifest.sheetIds.reduce<Workbook>(bindCustomFunctionsForSheet, { ...target, functions });
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

export function autosaveClient(overrides: Partial<WorkbookApi> = {}) {
  return {
    writeAxisSizes: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0 })),
    writeNumberFormats: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0 })),
    loadWorkbook: vi.fn().mockResolvedValue(workbookWithSheets([])),
    loadSheet: vi.fn(),
    createSheet: vi.fn(),
    deleteSheet: vi.fn().mockResolvedValue(undefined),
    renameSheet: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0 })),
    updateSheetPosition: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0 })),
    updateSheetFrameLayout: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0 })),
    updateSheetZOrder: vi.fn().mockImplementation(async (updates: Array<{ sheetId: string }>) => ({
      sheets: updates.map(({ sheetId }) => ({ sheetId, revision: 0 })),
    })),
    writeCells: vi.fn().mockImplementation(async (expectedRevisions: readonly { sheetId: string }[]) => ({
      sheets: expectedRevisions.map(({ sheetId }) => ({ sheetId, revision: 0 })),
    })),
    appendRow: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0, rowCount: 0, rowId: 'row-appended' })),
    appendColumn: vi.fn().mockImplementation(async (sheetId: string) => ({ sheetId, revision: 0, columnCount: 0, columnId: 'column-appended' })),
    saveDataModel: vi.fn(),
    setSheetModel: vi.fn(),
    writeSorting: vi.fn(),
    writeAxisOrder: vi.fn(),
    saveModelLifecycle: vi.fn(),
    ...overrides,
  } satisfies Partial<WorkbookApi>;
}

export function persistedWorkbookClient(initialWorkbook: Workbook = workbookWithSheets([])) {
  let persistedWorkbook = initialWorkbook;
  let nextSheetId = sheetsInOrder(initialWorkbook).length + 1;
  let nextTransitionId = 1;
  const receipts = new Map<string, string>();
  const transitions = new Map<string, { before: Workbook; after: Workbook }>();

  const updateSheet = (sheetId: string, update: (sheet: SheetDocument) => SheetDocument) => {
    const sheet = findSheetById(persistedWorkbook, sheetId);
    if (!sheet) throw new Error('sheet-not-found');
    persistedWorkbook = {
      ...persistedWorkbook,
      documents: { ...persistedWorkbook.documents, [sheetId]: update(sheet) },
    };
    return persistedWorkbook;
  };

  return {
    writeSorting: vi.fn(),
    writeAxisOrder: vi.fn(),
    saveModelLifecycle: vi.fn().mockImplementation(async (_before: Workbook, after: Workbook) => {
      persistedWorkbook = structuredClone(after);
      return persistedWorkbook;
    }),
    writeAxisSizes: vi.fn().mockImplementation(async (sheetId: string, writes: readonly AxisSizeWrite[]) =>
      revisionResponse(updateSheet(sheetId, (sheet) => ({ ...sheet, presentation: applyAxisSizeWrites(sheet.presentation, writes) })), sheetId)),
    writeNumberFormats: vi.fn().mockImplementation(async (sheetId: string, writes: readonly FormatWrite[]) =>
      revisionResponse(updateSheet(sheetId, (sheet) => ({ ...sheet, presentation: { ...sheet.presentation, formatOverrides: applyFormatWrites(sheet.presentation.formatOverrides, writes) } })), sheetId)),
    loadWorkbook: vi.fn().mockImplementation(async () => persistedWorkbook),
    loadSheet: vi.fn().mockImplementation(async (sheetId: string) => {
      const sheet = findSheetById(persistedWorkbook, sheetId);
      if (!sheet) throw new Error('sheet-not-found');
      return sheet;
    }),
    createSheet: vi.fn().mockImplementation(async (sheet: Parameters<WorkbookApi['createSheet']>[0]) => {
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
      persistedWorkbook = { ...persistedWorkbook, manifest: { ...persistedWorkbook.manifest, sheetIds: [...persistedWorkbook.manifest.sheetIds, created.id] }, documents: { ...persistedWorkbook.documents, [created.id]: created } };
      return { sheetId: created.id, workbook: persistedWorkbook };
    }),
    deleteSheet: vi.fn().mockImplementation(async (sheetId: string) => {
      if (!findSheetById(persistedWorkbook, sheetId)) throw new Error('sheet-not-found');
      const { [sheetId]: deletedDocument, ...documents } = persistedWorkbook.documents;
      void deletedDocument;
      persistedWorkbook = {
        manifest: {
          ...persistedWorkbook.manifest,
          sheetIds: persistedWorkbook.manifest.sheetIds.filter((id) => id !== sheetId),
        },
        documents,
      };
    }),
    renameSheet: vi.fn().mockImplementation(async (sheetId: string, name: string) => {
      const result = renameSheet(persistedWorkbook, sheetId, name);
      if (result.ok) persistedWorkbook = result.value;
      return revisionResponse(persistedWorkbook, sheetId);
    }),
    updateSheetPosition: vi.fn().mockImplementation(async (sheetId: string, position: WorkspacePosition) =>
      revisionResponse(updateSheet(sheetId, (sheet) => ({
        ...sheet,
        frame: { ...sheet.frame, position },
      })), sheetId)),
    updateSheetFrameLayout: vi.fn().mockImplementation(async (
      sheetId: string,
      position: WorkspacePosition,
      frameSize: SheetFrameSize,
    ) =>
      revisionResponse(updateSheet(sheetId, (sheet) => ({
        ...sheet,
        frame: { ...sheet.frame, position, size: frameSize },
      })), sheetId)),
    updateSheetVisualScale: vi.fn().mockImplementation(async (sheetId: string, visualScale: number) =>
      revisionResponse(updateSheet(sheetId, (sheet) => ({
        ...sheet,
        frame: { ...sheet.frame, visualScale },
      })), sheetId)),
    updateSheetZOrder: vi.fn().mockImplementation(async (
      updates: Array<{ sheetId: string; zIndex: number }>,
    ) => {
      for (const { sheetId, zIndex } of updates) {
        updateSheet(sheetId, (sheet) => ({ ...sheet, frame: { ...sheet.frame, zIndex } }));
      }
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
      return { sheets: expectedRevisions.map(({ sheetId }) => revisionResponse(persistedWorkbook, sheetId)) };
    }),
    replayRecord: vi.fn().mockRejectedValue(new Error('Record replay is not implemented by this test client.')),
    deleteRecord: vi.fn().mockRejectedValue(new Error('Record deletion is not implemented by this test client.')),
    replayRecordDeletion: vi.fn().mockRejectedValue(new Error('Record deletion replay is not implemented by this test client.')),
    admitRecord: vi.fn().mockImplementation(async (sheetId: string, request: Parameters<WorkbookApi['admitRecord']>[1]) => {
      const { rowId, values } = request;
      updateSheet(sheetId, (sheet) => {
        const cells = { ...sheet.content.cells };
        for (const [propertyId, value] of Object.entries(values)) {
          const columnId = sheet.modelColumnBindings?.[propertyId];
          if (columnId && value !== '') cells[cellIdentityKey({ rowId, columnId })] = value;
        }
        return { ...sheet, revision: sheet.revision + 1, content: { ...sheet.content, rows: [...sheet.content.rows, rowId], cells } };
      });
      updateSheet(sheetId, (sheet) => materializeCalculatedRow(persistedWorkbook, sheet, rowId));
      for (const { sheetId: id, order } of request.rowOrders) {
        updateSheet(id, (sheet) => ({ ...sheet, content: { ...sheet.content, rows: [...order] } }));
      }
      return { rowId, alreadyCommitted: false, workbook: persistedWorkbook };
    }),
    appendRow: vi.fn().mockImplementation(async (sheetId: string) => {
      const current = findSheetById(persistedWorkbook, sheetId)!;
      const rowId = `${sheetId}:row:${current.content.rows.length + 1}`;
      const appended = appendRow(current, rowId);
      const withRow = { ...persistedWorkbook, documents: { ...persistedWorkbook.documents, [sheetId]: appended } };
      persistedWorkbook = { ...withRow, documents: { ...withRow.documents, [sheetId]: materializeCalculatedRow(withRow, appended, rowId) } };
      const sheet = findSheetById(persistedWorkbook, sheetId);
      return {
        ...revisionResponse(persistedWorkbook, sheetId),
        rowCount: sheet?.content.rows.length ?? 0,
        rowId,
      };
    }),
    appendColumn: vi.fn().mockImplementation(async (sheetId: string) => {
      const columnId = `${sheetId}:column:${findSheetById(persistedWorkbook, sheetId)!.content.columns.length + 1}`;
      const sheet = findSheetById(updateSheet(sheetId, (current) => appendColumn(current, columnId)), sheetId);
      return {
        ...revisionResponse(persistedWorkbook, sheetId),
        columnCount: sheet?.content.columns.length ?? 0,
        columnId,
      };
    }),
    saveDataModel: vi.fn().mockImplementation(async (model: DataModel) => {
      persistedWorkbook = {
        ...persistedWorkbook,
        dataModels: { ...persistedWorkbook.dataModels, [model.id]: model },
      };
      return model;
    }),
    admitModelLifecycle: vi.fn().mockImplementation(async (operationId: string, before: Workbook, after: Workbook) => {
      const existing = receipts.get(operationId);
      if (existing) return { operationId, transitionId: existing, alreadyCommitted: true, workbook: structuredClone(persistedWorkbook) };
      const transitionId = deterministicSheetId(nextTransitionId++);
      receipts.set(operationId, transitionId);
      persistedWorkbook = reconcileMockLifecycleFunctions(before, structuredClone(after));
      transitions.set(transitionId, { before: structuredClone(before), after: structuredClone(persistedWorkbook) });
      return { operationId, transitionId, alreadyCommitted: false, workbook: structuredClone(persistedWorkbook) };
    }),
    replayModelLifecycle: vi.fn().mockImplementation(async (operationId: string, transitionId: string, direction: 'undo' | 'redo') => {
      const existing = receipts.get(operationId);
      if (existing) return { operationId, transitionId: existing, alreadyCommitted: true, workbook: structuredClone(persistedWorkbook) };
      const transition = transitions.get(transitionId);
      if (!transition) throw new Error('Unknown lifecycle transition');
      const expected = direction === 'undo' ? transition.after : transition.before;
      const target = direction === 'undo' ? transition.before : transition.after;
      const functions = persistedWorkbook.functions;
      const replay = replayDelta(semantic(persistedWorkbook), semantic({ ...expected, functions }), semantic({ ...target, functions }));
      if (!replay.ok) throw new Error('Stale lifecycle transition');
      persistedWorkbook = reconcileMockLifecycleFunctions(persistedWorkbook, replay.value as Workbook);
      receipts.set(operationId, transitionId);
      return { operationId, transitionId, alreadyCommitted: false, workbook: structuredClone(persistedWorkbook) };
    }),
    setSheetModel: vi.fn().mockImplementation(async (sheetId: string, modelId?: string) => {
      updateSheet(sheetId, (sheet) => {
        const { modelId: previousModelId, ...withoutModel } = sheet;
        void previousModelId;
        return modelId === undefined ? withoutModel : { ...sheet, modelId };
      });
      return findSheetById(persistedWorkbook, sheetId)!;
    }),
    setFunction: vi.fn(),
    deleteFunction: vi.fn(),
  } satisfies WorkbookApi;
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
