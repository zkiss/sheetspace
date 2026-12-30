import { afterEach, describe, expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { workbookApi } from './workbookApi';
import { applyRecordReceipt, recordGuards } from '@application/core/scopedRecord';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const first = sheetDocument({ id: 'first', name: 'First', rowCount: 1, columnCount: 1 });
  const second = sheetDocument({ id: 'second', name: 'Second', rowCount: 2, columnCount: 1 });
  const bound = { ...first, modelId: 'model', modelColumnBindings: { input: first.content.columns[0] } };
  const before = { ...workbookWithSheets([bound, second]), dataModels: { model: { id: 'model', name: 'Model', columns: [{ id: 'input', name: 'Input', kind: 'manual' as const, type: 'string' as const }] } }, modelRevisions: { model: 0 }, functions: [] };
  return { before, first: bound, second };
}

describe('atomic record admission transport', () => {
  it('sends scoped guards and row orders and applies compact row contents', async () => {
    const { before, first, second } = fixture();
    const request = { rowId: 'new', values: { input: '12' }, revision: 0, before, rowOrders: [
      { sheetId: 'first', order: ['new', ...first.content.rows] }, { sheetId: 'second', order: [...second.content.rows].reverse() },
    ] };
    const response = { rowId: 'new', cells: [{ rowId: 'new', columnId: first.content.columns[0], content: '12' }], sheets: [{ sheetId: 'first', revision: 1 }, { sheetId: 'second', revision: 1 }] };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const result = await workbookApi.admitRecord('first', request);
    const workbook = applyRecordReceipt(before, 'first', 'new', request.rowOrders, result.receipt, true, request.values);
    expect(workbook.documents.first.content.rows).toEqual(request.rowOrders[0].order);
    expect(workbook.documents.second.content.rows).toEqual(request.rowOrders[1].order);
    expect(fetch).toHaveBeenCalledWith('/api/sheets/first/records', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rowId: 'new', values: request.values, guards: recordGuards(before, 'first', request.rowOrders), rowOrders: request.rowOrders }),
    });
  });
  it('exposes the identity and revisions of a conflicting dependency', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'sheet-revision-conflict', sheetId: 'other', expectedRevision: 2, actualRevision: 3 }), { status: 409 })));
    const { before } = fixture();
    await expect(workbookApi.admitRecord('first', { rowId: 'new', values: {}, revision: 0, before, rowOrders: [] }))
      .rejects.toMatchObject({ status: 409, code: 'sheet-revision-conflict', context: { sheetId: 'other', expectedRevision: 2, actualRevision: 3 } });
  });
});
