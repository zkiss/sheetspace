import type { SheetDocument, Workbook } from '@workbook/core/model';
import type { SheetCreationReceipt } from '@infrastructure/persistence/sheetCreationReceipt';

export type CreationReconciliationInput = {
  baseline: Workbook;
  current: Workbook;
  receipt: SheetCreationReceipt;
  revisions: Readonly<Record<string, number>>;
};
export type CreationReconciliationResult =
  | { ok: true; workbook: Workbook; created: SheetDocument; revisions: { sheetId: string; revision: number }[] }
  | { ok: false; reason: 'conflict' | 'stale' | 'recovery-required' };

export function reconcileSheetCreation({ baseline, current, receipt, revisions }: CreationReconciliationInput): CreationReconciliationResult {
  const { sheet, membershipRevision } = receipt;
  if (membershipRevision !== baseline.manifest.revision + 1 || current.manifest.revision !== baseline.manifest.revision
    || current.manifest.sheetIds.length !== baseline.manifest.sheetIds.length
    || current.manifest.sheetIds.some((id, index) => id !== baseline.manifest.sheetIds[index])) return { ok: false, reason: 'stale' };
  if (current.documents[sheet.id] || revisions[sheet.id] !== undefined
    || Object.values(current.documents).some((document) => document.name === sheet.name)) return { ok: false, reason: 'conflict' };
  return {
    ok: true,
    workbook: { ...current, manifest: { ...current.manifest, revision: membershipRevision, sheetIds: [...current.manifest.sheetIds, sheet.id] }, documents: { ...current.documents, [sheet.id]: sheet } },
    created: sheet,
    revisions: [{ sheetId: sheet.id, revision: sheet.revision }],
  };
}
