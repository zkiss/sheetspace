import { expect, it } from 'vitest';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { encodeWorkbookBundle } from './workbookApi';
import { scopedLifecycleRequest, settleScopedLifecycle } from './scopedLifecycle';

it('scopes a single sheet change without unrelated documents', () => {
  const before = workbookWithSheets([sheetDocument({ id: 'a', name: 'A' }), sheetDocument({ id: 'b', name: 'B' })]);
  const after = { ...before, documents: { ...before.documents, a: { ...before.documents.a, name: 'Renamed' } } };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  expect(patch.documents).toEqual([]);
  expect(patch.sheetDeltas).toEqual([{ sheetId: 'a', cells: [], name: 'Renamed' }]);
  expect(patch.guards.sheets).toEqual([{ id: 'a', revision: 0 }]);
  expect(JSON.stringify(patch)).not.toContain('"name":"B"');
  const saved = settleScopedLifecycle(before, after, patch, { sheets: [{ sheetId: 'a', revision: 1 }], deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [] });
  expect(saved.documents.a.revision).toBe(1);
  expect(saved.documents.b).toEqual(before.documents.b);
  expect(saved).not.toHaveProperty('functions');
});

it('guards all bound sheets for a model change and rejects invalid receipts', () => {
  const before = { ...workbookWithSheets([{ ...sheetDocument({ id: 'a', name: 'A' }), modelId: 'm' }, sheetDocument({ id: 'b', name: 'B' })]),
    dataModels: { m: { id: 'm', name: 'Model', columns: [] } }, modelRevisions: { m: 4 } };
  const after = { ...before, dataModels: { m: { ...before.dataModels.m, name: 'Renamed' } } };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  expect(patch.guards.sheets).toEqual([{ id: 'a', revision: 0 }]);
  expect(patch.guards.models).toEqual([{ id: 'm', revision: 4 }]);
  expect(() => settleScopedLifecycle(before, after, patch, { sheets: [], deletedSheetIds: [], modelRevisions: { m: 4 }, deletedModelIds: [] })).toThrow();
  const saved = settleScopedLifecycle(before, after, patch, { sheets: [], deletedSheetIds: [], modelRevisions: { m: 5 }, deletedModelIds: [] });
  expect(saved.modelRevisions).toEqual({ m: 5 });
});

it('keeps a sorted cell edit sparse and includes its row order atomically', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 1, cells: { A1: '1', A2: '2' } });
  const before = workbookWithSheets([sheet]);
  const row = sheet.content.rows[0], column = sheet.content.columns[0];
  const changed = { ...sheet, sorting: [{ columnId: column, direction: 'ascending' as const }], content: { ...sheet.content, rows: [...sheet.content.rows].reverse(), cells: { ...sheet.content.cells, [cellIdentityKey({ rowId: row, columnId: column })]: '3' } } };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle({ ...before, documents: { s: changed } }));
  expect(patch.documents).toEqual([]);
  expect(patch.sheetDeltas).toEqual([{ sheetId: 's', cells: [{ rowId: row, columnId: column, content: '3' }], rows: changed.content.rows, sorting: changed.sorting }]);
  expect(patch.guards.membership).toBe(before.manifest.revision);
});

it('uses structural replacement for changed row membership and rejects incomplete receipts', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 1, columnCount: 1 });
  const before = workbookWithSheets([sheet]);
  const changed = { ...sheet, content: { ...sheet.content, rows: [...sheet.content.rows, 'new-row'] } };
  const after = { ...before, documents: { s: changed } };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  expect(patch.documents.map(({ id }) => id)).toEqual(['s']);
  expect(patch.sheetDeltas).toEqual([]);
  expect(() => settleScopedLifecycle(before, after, patch, { sheets: [], deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [] })).toThrow();
  expect(() => settleScopedLifecycle(before, after, patch, { sheets: [{ sheetId: 's', revision: 8 }], deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [] })).toThrow();
});

it('does not emit a mutation solely because sparse cell map insertion order differs', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 1, cells: { A1: '1', A2: '2' } });
  const before = workbookWithSheets([sheet]);
  const cells = Object.fromEntries(Object.entries(sheet.content.cells).reverse());
  const after = { ...before, documents: { s: { ...sheet, content: { ...sheet.content, cells } } } };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  expect(patch.documents).toEqual([]);
  expect(patch.sheetDeltas).toEqual([]);
});

it('sends a sparse clear with row order and keeps unrelated sheet formatting', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 2, columnCount: 1, cells: { A1: '1', A2: '2' } });
  const other = sheetDocument({ id: 'other', name: 'Other' });
  const before = workbookWithSheets([sheet, other]);
  const cell = cellIdentityKey({ rowId: sheet.content.rows[0], columnId: sheet.content.columns[0] });
  const cells = { ...sheet.content.cells };
  delete cells[cell];
  const after = { ...before, documents: { ...before.documents, s: { ...sheet, content: { ...sheet.content, cells, rows: [...sheet.content.rows].reverse() } } } };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  expect(patch.sheetDeltas).toEqual([{ sheetId: 's', cells: [{ rowId: sheet.content.rows[0], columnId: sheet.content.columns[0], content: '' }], rows: after.documents.s.content.rows }]);
  const saved = settleScopedLifecycle(before, after, patch, { sheets: [{ sheetId: 's', revision: 1 }], deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [] });
  expect(saved.documents.other).toEqual(other);
});

it('retains existing function identities when appending a declaration', () => {
  const before = { ...workbookWithSheets([]), functions: [{ name: 'OLD', parameters: [], body: '=1' }], functionRevisions: { OLD: { id: 'old-id', revision: 3 } } };
  const after = { ...before, functions: [...before.functions, { name: 'NEW', parameters: [], body: '=2' }] };
  const patch = scopedLifecycleRequest(encodeWorkbookBundle(before), encodeWorkbookBundle(after));
  const receipt = { sheets: [], deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [], functionRevisions: { OLD: { id: 'old-id', revision: 3 }, NEW: { id: 'new-id', revision: 0 } } };
  const saved = settleScopedLifecycle(before, after, patch, receipt);
  expect(saved.functionRevisions).toEqual(receipt.functionRevisions);
  expect(saved.functions).toEqual([after.functions[1], after.functions[0]]);
  for (const old of [{ id: 'other', revision: 3 }, { id: 'old-id', revision: 4 }]) {
    expect(() => settleScopedLifecycle(before, after, patch, { ...receipt, functionRevisions: { ...receipt.functionRevisions, OLD: old } })).toThrow();
  }
  expect(() => settleScopedLifecycle(before, after, patch, { ...receipt, functionRevisions: {} })).toThrow();
  expect(() => scopedLifecycleRequest({ ...encodeWorkbookBundle(before), functionRevisions: {} }, encodeWorkbookBundle(after))).toThrow('Missing function revision');
});

it('requires model metadata before making a broad guarded change', () => {
  const before = { ...workbookWithSheets([]), dataModels: { m: { id: 'm', name: 'Model', columns: [] } }, modelRevisions: { m: 1 } };
  const after = { ...before, functions: [{ name: 'NEW', parameters: [], body: '=1' }] };
  const bundle = encodeWorkbookBundle(before);
  expect(() => scopedLifecycleRequest({ ...bundle, dataModels: bundle.dataModels.map((model) => ({ ...model, revision: undefined })) as unknown as typeof bundle.dataModels }, encodeWorkbookBundle(after))).toThrow('Missing model revision');
});


it('omits function changes for a declaration permutation', () => {
  const a = { name: 'Alpha', parameters: [], body: '=1' };
  const z = { name: 'zebra', parameters: [], body: '=2' };
  const before = encodeWorkbookBundle({ ...workbookWithSheets([]), functions: [a, z], functionRevisions: { Alpha: { id: 'a', revision: 0 }, zebra: { id: 'z', revision: 0 } } });
  const patch = scopedLifecycleRequest(before, { ...before, functions: [z, a] });
  expect(patch.functions).toBeUndefined();
  expect(patch.guards.functions).toEqual([]);
});
