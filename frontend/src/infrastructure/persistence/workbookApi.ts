import { decodeSheetCreationReceipt, type SheetCreationReceipt, type SheetCreationWireReceipt } from './sheetCreationReceipt';
import { validAuthoritativeFunctions, validLifecycleBundle } from '@application/core/lifecycleFunctionValidation';
import { functionTransport } from './workbookFunctionTransport';
import { isValidCellAppearance, validFormatWrites } from '@workbook/core/numberFormat';
import { validAxisSizeWrites } from '@workbook/core/axisSizePolicy';
import { DEFAULT_SHEET_FRAME_SIZE, isValidSheetVisualScale, WORKBOOK_SCHEMA_VERSION, type AxisSizeWrite, type DataModel, type ModelColumnType, type FormatWrite, type SheetDocument, type SheetFrameSize, type SheetPresentation, type Workbook, type WorkbookManifest, type WorkspacePosition } from '@workbook/core/model';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { cellIdentityFromKey } from '@workbook/core/cellIdentity';
import { validSorting } from '@workbook/core/sorting';
import { modelBindingError } from '@workbook/core/modelBindingValidation';
import type { SortCriterion } from '@workbook/core/model';
import type { ModelFormulaBindings } from '@workbook/core/modelFormula';
import type { RecordAdmissionRequest, RecordAdmissionResult } from '@application/core/recordAdmission';
import type { RecordDeletionRequest, RecordDeletionResult, RecordReplayRequest, RecordReplayResult } from '@application/core/recordReplay';

type ApiErrorBody = {
  error?: string;
  sheetId?: string;
  expectedRevision?: number;
  actualRevision?: number;
  scope?: string;
};

export type WorkbookManifestResponse = {
  version: number;
  revision: number;
  sheetIds: string[];
};

export type CellContentResponse = {
  rowId: string;
  columnId: string;
  content: string;
};

export type SheetDocumentResponse = {
  id: string;
  revision: number;
  name: string;
  frame: {
    position: Partial<WorkspacePosition>;
    size?: Partial<SheetFrameSize>;
    visualScale: number;
    zIndex: number;
  };
  presentation: Omit<SheetPresentation, 'formatOverrides'> & { formatOverrides?: Partial<NonNullable<SheetPresentation['formatOverrides']>> };
  content: {
    kind: 'tabular';
    rows: string[];
    columns: string[];
    cells: CellContentResponse[];
  };
  modelId?: string;
  modelColumnBindings?: Record<string, string>;
  columnNames?: Record<string, string>;
  modelFormulaBindings?: ModelFormulaBindings;
  sorting?: readonly SortCriterion[];
};

export type WorkbookBundleResponse = {
  manifest: WorkbookManifestResponse;
  documents: SheetDocumentResponse[];
  dataModels: DataModelResponse[];
  functions: NonNullable<Workbook['functions']>;
};

export type LifecycleReceipt = { operationId: string; transitionId: string; alreadyCommitted: boolean; workbook: Workbook };
type LifecycleWireReceipt = Omit<LifecycleReceipt, 'workbook'> & { workbook: WorkbookBundleResponse };

function decodeLifecycleReceipt(result: LifecycleWireReceipt, operationId: string, transitionId?: string): LifecycleReceipt {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!result || typeof result.operationId !== 'string' || result.operationId.toLowerCase() !== operationId.toLowerCase()
    || typeof result.transitionId !== 'string' || !uuid.test(result.transitionId)
    || (transitionId !== undefined && result.transitionId.toLowerCase() !== transitionId.toLowerCase())
    || typeof result.alreadyCommitted !== 'boolean' || !result.workbook) throw new Error('Invalid lifecycle receipt.');
  if (!validLifecycleBundle(result.workbook)) throw new Error('Invalid lifecycle receipt.');
  return { ...result, workbook: decodeWorkbookBundle(result.workbook) };
}

export type DataModelResponse = { id: string; name: string; columns: ModelColumnResponse[] };
export type ModelColumnResponse = { id: string; name: string; kind: 'manual' | 'calculated'; type: ModelColumnType; formula?: string };

export type SheetRevisionResponse = {
  sheetId: string;
  revision: number;
};

export type CellPatchWrite = {
  sheetId: string;
  rowId: string;
  columnId: string;
  raw: string;
};

export type CellPatchResponse = {
  sheets: SheetRevisionResponse[];
};

export type RowAppendResponse = SheetRevisionResponse & {
  rowCount: number;
  rowId: string;
};

export type ColumnAppendResponse = SheetRevisionResponse & {
  columnCount: number;
  columnId: string;
};

export type SheetZOrderUpdate = {
  sheetId: string;
  expectedRevision: number;
  zIndex: number;
};

export type UpdateSheetZOrderResponse = {
  sheets: SheetRevisionResponse[];
};

export type RevisionedMutationOptions = {
  revision?: number;
};

export class WorkbookApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly context?: Omit<ApiErrorBody, 'error'>,
  ) {
    super(message);
    this.name = 'WorkbookApiError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const errorBody = payload as ApiErrorBody | undefined;
    const code = typeof errorBody?.error === 'string' ? errorBody.error : undefined;
    throw new WorkbookApiError(code ?? `Workbook request failed with status ${response.status}.`, response.status, code, errorBody);
  }

  return payload as T;
}

async function requestVoid(url: string, init?: RequestInit): Promise<void> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    const errorBody = payload as ApiErrorBody | undefined;
    const code = typeof errorBody?.error === 'string' ? errorBody.error : undefined;
    throw new WorkbookApiError(code ?? `Workbook request failed with status ${response.status}.`, response.status, code, errorBody);
  }
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value);
}

export const workbookApi = {
  ...functionTransport(requestJson, encodeWorkbookBundle, decodeWorkbookBundle),
  admitModelLifecycle(operationId: string, before: Workbook, after: Workbook): Promise<LifecycleReceipt> {
    return requestJson<LifecycleWireReceipt>('/api/workbook/model-lifecycle', {
      method: 'PUT', body: JSON.stringify({ operationId, before: encodeWorkbookBundle(before), after: encodeWorkbookBundle(after) }),
    }).then((result) => decodeLifecycleReceipt(result, operationId));
  },
  replayModelLifecycle(operationId: string, transitionId: string, direction: 'undo' | 'redo'): Promise<LifecycleReceipt> {
    return requestJson<LifecycleWireReceipt>(`/api/workbook/model-lifecycle/${encodePathSegment(transitionId)}/replay`, {
      method: 'POST', body: JSON.stringify({ operationId, direction }),
    }).then((result) => decodeLifecycleReceipt(result, operationId, transitionId));
  },
  deleteRecord(sheetId: string, rowId: string, request: RecordDeletionRequest): Promise<RecordDeletionResult> {
    return requestJson<Omit<RecordDeletionResult, 'workbook'> & { workbook: WorkbookBundleResponse }>(`/api/sheets/${encodePathSegment(sheetId)}/records/${encodePathSegment(rowId)}/deletions`, {
      method: 'POST', body: JSON.stringify({ ...request, before: encodeWorkbookBundle(request.before) }),
    }).then((result) => ({ ...result, workbook: decodeWorkbookBundle(result.workbook) }));
  },
  replayRecordDeletion(sheetId: string, rowId: string, deletionId: string, request: RecordReplayRequest): Promise<RecordDeletionResult> {
    return requestJson<Omit<RecordDeletionResult, 'workbook'> & { workbook: WorkbookBundleResponse }>(`/api/sheets/${encodePathSegment(sheetId)}/records/${encodePathSegment(rowId)}/deletions/${encodePathSegment(deletionId)}/replay`, {
      method: 'POST', body: JSON.stringify({ ...request, before: encodeWorkbookBundle(request.before) }),
    }).then((result) => ({ ...result, workbook: decodeWorkbookBundle(result.workbook) }));
  },
  replayRecord(sheetId: string, rowId: string, request: RecordReplayRequest): Promise<RecordReplayResult> {
    return requestJson<Omit<RecordReplayResult, 'workbook'> & { workbook: WorkbookBundleResponse }>(`/api/sheets/${encodePathSegment(sheetId)}/records/${encodePathSegment(rowId)}/replay`, {
      method: 'POST', body: JSON.stringify({ ...request, before: encodeWorkbookBundle(request.before) }),
    }).then((result) => ({ ...result, workbook: decodeWorkbookBundle(result.workbook) }));
  },
  admitRecord(sheetId: string, request: RecordAdmissionRequest): Promise<RecordAdmissionResult> {
    return requestJson<{ rowId: string; alreadyCommitted: boolean; workbook: WorkbookBundleResponse }>(`/api/sheets/${encodePathSegment(sheetId)}/records`, {
      method: 'POST',
      body: JSON.stringify({ rowId: request.rowId, values: request.values, before: encodeWorkbookBundle(request.before), rowOrders: request.rowOrders }),
      headers: revisionHeaders({ revision: request.revision }),
    }).then((result) => ({ ...result, workbook: decodeWorkbookBundle(result.workbook) }));
  },
  writeSorting(sheetId: string, sorting: readonly SortCriterion[], order: readonly string[], revision: number): Promise<SheetDocument> {
    return requestJson<SheetDocumentResponse>(`/api/sheets/${encodePathSegment(sheetId)}/sorting`, {
      method: 'PUT', body: JSON.stringify({ sorting, order }), headers: revisionHeaders({ revision }),
    }).then(decodeSheetDocument);
  },
  writeAxisOrder(sheetId: string, axis: 'row' | 'column', order: readonly string[], revision: number): Promise<SheetDocument> {
    return requestJson<SheetDocumentResponse>(`/api/sheets/${encodePathSegment(sheetId)}/axis-order`, {
      method: 'PUT', body: JSON.stringify({ axis, order }), headers: revisionHeaders({ revision }),
    }).then(decodeSheetDocument);
  },
  saveModelLifecycle(before: Workbook, after: Workbook): Promise<Workbook> {
    return requestJson<WorkbookBundleResponse>('/api/workbook/model-lifecycle', {
      method: 'PUT', body: JSON.stringify({ before: encodeWorkbookBundle(before), after: encodeWorkbookBundle(after) }),
    }).then(decodeWorkbookBundle);
  },
  writeAxisSizes(sheetId: string, writes: readonly AxisSizeWrite[], options: RevisionedMutationOptions = {}): Promise<SheetRevisionResponse> {
    return requestJson<SheetRevisionResponse>(`/api/sheets/${encodePathSegment(sheetId)}/presentation`, {
      method: 'PATCH', body: JSON.stringify({ writes }), headers: revisionHeaders(options),
    });
  },
  writeNumberFormats(sheetId: string, writes: readonly FormatWrite[], options: RevisionedMutationOptions = {}): Promise<SheetRevisionResponse> {
    return requestJson<SheetRevisionResponse>(`/api/sheets/${encodePathSegment(sheetId)}/presentation`, {
      method: 'PATCH', body: JSON.stringify({ formatWrites: writes }), headers: revisionHeaders(options),
    });
  },

  loadWorkbook(): Promise<Workbook> { return requestJson<WorkbookBundleResponse>('/api/workbook/bundle').then(decodeWorkbookBundle); },

  loadSheet(sheetId: string): Promise<SheetDocument> { return requestJson<SheetDocumentResponse>(`/api/sheets/${encodePathSegment(sheetId)}`).then(decodeSheetDocument); },

  createSheet(
    sheet: { name: string; position: WorkspacePosition; frameSize?: SheetFrameSize; visualScale?: number; zIndex?: number },
  ): Promise<SheetCreationReceipt> {
    const requestBody = {
      name: sheet.name,
      position: sheet.position,
      ...(sheet.frameSize === undefined ? {} : { frameSize: sheet.frameSize }),
      ...(sheet.visualScale === undefined ? {} : { visualScale: sheet.visualScale }),
      ...(sheet.zIndex === undefined ? {} : { zIndex: sheet.zIndex }),
    };

    return requestJson<SheetCreationWireReceipt<WorkbookBundleResponse>>('/api/sheets', {
      method: 'POST',
      body: JSON.stringify(requestBody),
    }).then((receipt) => decodeSheetCreationReceipt(receipt, decodeWorkbookBundle));
  },

  deleteSheet(sheetId: string, options: RevisionedMutationOptions = {}): Promise<void> {
    return requestVoid(`/api/sheets/${encodePathSegment(sheetId)}`, {
      method: 'DELETE',
      headers: revisionHeaders(options),
    });
  },

  renameSheet(sheetId: string, name: string, options: RevisionedMutationOptions = {}): Promise<SheetRevisionResponse> {
    return requestJson<SheetRevisionResponse>(`/api/sheets/${encodePathSegment(sheetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
      headers: revisionHeaders(options),
    });
  },

  updateSheetPosition(
    sheetId: string,
    position: WorkspacePosition,
    options: RevisionedMutationOptions = {},
  ): Promise<SheetRevisionResponse> {
    return requestJson<SheetRevisionResponse>(`/api/sheets/${encodePathSegment(sheetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ position }),
      headers: revisionHeaders(options),
    });
  },

  updateSheetFrameLayout(
    sheetId: string,
    position: WorkspacePosition,
    frameSize: SheetFrameSize,
    options: RevisionedMutationOptions = {},
  ): Promise<SheetRevisionResponse> {
    return requestJson<SheetRevisionResponse>(`/api/sheets/${encodePathSegment(sheetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ position, frameSize }),
      headers: revisionHeaders(options),
    });
  },

  updateSheetVisualScale(
    sheetId: string,
    visualScale: number,
    options: RevisionedMutationOptions = {},
  ): Promise<SheetRevisionResponse> {
    return requestJson<SheetRevisionResponse>(`/api/sheets/${encodePathSegment(sheetId)}`, {
      method: 'PATCH', body: JSON.stringify({ visualScale }), headers: revisionHeaders(options),
    });
  },

  updateSheetZOrder(updates: SheetZOrderUpdate[]): Promise<UpdateSheetZOrderResponse> {
    return requestJson<UpdateSheetZOrderResponse>('/api/workbook/sheet-z-order', {
      method: 'PATCH',
      body: JSON.stringify({ updates }),
    });
  },

  writeCells(
    expectedRevisions: readonly { sheetId: string; revision: number }[],
    cells: readonly CellPatchWrite[],
  ): Promise<CellPatchResponse> {
    return requestJson<CellPatchResponse>('/api/cells', {
      method: 'PATCH',
      body: JSON.stringify({ expectedRevisions, cells }),
    });
  },

  appendRow(sheetId: string, options: RevisionedMutationOptions = {}): Promise<RowAppendResponse> {
    return requestJson<RowAppendResponse>(`/api/sheets/${encodePathSegment(sheetId)}/rows`, {
      method: 'POST',
      headers: revisionHeaders(options),
    });
  },

  appendColumn(sheetId: string, options: RevisionedMutationOptions = {}): Promise<ColumnAppendResponse> {
    return requestJson<ColumnAppendResponse>(`/api/sheets/${encodePathSegment(sheetId)}/columns`, {
      method: 'POST',
      headers: revisionHeaders(options),
    });
  },

  saveDataModel(model: DataModel): Promise<DataModel> {
    const request = { name: model.name, columns: model.columns };
    return requestJson<DataModelResponse>(`/api/data-models/${encodePathSegment(model.id)}`, {
      method: 'PUT',
      body: JSON.stringify(request),
    }).then(decodeDataModel);
  },

  setSheetModel(sheetId: string, modelId?: string, modelColumnBindings?: Readonly<Record<string, string>>): Promise<SheetDocument> {
    return requestJson<SheetDocumentResponse>(`/api/sheets/${encodePathSegment(sheetId)}/model`, {
      method: 'PUT',
      body: JSON.stringify({ modelId: modelId ?? null, ...(modelColumnBindings === undefined ? {} : { modelColumnBindings }) }),
    }).then(decodeSheetDocument);
  },
};

export type WorkbookApi = typeof workbookApi;

function revisionHeaders(options: RevisionedMutationOptions): HeadersInit {
  return options.revision === undefined ? {} : { 'If-Match': String(options.revision) };
}

export function decodeWorkbookBundle(bundle: WorkbookBundleResponse): Workbook {
  if (!validAuthoritativeFunctions(bundle.functions, bundle.manifest.sheetIds)) invalidReadContract('invalid function declarations');
  const documents = new Map<string, SheetDocumentResponse>();
  for (const document of bundle.documents) {
    if (documents.has(document.id)) invalidReadContract(`duplicate sheet document ${document.id}`);
    documents.set(document.id, document);
  }

  if (new Set(bundle.manifest.sheetIds).size !== bundle.manifest.sheetIds.length) {
    invalidReadContract('duplicate manifest sheet id');
  }
  if (documents.size !== bundle.manifest.sheetIds.length) {
    invalidReadContract('manifest membership does not match sheet documents');
  }

  if (bundle.manifest.version !== WORKBOOK_SCHEMA_VERSION) {
    invalidReadContract(`unsupported workbook version ${bundle.manifest.version}`);
  }
  const manifest: WorkbookManifest = {
    version: WORKBOOK_SCHEMA_VERSION,
    revision: bundle.manifest.revision,
    sheetIds: [...bundle.manifest.sheetIds],
  };
  const decodedDocuments = bundle.manifest.sheetIds.map((sheetId) => {
      const document = documents.get(sheetId);
      if (!document) invalidReadContract(`missing sheet document ${sheetId}`);
      return decodeSheetDocument(document);
    });
  if (new Set(bundle.dataModels.map((model) => model.id)).size !== bundle.dataModels.length) {
    invalidReadContract('duplicate data model id');
  }
  const dataModels = Object.fromEntries(bundle.dataModels.map((model) => [model.id, decodeDataModel(model)]));
  for (const document of decodedDocuments) {
    const error = modelBindingError(document, dataModels);
    if (error) invalidReadContract(error);
  }

  return {
    manifest,
    documents: Object.fromEntries(decodedDocuments.map((document) => [document.id, document])),
    dataModels,
    functions: structuredClone(bundle.functions),
  };
}

export function decodeSheetDocument(document: SheetDocumentResponse): SheetDocument {
  if (document.content.kind !== 'tabular') invalidReadContract(`unsupported sheet content ${document.content.kind}`);
  const rowIndices = uniqueIndices(document.content.rows, 'row');
  const columnIndices = uniqueIndices(document.content.columns, 'column');
  const cells: Record<string, string> = {};
  if (document.sorting !== undefined && (!Array.isArray(document.sorting) || document.sorting.some((criterion) => !criterion || typeof criterion !== 'object') || !validSorting(document.content.columns, document.sorting))) invalidReadContract('invalid sorting criteria');

  if (document.columnNames !== undefined && (!document.columnNames || Array.isArray(document.columnNames)
      || typeof document.columnNames !== 'object'
      || Object.entries(document.columnNames).some(([id, name]) => !columnIndices.has(id) || typeof name !== 'string' || !name.trim() || name !== name.trim())
      || new Set(Object.values(document.columnNames)).size !== Object.keys(document.columnNames).length
      || Object.values(document.modelColumnBindings ?? {}).some((id) => Object.prototype.hasOwnProperty.call(document.columnNames, id)))) {
    invalidReadContract('invalid column names');
  }

  if (document.modelColumnBindings !== undefined && (!document.modelColumnBindings || Array.isArray(document.modelColumnBindings)
      || typeof document.modelColumnBindings !== 'object'
      || Object.entries(document.modelColumnBindings).some(([propertyId, columnId]) => !propertyId || typeof columnId !== 'string' || !columnId)
      || (document.modelId === undefined && Object.keys(document.modelColumnBindings).length > 0)
      || Object.values(document.modelColumnBindings).some((columnId) => !columnIndices.has(columnId))
      || new Set(Object.values(document.modelColumnBindings)).size !== Object.keys(document.modelColumnBindings).length)) {
    invalidReadContract('invalid model column bindings');
  }

  for (const cell of document.content.cells) {
    const rowIndex = rowIndices.get(cell.rowId);
    const columnIndex = columnIndices.get(cell.columnId);
    if (rowIndex === undefined || columnIndex === undefined) {
      invalidReadContract(`cell coordinate does not belong to sheet ${document.id}`);
    }
    const identityKey = cellIdentityKey({ rowId: cell.rowId, columnId: cell.columnId });
    if (Object.prototype.hasOwnProperty.call(cells, identityKey)) {
      invalidReadContract(`duplicate cell coordinate ${cell.rowId}/${cell.columnId}`);
    }
    cells[identityKey] = cell.content;
  }

  const presentation = document.presentation;
  if (!presentation || !presentation.rowHeights || !presentation.columnWidths
      || Array.isArray(presentation.rowHeights) || Array.isArray(presentation.columnWidths)
      || typeof presentation.rowHeights !== 'object' || typeof presentation.columnWidths !== 'object') {
    invalidReadContract('missing or malformed sheet presentation');
  }
  const overrides: AxisSizeWrite[] = [
    ...Object.entries(presentation.rowHeights).map(([axisId, size]) => ({ axis: 'row' as const, axisId, size })),
    ...Object.entries(presentation.columnWidths).map(([axisId, size]) => ({ axis: 'column' as const, axisId, size })),
  ];
  if (overrides.some((write) => typeof write.size !== 'number')
      || (overrides.length > 0 && !validAxisSizeWrites({ ...document.content, cells: {} }, overrides))) {
    invalidReadContract('invalid sheet presentation override');
  }
  if (!document.frame || !isValidSheetVisualScale(document.frame.visualScale)) {
    invalidReadContract('invalid sheet visual scale');
  }

  const sparseFormats = presentation.formatOverrides;
  if (sparseFormats !== undefined && (!sparseFormats || typeof sparseFormats !== 'object' || Array.isArray(sparseFormats)
      || ['rows', 'columns', 'cells'].some((scope) => {
        const value = sparseFormats[scope as keyof typeof sparseFormats];
        return value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value));
      }))) invalidReadContract('invalid appearance overrides');
  const formats = sparseFormats === undefined ? undefined : {
    rows: sparseFormats.rows === undefined ? {} : sparseFormats.rows,
    columns: sparseFormats.columns === undefined ? {} : sparseFormats.columns,
    cells: sparseFormats.cells === undefined ? {} : sparseFormats.cells,
  };
  if (formats !== undefined && (Object.values(formats.rows).some((format) => !isValidCellAppearance(format))
      || Object.values(formats.columns).some((format) => !isValidCellAppearance(format))
      || Object.values(formats.cells).some((format) => !isValidCellAppearance(format)))) invalidReadContract('invalid appearance overrides');
  if (formats !== undefined) {
    const formatWrites = [
      ...Object.entries(formats.rows).map(([targetId, properties]) => ({ scope: 'row' as const, targetId, properties })),
      ...Object.entries(formats.columns).map(([targetId, properties]) => ({ scope: 'column' as const, targetId, properties })),
      ...Object.entries(formats.cells).map(([targetId, properties]) => ({ scope: 'cell' as const, targetId, properties })),
    ];
    if (formatWrites.length > 0 && !validFormatWrites(document.content, formatWrites)) invalidReadContract('invalid number format overrides');
  }
  return {
    presentation: { rowHeights: { ...presentation.rowHeights }, columnWidths: { ...presentation.columnWidths }, ...(formats === undefined ? {} : { formatOverrides: { rows: { ...formats.rows }, columns: { ...formats.columns }, cells: { ...formats.cells } } }) },
    id: document.id,
    name: document.name,
    revision: document.revision,
    frame: {
      position: { x: document.frame.position.x ?? 0, y: document.frame.position.y ?? 0 },
      size: {
        width: document.frame.size?.width ?? DEFAULT_SHEET_FRAME_SIZE.width,
        height: document.frame.size?.height ?? DEFAULT_SHEET_FRAME_SIZE.height,
      },
      visualScale: document.frame.visualScale,
      zIndex: document.frame.zIndex,
    },
    content: {
      kind: 'tabular',
      rows: [...document.content.rows],
      columns: [...document.content.columns],
      cells,
    },
    ...(document.sorting === undefined || document.sorting.length === 0 ? {} : { sorting: document.sorting.map((criterion) => ({ ...criterion })) }),
    ...(document.modelId === undefined ? {} : { modelId: document.modelId }),
    ...(document.modelColumnBindings === undefined ? {} : { modelColumnBindings: { ...document.modelColumnBindings } }),
    ...(document.columnNames === undefined || Object.keys(document.columnNames).length === 0 ? {} : { columnNames: { ...document.columnNames } }),
    ...(document.modelFormulaBindings === undefined ? {} : { modelFormulaBindings: structuredClone(document.modelFormulaBindings) }),
  };
}

export function encodeWorkbookBundle(workbook: Workbook): WorkbookBundleResponse {
  return {
    manifest: workbook.manifest,
    dataModels: Object.values(workbook.dataModels ?? {}).map((model) => ({ ...model, columns: [...model.columns] })),
    functions: structuredClone(workbook.functions ?? []),
    documents: workbook.manifest.sheetIds.map((id) => {
      const sheet = workbook.documents[id]!;
      return { ...sheet, content: { ...sheet.content, cells: Object.entries(sheet.content.cells).map(([key, content]) => ({ ...cellIdentityFromKey(key)!, content })) } };
    }),
  };
}

function uniqueIndices(ids: string[], label: string): Map<string, number> {
  const indices = new Map(ids.map((id, index) => [id, index]));
  if (indices.size !== ids.length) invalidReadContract(`duplicate ${label} id`);
  return indices;
}

function invalidReadContract(detail: string): never {
  throw new WorkbookApiError(`Invalid workbook read contract: ${detail}.`, undefined, 'invalid-workbook-read-contract');
}

export function decodeDataModel(model: DataModelResponse): DataModel {
  if (!model.id.trim() || !model.name.trim() || new Set(model.columns.map((column) => column.id)).size !== model.columns.length || new Set(model.columns.map((column) => column.name.trim())).size !== model.columns.length) invalidReadContract('invalid model declaration');
  const columns = model.columns.map((column) => {
    if (!column.id.trim() || !column.name.trim() || !['string', 'int', 'float', 'boolean', 'date', 'datetime'].includes(column.type)) invalidReadContract('invalid model column');
    if (column.kind === 'manual' && column.formula === undefined) return { id: column.id, name: column.name, kind: 'manual' as const, type: column.type };
    if (column.kind === 'calculated' && typeof column.formula === 'string' && column.formula.trim()) return { id: column.id, name: column.name, kind: 'calculated' as const, type: column.type, formula: column.formula };
    invalidReadContract('invalid model formula');
  });
  return { id: model.id, name: model.name, columns };
}
