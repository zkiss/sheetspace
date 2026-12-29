import { equal } from './structuralEquality';
import type { SheetDocument, Workbook } from '@workbook/core/model';
import { modelBindingError } from '@workbook/core/modelBindingValidation';

export type CreationReconciliationInput = {
  baseline: Workbook;
  current: Workbook;
  receipt: { sheetId: string; workbook: Workbook };
  revisions: Readonly<Record<string, number>>;
};
export type CreationReconciliationResult =
  | { ok: true; workbook: Workbook; created: SheetDocument; revisions: { sheetId: string; revision: number }[] }
  | { ok: false; reason: 'conflict' | 'stale' | 'recovery-required' };

type Failure = Extract<CreationReconciliationResult, { ok: false }>;
const conflict: Failure = { ok: false, reason: 'conflict' };
const recovery: Failure = { ok: false, reason: 'recovery-required' };

function merge<T>(base: T, current: T, server: T): { ok: true; value: T } | Failure {
  if (equal(current, base)) return { ok: true, value: server };
  if (equal(server, base) || equal(current, server)) return { ok: true, value: current };
  return conflict;
}

function content(sheet: SheetDocument | undefined) {
  if (!sheet) return undefined;
  return { ...sheet, revision: undefined };
}

export function reconcileSheetCreation({ baseline, current, receipt, revisions }: CreationReconciliationInput): CreationReconciliationResult {
  const server = receipt.workbook, id = receipt.sheetId;
  if (baseline.documents[id] || current.documents[id] || revisions[id] !== undefined || !server.documents[id]) return { ok: false, reason: 'stale' };
  const documents: Workbook['documents'] = {};
  for (const sheetId of new Set([...Object.keys(baseline.documents), ...Object.keys(current.documents), ...Object.keys(server.documents)])) {
    const b = baseline.documents[sheetId], c = current.documents[sheetId], s = server.documents[sheetId];
    if (sheetId === id) { documents[id] = s; continue; }
    if (!b && !c) return recovery;
    const chosen = merge(content(b), content(c), content(s));
    if (!chosen.ok) return chosen;
    if (!chosen.value) continue;
    const selected = [c, s, b].find((sheet) => equal(content(sheet), chosen.value));
    if (!selected) return conflict;
    if (selected === s && s && s.revision < Math.max(c?.revision ?? 0, revisions[sheetId] ?? 0) && !equal(content(c), content(s))) return { ok: false, reason: 'stale' };
    documents[sheetId] = { ...selected, revision: Math.max(selected.revision, c?.revision ?? 0, s?.revision ?? 0, revisions[sheetId] ?? 0) };
  }
  const sheetIds = [...current.manifest.sheetIds.filter((sheetId) => documents[sheetId]), ...server.manifest.sheetIds.filter((sheetId) => documents[sheetId] && !current.manifest.sheetIds.includes(sheetId))];
  if (sheetIds.length !== Object.keys(documents).length || new Set(sheetIds).size !== sheetIds.length) return conflict;
  if (new Set(Object.values(documents).map((sheet) => sheet.name)).size !== sheetIds.length
    || Object.entries(documents).some(([sheetId, sheet]) => sheet.id !== sheetId
      || new Set(sheet.content.rows).size !== sheet.content.rows.length
      || new Set(sheet.content.columns).size !== sheet.content.columns.length)) return conflict;
  const models = merge(baseline.dataModels ?? {}, current.dataModels ?? {}, server.dataModels ?? {});
  if (!models.ok) return models;
  if (Object.values(documents).some((sheet) => modelBindingError(sheet, models.value))) return recovery;
  const functions = merge(baseline.functions ?? [], current.functions ?? [], server.functions ?? []);
  if (!functions.ok) return functions;
  const workbook: Workbook = { ...current, manifest: { ...current.manifest, revision: Math.max(current.manifest.revision, server.manifest.revision), sheetIds }, documents, dataModels: models.value, functions: functions.value };
  return { ok: true, workbook, created: documents[id], revisions: Object.values(documents).map((sheet) => ({ sheetId: sheet.id, revision: sheet.revision })) };
}
