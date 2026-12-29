import { afterEach, expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { decodeWorkbookBundle, encodeWorkbookBundle, workbookApi } from './workbookApi';
import { decodeSheetCreationReceipt } from './sheetCreationReceipt';

const workbook = workbookWithSheets([sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 1 })]);
const functions = [
  { name: 'Zero', parameters: [], body: '=broken(' },
  { name: 'Many', parameters: ['int', 'float', 'string', 'boolean'].map((type, i) => ({ name: `p${i}`, type: type as 'int' | 'float' | 'string' | 'boolean' })), body: '=@p0' },
];
const saved = { ...workbook, functions };
afterEach(() => vi.unstubAllGlobals());

it('loads global declarations exactly as stored', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(encodeWorkbookBundle(saved)))));
  expect((await workbookApi.loadWorkbook()).functions).toEqual(functions);
});

it('sends canonical declarations and only current workbook state', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ workbook: encodeWorkbookBundle(saved) })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ workbook: encodeWorkbookBundle({ ...saved, functions: [functions[1]] }) })));
  vi.stubGlobal('fetch', fetch);
  expect((await workbookApi.setFunction(saved, functions[0], 'Zero')).functions).toEqual(functions);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ before: encodeWorkbookBundle(saved), declaration: functions[0], previousName: 'Zero' });
  await workbookApi.deleteFunction(saved, 'Zero');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ before: encodeWorkbookBundle(saved), name: 'Zero' });
});

it.each([
  undefined, null, {}, 'bad', [null], [[]],
  [{ ...functions[0], parameters: [null] }],
  [{ ...functions[0], parameters: [[]] }],
  [{ ...functions[0], parameters: [{ name: 'x', type: 'date' }] }],
  [{ ...functions[0], body: null }],
  [functions[0], { ...functions[1], name: 'zero' }],
])('rejects incoherent function state on load and mutation', async (invalid) => {
  const bundle = { ...encodeWorkbookBundle(workbook), functions: invalid };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(bundle)))
    .mockImplementation(async () => new Response(JSON.stringify({ workbook: bundle })));
  vi.stubGlobal('fetch', fetch);
  await expect(workbookApi.loadWorkbook()).rejects.toThrow('invalid function declarations');
  await expect(workbookApi.setFunction(workbook, functions[0])).rejects.toThrow();
  await expect(workbookApi.deleteFunction(workbook, 'Zero')).rejects.toThrow();
});

it('preserves invalid editable bodies and opaque canonical content without generating bindings', () => {
  const original = { ...saved, functions: [{ name: 'F', parameters: [], body: '=~{0061}+"~{oops}"' }, { name: 'SUM', parameters: [], body: '=broken(' }, { name: 'G', parameters: [], body: '' }] };
  expect(decodeWorkbookBundle(encodeWorkbookBundle(original)).functions).toEqual(original.functions);
  expect(decodeWorkbookBundle(encodeWorkbookBundle({ ...workbookWithSheets([]), functions })).functions).toEqual(functions);
});

it('decodes an atomic sheet creation snapshot without changing global declarations', () => {
  const receipt = decodeSheetCreationReceipt({ sheetId: 'sheet', workbook: encodeWorkbookBundle(saved) }, decodeWorkbookBundle);
  expect(receipt).toEqual({ sheetId: 'sheet', workbook: { ...saved, dataModels: {} } });
  expect(receipt.workbook.functions).not.toBe(saved.functions);
});

it('rejects creation results with missing sheet or invalid revisions', () => {
  const bundle = encodeWorkbookBundle(saved);
  expect(() => decodeSheetCreationReceipt({ sheetId: 'missing', workbook: bundle }, decodeWorkbookBundle)).toThrow('Invalid sheet creation receipt');
  expect(() => decodeSheetCreationReceipt({ sheetId: 'sheet', workbook: { ...bundle, manifest: { ...bundle.manifest, revision: -1 } } }, decodeWorkbookBundle)).toThrow('Invalid sheet creation receipt');
});

it('decodes the POST creation response and rejects malformed success', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ sheetId: 'sheet', workbook: encodeWorkbookBundle(saved) })))
    .mockResolvedValueOnce(new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  expect((await workbookApi.createSheet({ name: 'Sheet', position: { x: 1, y: 2 } })).workbook.functions).toEqual(functions);
  expect(fetch).toHaveBeenCalledWith('/api/sheets', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Sheet', position: { x: 1, y: 2 } }) }));
  await expect(workbookApi.createSheet({ name: 'Sheet', position: { x: 1, y: 2 } })).rejects.toThrow();
});
