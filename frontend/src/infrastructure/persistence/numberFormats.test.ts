import { afterEach, describe, expect, it, vi } from 'vitest';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import type { FormatWrite } from '@workbook/core/model';
import { decodeSheetDocument, workbookApi, type SheetDocumentResponse } from './workbookApi';
import { sheetDocument } from '@test-support/workbookFactories';

const source = sheetDocument({ id: 'sheet-formats', name: 'Formats' });
const document: SheetDocumentResponse = { ...source, content: { ...source.content, cells: [] } };
const row = document.content.rows[0], column = document.content.columns[0];
const cell = cellIdentityKey({ rowId: row, columnId: column });
const writes: FormatWrite[] = [{ scope: 'row', targetId: row, properties: { numberFormat: { kind: 'general' } } }, { scope: 'cell', targetId: cell, properties: { numberFormat: null } }];
afterEach(() => vi.unstubAllGlobals());

describe('number format presentation persistence', () => {
  it('sends format writes with a revision and decodes copied format maps', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ sheetId: document.id, revision: 8 })));
    vi.stubGlobal('fetch', fetchMock);
    await workbookApi.writeNumberFormats('sheet /1', writes, { revision: 7 });
    expect(fetchMock).toHaveBeenCalledWith('/api/sheets/sheet%20%2F1/presentation', { method: 'PATCH', body: JSON.stringify({ formatWrites: writes }), headers: { 'Content-Type': 'application/json', 'If-Match': '7' } });
    const response = { ...document, presentation: { ...document.presentation, formatOverrides: { rows: { [row]: { numberFormat: { kind: 'general' as const } } }, columns: {}, cells: {} } } };
    const decoded = decodeSheetDocument(response);
    expect(decoded.presentation.formatOverrides).toEqual(response.presentation.formatOverrides);
    expect(decoded.presentation.formatOverrides?.rows).not.toBe(response.presentation.formatOverrides.rows);
    expect(() => decodeSheetDocument({ ...document, presentation: { ...document.presentation, formatOverrides: { rows: [], columns: {}, cells: {} } } } as unknown as SheetDocumentResponse)).toThrow(/Invalid workbook read contract/);
    const validFormat = { numberFormat: { kind: 'general' as const } };
    for (const overrides of [
      { rows: { foreign: validFormat }, columns: {}, cells: {} },
      { rows: {}, columns: { foreign: validFormat }, cells: {} },
      { rows: {}, columns: {}, cells: { malformed: validFormat } },
      { rows: {}, columns: {}, cells: { [cellIdentityKey({ rowId: 'foreign', columnId: column })]: validFormat } },
      { rows: {}, columns: {}, cells: { [cellIdentityKey({ rowId: row, columnId: 'foreign' })]: validFormat } },
    ]) {
      expect(() => decodeSheetDocument({ ...document, presentation: { ...document.presentation, formatOverrides: overrides } } as unknown as SheetDocumentResponse)).toThrow(/Invalid workbook read contract/);
    }
  });
});
