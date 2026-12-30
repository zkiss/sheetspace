import { semantic } from './semanticWorkbook';
import { equal } from './structuralEquality';
import type { Workbook, SheetDocument } from '@workbook/core/model';
import type { ContentTransaction } from './contentHistory';
import { calculatedOwnedColumns } from '@workbook/core/calculatedOwnership';
import { cellIdentityFromKey } from '@workbook/core/cellIdentity';

export type ExtractionReplayResult =
  | { ok: false; reason: 'invalid-extraction-history' | 'stale-extraction-history' | 'protected-model' }
  | { ok: true; workbook: Workbook };

export function replayDelta(current: unknown, expected: unknown, target: unknown, live: unknown = current, destination: unknown = target): { ok: true; value: unknown } | { ok: false } {
  if (equal(expected, target)) return { ok: true, value: live };
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  if (object(expected) && object(target)) {
    if (!object(current) || !object(live) || !object(destination)) return { ok: false };
    const result = { ...live };
    let changed = false;
    for (const key of new Set([...Object.keys(expected), ...Object.keys(target)])) {
      const child = replayDelta(current[key], expected[key], target[key], live[key], destination[key]);
      if (!child.ok) return child;
      if (child.value !== live[key]) {
        changed = true;
        if (child.value === undefined) delete result[key]; else result[key] = child.value;
      }
    }
    return { ok: true, value: changed ? result : live };
  }
  return equal(current, expected) ? { ok: true, value: structuredClone(destination) } : { ok: false };
}

function protectedContent(sheet: SheetDocument, workbook: Workbook) {
  const owned = calculatedOwnedColumns(sheet, workbook.dataModels);
  const cells = Object.fromEntries(Object.entries(sheet.content.cells).filter(([key]) => {
    const identity = cellIdentityFromKey(key);
    return !identity || owned.has(identity.columnId);
  }));
  return { ...sheet, frame: undefined, revision: 0, content: { ...sheet.content, rows: sheet.sorting?.length ? [...sheet.content.rows].sort() : sheet.content.rows, cells } };
}

function ordinaryChangesAreFormulaRewrites(a: SheetDocument, b: SheetDocument): boolean {
  return [...new Set([...Object.keys(a.content.cells), ...Object.keys(b.content.cells)])].every((key) => {
    const before = a.content.cells[key], after = b.content.cells[key];
    return before === after || (before?.startsWith('=') && after?.startsWith('='));
  });
}

/** Prepare a compare-and-swap replay; the caller commits history only after persistence succeeds. */
export function prepareExtractionReplay(current: Workbook, transaction: ContentTransaction, direction: 'undo' | 'redo'): ExtractionReplayResult {
  if (transaction.kind !== 'extraction') return { ok: false, reason: 'invalid-extraction-history' };
  const { before, after } = transaction.snapshots;
  if (!equal(before.dataModels, after.dataModels)) return { ok: false, reason: 'protected-model' };
  for (const id of new Set([...Object.keys(before.documents), ...Object.keys(after.documents)])) {
    const a = before.documents[id], b = after.documents[id];
    if (a?.modelId || b?.modelId) {
      if (!a || !b || !equal(protectedContent(a, before), protectedContent(b, after)) || !ordinaryChangesAreFormulaRewrites(a, b)) return { ok: false, reason: 'protected-model' };
      const live = current.documents[id];
      if (live?.modelId) {
        const ownership = { modelId: live.modelId, modelColumnBindings: live.modelColumnBindings };
        if (!equal(protectedContent({ ...a, ...ownership }, current), protectedContent({ ...b, ...ownership }, current))) return { ok: false, reason: 'protected-model' };
      }
    }
  }
  const expected = direction === 'undo' ? after : before;
  const target = direction === 'undo' ? before : after;
  const replayed = replayStructural(current, expected, target);
  return replayed.ok ? { ok: true, workbook: replayed.value } : { ok: false, reason: 'stale-extraction-history' };
}

export function replayStructural(current: Workbook, expected: Workbook, target: Workbook): { ok: true; value: Workbook } | { ok: false } {
  const project = (workbook: Workbook) => ({ ...semantic(workbook), dataModels: workbook.dataModels ?? {} });
  const comparable = project(expected);
  for (const [id, sheet] of Object.entries(comparable.documents)) {
    const live = current.documents[id];
    if (!target.documents[id] && live) sheet.frame = { ...sheet.frame, position: live.frame.position, size: live.frame.size };
  }
  const replayed = replayDelta(project(current), comparable, project(target),
    { ...current, dataModels: current.dataModels ?? {} }, { ...target, dataModels: target.dataModels ?? {} });
  if (!replayed.ok) return replayed;
  const next = replayed.value as Workbook;
  const documents = Object.fromEntries(Object.entries(next.documents).map(([id, sheet]) => {
    const restored = { ...sheet, revision: current.documents[id]?.revision ?? 0 };
    if (restored.sorting === undefined) delete restored.sorting;
    return [id, restored];
  }));
  const value = { ...next, manifest: { ...next.manifest, revision: current.manifest.revision }, documents };
  if (!current.dataModels && !Object.keys(value.dataModels ?? {}).length) delete value.dataModels;
  return { ok: true, value };
}
