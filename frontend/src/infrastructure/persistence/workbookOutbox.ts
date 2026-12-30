import { SheetId } from '@workbook/core/model';
import type { WorkbookOperationId, WorkbookPersistenceIntent } from '@application/core/userActions';
import type { LifecycleResult } from './workbookApi';
import { PreviousSaveFailed } from './workbookPersistenceCoordinator';

export type OutboxStatus = 'queued' | 'running' | 'failed' | 'succeeded' | 'superseded' | 'blocked';
export type OutboxEntry = {
  operationId: WorkbookOperationId;
  intent: WorkbookPersistenceIntent;
  affectedSheetIds: readonly SheetId[];
  status: OutboxStatus;
  failure: unknown | undefined;
  sequence: number;
  receipt?: LifecycleResult;
};

export type OutboxSnapshot = readonly OutboxEntry[];
export type TransportResult =
  | {
    kind: 'saved';
    revisions: readonly { sheetId: SheetId; revision: number }[];
    missingSheetIds?: readonly SheetId[];
    receipt?: LifecycleResult;
  }
  | { kind: 'missing-sheet'; sheetIds: readonly SheetId[] };

export interface PersistenceTransport {
  execute(entry: Pick<OutboxEntry, 'operationId' | 'intent' | 'affectedSheetIds'>): Promise<TransportResult>;
}

/** In-memory, framework-independent persistence work. Entries never capture executable requests. */
export class WorkbookOutbox {
  private entries: OutboxEntry[] = [];
  private listeners = new Set<(snapshot: OutboxSnapshot) => void>();
  private nextSequence = 1;
  private running = new Set<WorkbookOperationId>();

  snapshot(): OutboxSnapshot { return this.entries.map(cloneEntry); }
  hasModelTransition() { return this.entries.some((entry) => entry.intent.kind === 'model-lifecycle' && entry.status !== 'succeeded' && entry.status !== 'superseded'); }
  hasPendingRecreation(sheetId: SheetId) {
    return this.entries.some((entry) => entry.intent.kind === 'model-lifecycle'
      && entry.status !== 'succeeded' && entry.status !== 'superseded'
      && !entry.intent.before.manifest.sheetIds.includes(sheetId)
      && entry.intent.after.manifest.sheetIds.includes(sheetId));
  }
  hasFailedPrerequisiteForModelTransition() {
    return this.entries.some((entry) => entry.intent.kind !== 'model-lifecycle' && (entry.status === 'failed' || entry.status === 'blocked'));
  }
  modelTransitionIsBlockedByFailedPrerequisite(operationId: WorkbookOperationId) {
    const entry = this.find(operationId);
    return entry?.intent.kind === 'model-lifecycle'
      && entry.status === 'blocked'
      && this.entries.some((earlier) => earlier.sequence < entry.sequence
        && earlier.intent.kind !== 'model-lifecycle'
        && (earlier.status === 'failed' || earlier.status === 'blocked'));
  }
  waitFor(operationId: WorkbookOperationId): Promise<OutboxEntry> {
    return new Promise((resolve) => {
      const listener = () => {
        const entry = this.inspect(operationId);
        if (!entry || !['succeeded', 'failed', 'blocked', 'superseded'].includes(entry.status)) return;
        this.listeners.delete(listener);
        resolve(entry);
      };
      this.listeners.add(listener);
      listener();
    });
  }
  subscribe(listener: (snapshot: OutboxSnapshot) => void): () => void {
    this.listeners.add(listener); listener(this.snapshot()); return () => this.listeners.delete(listener);
  }
  inspect(operationId: WorkbookOperationId): OutboxEntry | undefined {
    const entry = this.find(operationId);
    return entry && cloneEntry(entry);
  }

  enqueue(operationId: WorkbookOperationId, intent: WorkbookPersistenceIntent): OutboxEntry {
    if (this.inspect(operationId)) throw new Error(`Duplicate outbox operation ${operationId}.`);
    const entry: OutboxEntry = { operationId, intent: cloneIntent(intent), affectedSheetIds: affectedSheets(intent), status: 'queued', failure: undefined, sequence: this.nextSequence++ };
    this.entries.push(entry); this.publish();
    this.releaseSuperseded();
    return cloneEntry(entry);
  }

  remove(operationId: WorkbookOperationId) { this.entries = this.entries.filter((entry) => entry.operationId !== operationId); this.publish(); }
  discardUnsettled() {
    for (const entry of this.entries) {
      if (entry.status !== 'succeeded' && entry.status !== 'superseded') entry.status = 'superseded';
    }
    this.publish();
    this.releaseSuperseded();
  }

  /** Cancel replayable work made obsolete by deleting a sheet, without interrupting in-flight transport. */
  supersedeSheetOperations(sheetId: SheetId, exceptOperationId?: WorkbookOperationId) {
    let changed = false;
    for (const entry of this.entries) {
      if (entry.operationId === exceptOperationId || !entry.affectedSheetIds.includes(sheetId)) continue;
      if (entry.intent.kind === 'update-sheet-z-order') continue;
      if (entry.intent.kind === 'model-lifecycle') continue;
      if (this.entries.some((boundary) => boundary.intent.kind === 'model-lifecycle' && boundary.sequence > entry.sequence)) continue;
      if (entry.status === 'queued' || entry.status === 'running' || entry.status === 'failed' || entry.status === 'blocked') {
        entry.status = 'superseded';
        changed = true;
      }
    }
    if (changed) { this.publish(); this.releaseSuperseded(); }
  }

  /** Cancel all work that cannot succeed after the backend confirms a sheet is absent. */
  supersedeMissingSheetOperations(sheetId: SheetId, exceptOperationId?: WorkbookOperationId) {
    let changed = false;
    for (const entry of this.entries) {
      if (entry.operationId === exceptOperationId || !entry.affectedSheetIds.includes(sheetId)) continue;
      if (entry.intent.kind === 'model-lifecycle') continue;
      if (entry.status === 'queued' || entry.status === 'running' || entry.status === 'failed' || entry.status === 'blocked') {
        entry.status = 'superseded';
        changed = true;
      }
    }
    if (changed) { this.publish(); this.releaseSuperseded(); }
  }

  /** Start every operation that is currently independent and runnable. */
  executeAvailable(transport: PersistenceTransport): readonly Promise<OutboxEntry>[] {
    const executions: Promise<OutboxEntry>[] = [];
    let entry = this.nextRunnable();
    while (entry) {
      executions.push(this.executeEntry(entry, transport));
      entry = this.nextRunnable();
    }
    return executions;
  }

  async executeNext(transport: PersistenceTransport): Promise<OutboxEntry | undefined> {
    const entry = this.nextRunnable();
    if (!entry) return undefined;
    return this.executeEntry(entry, transport);
  }

  private async executeEntry(entry: OutboxEntry, transport: PersistenceTransport): Promise<OutboxEntry> {
    entry.status = 'running'; this.running.add(entry.operationId); this.publish();
    try {
      const result = await transport.execute({ operationId: entry.operationId, intent: cloneIntent(entry.intent), affectedSheetIds: [...entry.affectedSheetIds] });
      // A newer intent may have superseded this payload while it was in flight.
      if (!this.isSuperseded(entry)) {
        entry.status = 'succeeded';
        entry.failure = undefined;
        entry.receipt = result.kind === 'saved' && result.receipt ? structuredClone(result.receipt) : undefined;
      }
    } catch (failure) {
      entry.status = failure instanceof PreviousSaveFailed ? 'blocked' : 'failed';
      entry.failure = failure;
    }
    this.running.delete(entry.operationId); this.publish();
    const settled = cloneEntry(entry);
    if ((entry.status === 'succeeded' && entry.intent.kind !== 'model-lifecycle') || this.isSuperseded(entry)) {
      this.entries = this.entries.filter((item) => item !== entry);
      this.publish();
    }
    return settled;
  }

  private nextRunnable() { return this.entries.find((candidate) => candidate.status === 'queued'); }
  private releaseSuperseded() {
    const remaining = this.entries.filter((item) => item.status !== 'superseded' || this.running.has(item.operationId));
    if (remaining.length !== this.entries.length) { this.entries = remaining; this.publish(); }
  }
  private find(operationId: WorkbookOperationId) { return this.entries.find((entry) => entry.operationId === operationId); }
  private isSuperseded(entry: OutboxEntry) { return entry.status === 'superseded'; }
  private publish() { const snapshot = this.snapshot(); this.listeners.forEach((listener) => listener(snapshot)); }
}

function cloneEntry(entry: OutboxEntry): OutboxEntry { return { ...entry, intent: cloneIntent(entry.intent), affectedSheetIds: [...entry.affectedSheetIds], ...(entry.receipt && { receipt: structuredClone(entry.receipt) }) }; }
function cloneIntent(intent: WorkbookPersistenceIntent): WorkbookPersistenceIntent {
  switch (intent.kind) {
    case 'model-lifecycle': return structuredClone(intent);
    case 'write-axis-order': return { ...intent, before: [...intent.before], after: [...intent.after] };
    case 'write-axis-sizes': return { ...intent, writes: intent.writes.map((write) => ({ ...write })) };
    case 'write-number-formats': return { ...intent, writes: intent.writes.map((write) => ({ ...write, properties: { ...write.properties, ...(write.properties.numberFormat ? { numberFormat: { ...write.properties.numberFormat } } : {}) } })) };
    case 'delete-sheet': return structuredClone(intent);
    case 'rename-sheet': return { ...intent };
    case 'update-sheet-position': return { ...intent, position: { ...intent.position } };
    case 'update-sheet-frame-layout': return { ...intent, position: { ...intent.position }, size: { ...intent.size } };
    case 'update-sheet-visual-scale': return { ...intent, ...(intent.position && { position: { ...intent.position } }) };
    case 'update-sheet-z-order': return { ...intent, updates: intent.updates.map((update) => ({ ...update })) };
    case 'write-cells': return structuredClone(intent);
  }
}
export function affectedSheets(intent: WorkbookPersistenceIntent): SheetId[] {
  if (intent.kind === 'model-lifecycle') return [...new Set([...intent.before.manifest.sheetIds, ...intent.after.manifest.sheetIds])];
  if (intent.kind === 'update-sheet-z-order') return [...new Set(intent.updates.map(({ sheetId }) => sheetId))];
  if (intent.kind === 'write-cells') return [...new Set(intent.writes.map(({ sheetId }) => sheetId))];
  return [intent.sheetId];
}
