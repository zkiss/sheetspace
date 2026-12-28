import type { AffectedWorkbookEntities, CellPersistenceWrite } from './userActions';
import type { AppearanceWrite, Workbook } from '@workbook/core/model';
import type { LocalRecordDelta } from './localRecordReplay';

export const CONTENT_HISTORY_MAX_ENTRIES = 100;
export const CONTENT_HISTORY_MAX_BYTES = 64 * 1024;
export const EXTRACTION_HISTORY_MAX_BYTES = 16 * 1024 * 1024;

export type ContentTransaction = {
  identity: number;
  kind: 'cells' | 'extraction' | 'axis-order' | 'formatting' | 'model-record' | 'semantic';
  writes: readonly CellPersistenceWrite[];
  affected: AffectedWorkbookEntities;
  bytes: number;
  snapshots?: { before: Workbook; after: Workbook };
  transitionId?: string;
  order?: { sheetId: string; axis: 'row' | 'column'; before: readonly string[]; after: readonly string[] };
  formatting?: { sheetId: string; before: readonly AppearanceWrite[]; after: readonly AppearanceWrite[] };
  record?: { sheetId: string; rowId: string; deletionId?: string };
  localRecord?: LocalRecordDelta;
};

function extractionBytes(before: Workbook, after: Workbook) {
  return new TextEncoder().encode(JSON.stringify({ before, after })).byteLength;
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
    ...(transaction.transitionId && { transitionId: transaction.transitionId }),
    ...(transaction.order && { order: structuredClone(transaction.order) }),
    ...(transaction.formatting && { formatting: structuredClone(transaction.formatting) }),
    ...(transaction.record && { record: { ...transaction.record } }),
    ...(transaction.localRecord && { localRecord: structuredClone(transaction.localRecord) }),
  };
}

/** Session-local, bounded history. Oversized cell transactions are not retained. */
export class ContentHistory {
  private nextIdentity = 0;
  private undoStack: ContentTransaction[] = [];
  private redoStack: ContentTransaction[] = [];
  private undoBytes = 0;
  private redoBytes = 0;

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  clear() { this.undoStack = []; this.undoBytes = 0; this.clearRedo(); }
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
  prepareExtraction(before: Workbook, after: Workbook, requireAuthority = false) {
    const transaction: ContentTransaction = {
      identity: this.nextIdentity++, kind: 'extraction', writes: [],
      affected: { sheetIds: [...new Set([...before.manifest.sheetIds, ...after.manifest.sheetIds])], cells: [] },
      bytes: 0, snapshots: structuredClone({ before, after }),
      ...(requireAuthority && { transitionId: '00000000-0000-0000-0000-000000000000' }),
    };
    // Account for the serialized byte count itself as well as reserved authority metadata.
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
    return (transitionId?: string) => {
      if (recorded) return;
      if (requireAuthority ? !transitionId || new TextEncoder().encode(JSON.stringify(transitionId)).byteLength > 38 : !!transitionId) throw new Error('Invalid extraction transition identity');
      recorded = true;
      if (transitionId) { transaction.transitionId = transitionId; updateBytes(); }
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
  recordExtraction(before: Workbook, after: Workbook, transitionId?: string) {
    const prepared = this.prepareExtraction(before, after, !!transitionId);
    if (!prepared) return { ok: false, reason: 'extraction-history-too-large' } as const;
    prepared(transitionId);
    return { ok: true } as const;
  }
  canRecordSemantic(before: Workbook, after: Workbook, requireAuthority = false) {
    return extractionBytes(before, after) + this.identityBytes() + (requireAuthority ? 38 : 0) <= EXTRACTION_HISTORY_MAX_BYTES;
  }
  recordSemantic(before: Workbook, after: Workbook, transitionId?: string) {
    const bytes = extractionBytes(before, after) + this.identityBytes() + (transitionId ? 38 : 0);
    if (bytes > EXTRACTION_HISTORY_MAX_BYTES) return false;
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'semantic', writes: [],
      affected: { sheetIds: [...new Set([...before.manifest.sheetIds, ...after.manifest.sheetIds])], cells: [] },
      bytes, snapshots: { before, after }, transitionId }));
    return true;
  }
  recordOrder(order: NonNullable<ContentTransaction['order']>) {
    const bytes = new TextEncoder().encode(JSON.stringify(order)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) return { ok: false, reason: 'order-history-too-large' } as const;
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'axis-order', order, writes: [], affected: { sheetIds: [order.sheetId], cells: [] }, bytes }));
    return { ok: true } as const;
  }
  recordFormatting(formatting: NonNullable<ContentTransaction['formatting']>) {
    const bytes = new TextEncoder().encode(JSON.stringify(formatting)).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'formatting', formatting, writes: [], affected: { sheetIds: [formatting.sheetId], cells: [] }, bytes }));
  }
  recordModelRecord(record: NonNullable<ContentTransaction['record']>, localRecord?: LocalRecordDelta) {
    const bytes = new TextEncoder().encode(JSON.stringify({ record, localRecord })).byteLength + this.identityBytes();
    if (bytes > CONTENT_HISTORY_MAX_BYTES) { this.clear(); return; }
    this.clearRedo();
    this.pushUndo(cloneTransaction({ identity: this.nextIdentity++, kind: 'model-record', record, localRecord, writes: [], affected: { sheetIds: [record.sheetId], cells: [] }, bytes }));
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
  private pushUndo(transaction: ContentTransaction) { this.undoStack.push(transaction); this.undoBytes += transaction.bytes; this.trimUndo(); }
  private pushRedo(transaction: ContentTransaction) { this.redoStack.push(transaction); this.redoBytes += transaction.bytes; }
  private trimUndo() {
    const bytesFor = (kind: ContentTransaction['kind']) => this.undoStack.reduce((sum, entry) => sum + (entry.kind === kind ? entry.bytes : 0), 0);
    while (this.undoStack.length > 0 && (this.undoStack.length > CONTENT_HISTORY_MAX_ENTRIES || bytesFor('cells') + bytesFor('axis-order') + bytesFor('formatting') + bytesFor('model-record') > CONTENT_HISTORY_MAX_BYTES || bytesFor('extraction') + bytesFor('semantic') > EXTRACTION_HISTORY_MAX_BYTES)) {
      const evicted = this.undoStack.shift()!; this.undoBytes -= evicted.bytes;
    }
  }
}
