import type { AffectedWorkbookEntities, CellPersistenceWrite, WorkbookOperationInverse } from './userActions';
import { semantic } from './semanticWorkbook';
import { equal } from './structuralEquality';
import type { AppearanceWrite, AxisSizeWrite, CustomFunction, Workbook } from '@workbook/core/model';
import type { LocalRecordDelta } from './localRecordReplay';

export const CONTENT_HISTORY_MAX_ENTRIES = 100;
export const CONTENT_HISTORY_MAX_BYTES = 64 * 1024;
export const EXTRACTION_HISTORY_MAX_BYTES = 16 * 1024 * 1024;

export type ContentTransaction = {
  identity: number;
  kind: 'cells' | 'extraction' | 'axis-order' | 'axis-size' | 'formatting' | 'model-record' | 'semantic' | 'operation' | 'function';
  writes: readonly CellPersistenceWrite[];
  affected: AffectedWorkbookEntities;
  bytes: number;
  snapshots?: { before: Workbook; after: Workbook };
  order?: { sheetId: string; axis: 'row' | 'column'; before: readonly string[]; after: readonly string[] };
  axisSize?: { sheetId: string; before: readonly AxisSizeWrite[]; after: readonly AxisSizeWrite[] };
  functionChange?: { before?: CustomFunction; after?: CustomFunction };
  operation?: { before: WorkbookOperationInverse; after: WorkbookOperationInverse };
  formatting?: { sheetId: string; before: readonly AppearanceWrite[]; after: readonly AppearanceWrite[] };
  record?: LocalRecordDelta;
};

function extractionBytes(before: Workbook, after: Workbook) {
  return new TextEncoder().encode(JSON.stringify({ before, after })).byteLength;
}

/** Semantic history needs only resources changed by the operation; replay retains the others. */
function semanticSnapshots(before: Workbook, after: Workbook) {
  const left = semantic(before), right = semantic(after);
  const changedSheets = [...new Set([...Object.keys(left.documents), ...Object.keys(right.documents)])]
    .filter((id) => !equal(left.documents[id], right.documents[id]));
  const changedModels = [...new Set([...Object.keys(left.dataModels ?? {}), ...Object.keys(right.dataModels ?? {})])]
    .filter((id) => !equal(left.dataModels?.[id], right.dataModels?.[id]));
  const functionChanged = !equal(left.functions, right.functions);
  const project = (workbook: Workbook): Workbook => ({
    manifest: workbook.manifest,
    documents: Object.fromEntries(changedSheets.flatMap((id) => workbook.documents[id] ? [[id, workbook.documents[id]]] : [])),
    dataModels: Object.fromEntries(changedModels.flatMap((id) => workbook.dataModels?.[id] ? [[id, workbook.dataModels[id]]] : [])),
    ...(functionChanged ? { functions: workbook.functions } : {}),
  });
  return { before: project(before), after: project(after) };
}

function cloneTransaction(transaction: ContentTransaction): ContentTransaction {
  return {
    identity: transaction.identity,
    kind: transaction.kind,
    writes: transaction.writes.map((write) => ({ ...write })),
    affected: {
      sheetIds: [...transaction.affected.sheetIds],
      cells: transaction.affected.cells.map(({ sheetId, cell }) => ({ sheetId, cell: { ...cell } })),
    },
    bytes: transaction.bytes,
    ...(transaction.snapshots && { snapshots: structuredClone(transaction.snapshots) }),
    ...(transaction.order && { order: structuredClone(transaction.order) }),
    ...(transaction.axisSize && { axisSize: structuredClone(transaction.axisSize) }),
    ...(transaction.functionChange && { functionChange: structuredClone(transaction.functionChange) }),
    ...(transaction.operation && { operation: structuredClone(transaction.operation) }),
    ...(transaction.formatting && { formatting: structuredClone(transaction.formatting) }),
    ...(transaction.record && { record: structuredClone(transaction.record) }),
  };
}

/** Session-local, bounded history. Oversized cell transactions are not retained. */
export class ContentHistory {
  private nextIdentity = 0;
  private undoStack: ContentTransaction[] = [];
  private redoStack: ContentTransaction[] = [];
  private generation = 0;
  private undoBytes = 0;
  private redoBytes = 0;

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  clear() { this.generation++; this.undoStack = []; this.undoBytes = 0; this.clearRedo(); }
  /** Returns a copy so inspection cannot alter a transaction retained for replay. */
  peekUndo() { const transaction = this.undoStack[this.undoStack.length - 1]; return transaction && cloneTransaction(transaction); }
  /** Returns a copy so inspection cannot alter a transaction retained for replay. */
  peekRedo() { const transaction = this.redoStack[this.redoStack.length - 1]; return transaction && cloneTransaction(transaction); }

  record(writes: readonly CellPersistenceWrite[], affected: AffectedWorkbookEntities) {
    const transaction = cloneTransaction({
      identity: this.nextIdentity++, kind: 'cells',
      writes,
      affected,
      bytes: new TextEncoder().encode(JSON.stringify({ writes, affected, identity: this.nextIdentity - 1 })).byteLength,
    });
    this.clearRedo();
    if (transaction.bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.undoStack.push(transaction); this.undoBytes += transaction.bytes;
    this.trimUndo();
  }
  /** Prepare the exact bounded replay entry before dispatch; preparation leaves stacks unchanged. */
  prepareExtraction(before: Workbook, after: Workbook) {
    const transaction: ContentTransaction = {
      identity: this.nextIdentity++, kind: 'extraction', writes: [],
      affected: { sheetIds: [...new Set([...before.manifest.sheetIds, ...after.manifest.sheetIds])], cells: [] },
      bytes: 0, snapshots: structuredClone({ before, after }),
    };
    // Account for the serialized byte count itself.
    const updateBytes = () => {
      let previous: number;
      do {
        previous = transaction.bytes;
        transaction.bytes = new TextEncoder().encode(JSON.stringify(transaction)).byteLength;
      } while (transaction.bytes !== previous);
    };
    updateBytes();
    if (transaction.bytes > EXTRACTION_HISTORY_MAX_BYTES) return undefined;
    let recorded = false;
    return () => {
      if (recorded) return;
      recorded = true;
      this.clearRedo();
      this.pushUndo(transaction);
    };
  }
  canRecordExtraction(before: Workbook, after: Workbook) {
    const identity = this.nextIdentity;
    const prepared = this.prepareExtraction(before, after);
    this.nextIdentity = identity;
    return !!prepared;
  }
  recordExtraction(before: Workbook, after: Workbook) {
    const prepared = this.prepareExtraction(before, after);
    if (!prepared) return { ok: false, reason: 'extraction-history-too-large' } as const;
    prepared();
    return { ok: true } as const;
  }
  canRecordSemantic(before: Workbook, after: Workbook) {
    const snapshots = semanticSnapshots(before, after);
    return extractionBytes(snapshots.before, snapshots.after) + this.identityBytes() <= EXTRACTION_HISTORY_MAX_BYTES;
  }
  /** Reserve a position when an asynchronous mutation is accepted, not when it settles. */
  reserve() { return { identity: this.nextIdentity++, generation: this.generation }; }
  recordSemantic(before: Workbook, after: Workbook, reservation?: { identity: number; generation: number }) {
    if (reservation && reservation.generation !== this.generation) return false;
    if (equal(semantic(before), semantic(after))) return false;
    const snapshots = semanticSnapshots(before, after);
    const bytes = extractionBytes(snapshots.before, snapshots.after) + this.identityBytes();
    if (bytes > EXTRACTION_HISTORY_MAX_BYTES) return false;
    this.clearRedo();
    this.pushOrderedUndo(cloneTransaction({ identity: reservation?.identity ?? this.nextIdentity++, kind: 'semantic', writes: [],
      affected: { sheetIds: [...new Set([...before.manifest.sheetIds, ...after.manifest.sheetIds])], cells: [] },
      bytes, snapshots }));
    return true;
  }
  recordOrder(order: NonNullable<ContentTransaction['order']>) {
    const bytes = new TextEncoder().encode(JSON.stringify(order)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) return { ok: false, reason: 'order-history-too-large' } as const;
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'axis-order', order, writes: [], affected: { sheetIds: [order.sheetId], cells: [] }, bytes }));
    return { ok: true } as const;
  }
  recordFunction(functionChange: NonNullable<ContentTransaction['functionChange']>) {
    if (equal(functionChange.before, functionChange.after)) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(functionChange)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return false; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'function', functionChange, writes: [], affected: { sheetIds: [], cells: [] }, bytes }));
    return true;
  }
  recordOperation(operation: NonNullable<ContentTransaction['operation']>, affected: AffectedWorkbookEntities) {
    const bytes = new TextEncoder().encode(JSON.stringify(operation)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'operation', operation, writes: [], affected, bytes }));
  }
  recordAxisSize(axisSize: NonNullable<ContentTransaction['axisSize']>) {
    const bytes = new TextEncoder().encode(JSON.stringify(axisSize)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'axis-size', axisSize, writes: [], affected: { sheetIds: [axisSize.sheetId], cells: [] }, bytes }));
  }
  recordFormatting(formatting: NonNullable<ContentTransaction['formatting']>) {
    const bytes = new TextEncoder().encode(JSON.stringify(formatting)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'formatting', formatting, writes: [], affected: { sheetIds: [formatting.sheetId], cells: [] }, bytes }));
  }
  recordModelRecord(record: LocalRecordDelta) {
    const bytes = new TextEncoder().encode(JSON.stringify(record)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'model-record', record, writes: [], affected: { sheetIds: [record.sheetId], cells: [] }, bytes }));
  }
  commitUndo() { const transaction = this.undoStack.pop(); if (!transaction) return; this.undoBytes -= transaction.bytes; this.pushRedo(transaction); }
  commitRedo() { const transaction = this.redoStack.pop(); if (!transaction) return; this.redoBytes -= transaction.bytes; this.pushUndo(transaction); }

  commitGuarded(direction: 'undo' | 'redo', identity: number) {
    const stack = direction === 'undo' ? this.undoStack : this.redoStack;
    const current = stack[stack.length - 1];
    if (!current || current.identity !== identity) return false;
    if (direction === 'undo') this.commitUndo(); else this.commitRedo();
    return true;
  }

  private identityBytes() { return new TextEncoder().encode(JSON.stringify(this.nextIdentity)).byteLength; }
  private clearRedo() { this.redoStack = []; this.redoBytes = 0; }
  private pushOrderedUndo(transaction: ContentTransaction) {
    const index = this.undoStack.findIndex((entry) => entry.identity > transaction.identity);
    if (index < 0) this.undoStack.push(transaction); else this.undoStack.splice(index, 0, transaction);
    this.undoBytes += transaction.bytes; this.trimUndo();
  }
  private pushUndo(transaction: ContentTransaction) { this.undoStack.push(transaction); this.undoBytes += transaction.bytes; this.trimUndo(); }
  private pushRedo(transaction: ContentTransaction) { this.redoStack.push(transaction); this.redoBytes += transaction.bytes; }
  private trimUndo() {
    const bytesFor = (kind: ContentTransaction['kind']) => this.undoStack.reduce((sum, entry) => sum + (entry.kind === kind ? entry.bytes : 0), 0);
    while (this.undoStack.length > 0 && (this.undoStack.length > CONTENT_HISTORY_MAX_ENTRIES || bytesFor('cells') + bytesFor('axis-order') + bytesFor('axis-size') + bytesFor('operation') + bytesFor('function') + bytesFor('formatting') + bytesFor('model-record') > CONTENT_HISTORY_MAX_BYTES || bytesFor('extraction') + bytesFor('semantic') > EXTRACTION_HISTORY_MAX_BYTES)) {
      const evicted = this.undoStack.shift()!; this.undoBytes -= evicted.bytes;
    }
  }
}
