import { canonicalFunctions } from '@workbook/core/model';
import { afterEach, expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { decodeWorkbookBundle, encodeWorkbookBundle, workbookApi } from './workbookApi';

const workbook = workbookWithSheets([sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 1 })]);
const functions = [
  { name: 'Zero', parameters: [], body: '=broken(' },
  { name: 'Many', parameters: ['int', 'float', 'string', 'boolean'].map((type, i) => ({ name: `p${i}`, type: type as 'int' | 'float' | 'string' | 'boolean' })), body: '=@p0' },
];
const saved = { ...workbook, functions, functionRevisions: { Zero: { id: 'zero-id', revision: 0 }, Many: { id: 'many-id', revision: 0 } } };
afterEach(() => vi.unstubAllGlobals());

it('loads global declarations exactly as stored', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(encodeWorkbookBundle(saved)))));
  expect((await workbookApi.loadWorkbook()).functions).toEqual(canonicalFunctions(functions));
});

it('sends only the declaration and target function revision', async () => {
  const before = { ...saved, functionRevisions: { ...saved.functionRevisions, Zero: { id: 'function-1', revision: 3 } } };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ declaration: functions[0], version: { id: 'function-1', revision: 3 } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ version: { id: 'function-1', revision: 3 } })));
  vi.stubGlobal('fetch', fetch);
  expect((await workbookApi.setFunction(before, functions[0], 'Zero')).functions).toEqual(canonicalFunctions(functions));
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ declaration: functions[0], previousName: 'Zero', expected: { id: 'function-1', revision: 3 } });
  await workbookApi.deleteFunction(before, 'Zero');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ name: 'Zero', expected: { id: 'function-1', revision: 3 } });
});

it.each([
  undefined, null, {}, 'bad', [null], [[]],
  [{ ...functions[0], parameters: [null] }],
  [{ ...functions[0], parameters: [[]] }],
  [{ ...functions[0], parameters: [{ name: 'x', type: 'date' }] }],
  [{ ...functions[0], body: null }],
  [functions[0], { ...functions[1], name: 'zero' }],
])('rejects incoherent function state on load', async (invalid) => {
  const bundle = { ...encodeWorkbookBundle(workbook), functions: invalid };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(bundle)))
    .mockImplementation(async () => new Response(JSON.stringify({ workbook: bundle })));
  vi.stubGlobal('fetch', fetch);
  await expect(workbookApi.loadWorkbook()).rejects.toThrow('invalid function declarations');

});

it('preserves invalid editable bodies and opaque canonical content without generating bindings', () => {
  const original = { ...saved, functions: [{ name: 'F', parameters: [], body: '=~{0061}+"~{oops}"' }, { name: 'SUM', parameters: [], body: '=broken(' }, { name: 'G', parameters: [], body: '' }], functionRevisions: { F: { id: 'f-id', revision: 0 }, SUM: { id: 'sum-id', revision: 0 }, G: { id: 'g-id', revision: 0 } } };
  expect(decodeWorkbookBundle(encodeWorkbookBundle(original)).functions).toEqual(canonicalFunctions(original.functions));
  expect(decodeWorkbookBundle(encodeWorkbookBundle({ ...workbookWithSheets([]), functions, functionRevisions: saved.functionRevisions })).functions).toEqual(canonicalFunctions(functions));
});

it('decodes a compact sheet creation response and rejects malformed success', async () => {
  const sheet = encodeWorkbookBundle(saved).documents[0];
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ sheet, membershipRevision: 2 })))
    .mockResolvedValueOnce(new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  expect((await workbookApi.createSheet({ name: 'Sheet', position: { x: 1, y: 2 }, expectedMembershipRevision: 1 })).sheet.id).toBe('sheet');
  expect(fetch).toHaveBeenCalledWith('/api/sheets', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Sheet', position: { x: 1, y: 2 }, expectedMembershipRevision: 1 }) }));
  await expect(workbookApi.createSheet({ name: 'Sheet', position: { x: 1, y: 2 }, expectedMembershipRevision: 1 })).rejects.toThrow();
});

it('rejects missing or duplicate function resource identities', () => {
  const bundle = encodeWorkbookBundle(saved);
  expect(() => decodeWorkbookBundle({ ...bundle, functionRevisions: {} })).toThrow('invalid function revisions');
  expect(() => decodeWorkbookBundle({ ...bundle, functionRevisions: { Zero: { id: 'same', revision: 0 }, Many: { id: 'same', revision: 0 } } })).toThrow('invalid function revisions');
});

it('creates, edits and deletes a parameter-bearing function without disturbing other declarations', async () => {
  const created = { name: 'New', parameters: [{ name: 'x', type: 'int' as const }], body: '=@x' };
  const edited = { ...created, parameters: [{ name: 'value', type: 'float' as const }], body: '=@value' };
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ declaration: created, version: { id: 'new-id', revision: 0 } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ declaration: edited, version: { id: 'new-id', revision: 1 } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ version: { id: 'new-id', revision: 1 } })));
  vi.stubGlobal('fetch', fetch);
  const afterCreate = await workbookApi.setFunction(saved, created);
  const afterEdit = await workbookApi.setFunction(afterCreate, edited, 'New');
  expect(afterEdit.functionRevisions).toEqual({ ...saved.functionRevisions, New: { id: 'new-id', revision: 1 } });
  expect(afterEdit.functions).toEqual(canonicalFunctions([...functions, edited]));
  const afterDelete = await workbookApi.deleteFunction(afterEdit, 'New');
  expect(afterDelete.functions).toEqual(canonicalFunctions(functions));
  expect(afterDelete.functionRevisions).toEqual(saved.functionRevisions);
});

it.each([
  ['foreign identity on edit', { declaration: functions[1], version: { id: 'foreign', revision: 1 } }],
  ['wrong revision on edit', { declaration: functions[1], version: { id: 'many-id', revision: 2 } }],
  ['missing declaration', { version: { id: 'many-id', revision: 1 } }],
  ['wrong parameter name', { declaration: { ...functions[1], parameters: [{ name: 'other', type: 'int' }, ...functions[1].parameters.slice(1)] }, version: { id: 'many-id', revision: 1 } }],
  ['wrong parameter type', { declaration: { ...functions[1], parameters: [{ name: 'p0', type: 'float' }, ...functions[1].parameters.slice(1)] }, version: { id: 'many-id', revision: 1 } }],
  ['malformed version', { declaration: functions[1], version: { id: '', revision: -1 } }],
])('rejects unsafe function edit response: %s', async (_label, response) => {
  const changed = { ...functions[1], body: '=42' };
  // All otherwise-valid responses must describe the requested edit.
  const result = 'declaration' in response && response.declaration ? { ...response, declaration: { ...response.declaration, body: changed.body } } : response;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(result))));
  await expect(workbookApi.setFunction(saved, changed, 'Many')).rejects.toThrow('Invalid function mutation response');
});

it('rejects colliding creation identities, invalid deletion acknowledgements and absent local versions', async () => {
  const declaration = { name: 'New', parameters: [], body: '=1' };
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ declaration, version: { id: 'zero-id', revision: 0 } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ version: { id: 'zero-id', revision: 1 } })));
  vi.stubGlobal('fetch', fetch);
  await expect(workbookApi.setFunction(saved, declaration)).rejects.toThrow('Invalid function mutation response');
  await expect(workbookApi.deleteFunction(saved, 'Zero')).rejects.toThrow('Invalid function mutation response');
  await expect(workbookApi.deleteFunction({ ...saved, functionRevisions: {} }, 'Zero')).rejects.toThrow('Missing function revision');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('creates the first function when optional function metadata is absent', async () => {
  const before = workbookWithSheets([]);
  const declaration = { name: 'First', parameters: [], body: '=1' };
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ declaration, version: { id: 'first-id', revision: 0 } })));
  vi.stubGlobal('fetch', fetch);
  const after = await workbookApi.setFunction(before, declaration);
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/workbook/functions', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ declaration }) });
  expect(after.functions).toEqual([declaration]);
  expect(after.functionRevisions).toEqual({ First: { id: 'first-id', revision: 0 } });
  expect(after.manifest).toEqual(before.manifest);
  expect(after.documents).toEqual(before.documents);
});

it('sorts a renamed function while reconciling its revision', async () => {
  const renamed = { ...functions[0], name: 'Renamed', body: '=2' };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ declaration: renamed, version: { id: 'zero-id', revision: 1 } }))));
  const result = await workbookApi.setFunction(saved, renamed, 'Zero');
  expect(result.functions).toEqual(canonicalFunctions([renamed, functions[1]]));
  expect(result.functionRevisions).toEqual({ Renamed: { id: 'zero-id', revision: 1 }, Many: saved.functionRevisions.Many });
});
