import { describe, expect, it } from 'vitest';
import type { SheetDocument, Workbook } from '@workbook/core/model';
import { reconcileSheetCreation } from './creationReconciliation';

function sheet(id: string): SheetDocument {
  return { id, name: id, revision: 1, frame: { position: { x: 0, y: 0 }, size: { width: 200, height: 100 }, visualScale: 1, zIndex: 1 }, presentation: { rowHeights: {}, columnWidths: {} }, content: { kind: 'tabular', rows: ['row'], columns: ['column'], cells: {} } };
}
function book(): Workbook {
  return { manifest: { version: 1, revision: 1, sheetIds: ['old'] }, documents: { old: sheet('old') }, functions: [] };
}

describe('compact creation receipt', () => {
  it('keeps unrelated optimistic edits while adding only the returned sheet', () => {
    const baseline = book(), current = structuredClone(baseline);
    current.documents.old.content.cells.x = 'changed';
    current.functions = [{ name: 'local', parameters: [], body: '1' }];
    const result = reconcileSheetCreation({ baseline, current, receipt: { sheet: sheet('new'), membershipRevision: 2 }, revisions: {} });
    expect(result.ok && result.workbook.documents.old).toEqual(current.documents.old);
    expect(result.ok && result.workbook.functions).toEqual(current.functions);
    expect(result.ok && result.workbook.manifest).toEqual({ version: 1, revision: 2, sheetIds: ['old', 'new'] });
    expect(result.ok && result.revisions).toEqual([{ sheetId: 'new', revision: 1 }]);
  });
  it('rejects stale membership and reused names or identities without changing the workbook', () => {
    const baseline = book(), current = structuredClone(baseline), receipt = { sheet: sheet('new'), membershipRevision: 2 };
    expect(reconcileSheetCreation({ baseline, current, receipt: { ...receipt, membershipRevision: 3 }, revisions: {} })).toEqual({ ok: false, reason: 'stale' });
    current.manifest.revision = 2;
    expect(reconcileSheetCreation({ baseline, current, receipt, revisions: {} })).toEqual({ ok: false, reason: 'stale' });
    current.manifest.revision = 1;
    expect(reconcileSheetCreation({ baseline, current, receipt, revisions: { new: 4 } })).toEqual({ ok: false, reason: 'conflict' });
    expect(reconcileSheetCreation({ baseline, current, receipt: { ...receipt, sheet: { ...receipt.sheet, name: 'old' } }, revisions: {} })).toEqual({ ok: false, reason: 'conflict' });
    expect(current).toEqual(baseline);
  });
});
