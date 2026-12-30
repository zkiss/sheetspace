import { afterEach, expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { applyRecordReceipt, recordGuards } from '@application/core/scopedRecord';
import { workbookApi } from './workbookApi';

afterEach(() => vi.unstubAllGlobals());

it('sends scoped deletion guards and applies the compact receipt', async () => {
  const sheet = { ...sheetDocument({ id: 'first', name: 'First', rowCount: 2, columnCount: 1 }), modelId: 'm' };
  const before = { ...workbookWithSheets([sheet]), dataModels: { m: { id: 'm', name: 'Model', columns: [] } }, modelRevisions: { m: 0 }, functions: [] };
  const row = sheet.content.rows[1];
  const request = { before, rowOrders: [{ sheetId: sheet.id, order: [sheet.content.rows[0]] }] };
  const response = { rowId: row, cells: [], sheets: [{ sheetId: 'first', revision: 1 }] };
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));
  vi.stubGlobal('fetch', fetch);
  const result = await workbookApi.deleteRecord('first', row, request);
  expect(applyRecordReceipt(before, 'first', row, request.rowOrders, result.receipt, false).documents.first.content.rows).toEqual(request.rowOrders[0].order);
  expect(fetch).toHaveBeenCalledWith(`/api/sheets/first/records/${encodeURIComponent(row)}/deletions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ guards: recordGuards(before, 'first', request.rowOrders), rowOrders: request.rowOrders }),
  });
});
