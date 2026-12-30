import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindSheetToModel, replaceModelDeclaration, unbindSheetFromModel } from '@application/core/modelLifecycle';
import { applyWorkbookOperation, preparePasteCellWrites } from '@application/core/userActions';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { displayRawCellValue } from '@calculation/formulaValue';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { calculationProjection } from '@workbook/read/calculationProjection';
import type { DataModel, Workbook } from '@workbook/core/model';
import { decodeCellTextLiteral } from '@workbook/core/cellLiteral';
import { cellRawContent } from '@workbook/read/queries';
import type { ModelMutationResult } from '@workbook/mutations/dataModel';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { decodeWorkbookBundle, encodeWorkbookBundle, workbookApi } from './workbookApi';
import { scopedLifecycleRequest } from './scopedLifecycle';
import { validLifecycleWorkbook } from './lifecycleWorkbookValidation';

function successful(result: ModelMutationResult): Workbook {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

afterEach(() => vi.unstubAllGlobals());

describe('lifecycle HTTP mapping', () => {
  it('removes extra ordinary columns through binding, structural replacement and reload', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 2, cells: { A1: '42' } });
    const extra = sheet.content.columns[1];
    const model: DataModel = { id: 'model', name: 'Model', columns: [{ id: 'input', name: 'Input', kind: 'manual', type: 'float' }] };
    const initial = { ...workbookWithSheets([{ ...sheet, columnNames: { [extra]: 'Extra' }, presentation: { ...sheet.presentation, columnWidths: { [extra]: 125 } } }]), dataModels: { model } };
    const bound = successful(bindSheetToModel(initial, sheet.id, model.id, () => 'new'));
    const changed = successful(replaceModelDeclaration(bound, { ...model, columns: [...model.columns, { id: 'new', name: 'New', kind: 'manual', type: 'float' }] }, () => 'new'));
    const reloaded = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(changed))));

    expect(reloaded.documents.sheet.content.columns).toEqual([sheet.content.columns[0], 'new']);
    expect(reloaded.documents.sheet.columnNames).toBeUndefined();
    expect(reloaded.documents.sheet.presentation.columnWidths[extra]).toBeUndefined();
    expect(cellRawContent(reloaded.documents.sheet, 'A1')).toBe('42');
    expect(cellRawContent(reloaded.documents.sheet, 'C1')).toBeUndefined();
  });
  it('preserves a grid-pasted formula-like literal through workbook serialization', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 1 });
    const workbook = workbookWithSheets([sheet]);
    const paste = preparePasteCellWrites(workbook, sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
      ok: true, value: { kind: 'external', grid: { rowCount: 1, columnCount: 1, rows: [['=1+2']] } },
    });
    if (!paste.ok) throw new Error(paste.reason);
    const applied = applyWorkbookOperation(workbook, { kind: 'write-cells', operationId: 'paste', writes: paste.writes });
    if (!applied.ok) throw new Error(applied.reason);

    const reloaded = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(applied.value.nextWorkbook))));
    const raw = cellRawContent(reloaded.documents.sheet!, 'A1')!;
    expect(decodeCellTextLiteral(raw)).toBe('=1+2');
    expect(displayRawCellValue(raw)).toEqual({ kind: 'text', value: '=1+2', display: '=1+2' });
    expect(new FormulaCalculation().update(calculationProjection(reloaded), { kind: 'structure' }).sheet).toEqual({});
  });

  it('sends a scoped patch and keeps frozen errors and formula-looking text non-executable', async () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 2, cells: { A1: '1' } });
    const model: DataModel = { id: 'model', name: 'Model', columns: [
      { id: 'text', name: 'Text', kind: 'calculated', type: 'string', formula: '="=1+2"' },
      { id: 'error', name: 'Error', kind: 'calculated', type: 'float', formula: '=1/0' },
    ] };
    const before: Workbook = { ...workbookWithSheets([sheet]), dataModels: { model } };
    const bound = successful(bindSheetToModel(before, sheet.id, model.id, () => 'new'));
    const after = successful(unbindSheetFromModel(bound, sheet.id));
    const patch = scopedLifecycleRequest(encodeWorkbookBundle(bound), encodeWorkbookBundle(after));
    const response = { sheets: [...patch.documents.map(({ id }) => id), ...patch.sheetDeltas.map(({ sheetId }) => sheetId)].map((id) => ({ sheetId: id, revision: patch.guards.sheets.find((item) => item.id === id)!.revision + 1 })), deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [] };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    vi.stubGlobal('fetch', fetch);

    const reloaded = (await workbookApi.admitModelLifecycle(bound, after)).workbook;

    expect(fetch).toHaveBeenCalledWith('/api/workbook/model-lifecycle', expect.objectContaining({ method: 'PUT' }));
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(patch);
    expect(decodeCellTextLiteral(cellRawContent(reloaded.documents.sheet!, 'A1')!)).toBe('=1+2');
    expect(decodeCellTextLiteral(cellRawContent(reloaded.documents.sheet!, 'B1')!)).toBe('#DIV/0!');
    expect(new FormulaCalculation().update(calculationProjection(reloaded), { kind: 'structure' }).sheet).toEqual({});
    expect(reloaded.documents.sheet!.modelId).toBeUndefined();
  });

  it('retains stable targets and broken removed properties through serialized reload and same-name reuse', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 3, cells: { A1: '4' } });
    const model: DataModel = { id: 'model', name: 'Model', columns: [
      { id: 'input', name: 'Input', kind: 'manual', type: 'float' },
      { id: 'output', name: 'Output', kind: 'calculated', type: 'float', formula: "=@'Input'[1]*2" },
    ] };
    const workbook = successful(bindSheetToModel({ ...workbookWithSheets([sheet]), dataModels: { model } }, sheet.id, model.id, () => 'new'));
    const removed = successful(replaceModelDeclaration(workbook, { ...model, columns: [model.columns[1]!] }, () => 'fresh'));
    const reloaded = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(removed))));
    const reused = successful(replaceModelDeclaration(reloaded, { ...model, columns: [model.columns[1]!, { ...model.columns[0]!, id: 'replacement' }] }, () => 'replacement-column'));
    const roundTrip = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(reused))));
    const results = new FormulaCalculation().updateStored(calculationProjection(roundTrip), roundTrip, { kind: 'structure' });

    expect(roundTrip.documents.sheet!.modelColumnBindings?.output).toBe(workbook.documents.sheet!.modelColumnBindings?.output);
    expect(roundTrip.documents.sheet!.modelColumnBindings?.replacement).toBe('replacement-column');
    expect(results.sheet.A1?.display).toBe('#REF!');
  });
});

describe('sorting persistence mapping', () => {
  it('round trips independent sorting and row identities with their cell contents', () => {
    const first = sheetDocument({ id: 'first', name: 'First', rowCount: 2, columnCount: 2, cells: { A1: '=1+2', B2: '7' } });
    const second = sheetDocument({ id: 'second', name: 'Second', rowCount: 2, columnCount: 1 });
    const sorted = { ...first, sorting: [{ columnId: first.content.columns[1], direction: 'descending' as const }], content: { ...first.content, rows: [...first.content.rows].reverse() } };
    const other = { ...second, sorting: [{ columnId: second.content.columns[0], direction: 'ascending' as const }] };
    const loaded = decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(workbookWithSheets([sorted, other])))));
    expect(loaded.documents.first.sorting).toEqual(sorted.sorting);
    expect(loaded.documents.second.sorting).toEqual(other.sorting);
    expect(loaded.documents.first.content).toEqual(sorted.content);
  });

  it('rejects unknown, duplicate and invalid sorting criteria', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 1 });
    const bundle = encodeWorkbookBundle(workbookWithSheets([sheet]));
    const columnId = sheet.content.columns[0];
    for (const sorting of [[{ columnId: 'missing', direction: 'ascending' }], [{ columnId, direction: 'sideways' }], [{ columnId, direction: 'ascending' }, { columnId, direction: 'descending' }]]) {
      expect(() => decodeWorkbookBundle({ ...bundle, documents: [{ ...bundle.documents[0], sorting } as typeof bundle.documents[0]] })).toThrow('invalid sorting criteria');
    }
  });
});

it('rejects a successful HTTP status without a valid persisted workbook', async () => {
  const before = workbookWithSheets([sheetDocument({ id: 'sheet', name: 'Sheet' })]);
  const fetch = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ sheets: [{ sheetId: 'sheet', revision: -1 }], deletedSheetIds: [], modelRevisions: {}, deletedModelIds: [] }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);

  await expect(workbookApi.admitModelLifecycle(before, before)).rejects.toThrow('Invalid scoped lifecycle response');
  await expect(workbookApi.admitModelLifecycle(before, before)).rejects.toThrow('Invalid scoped lifecycle response');
});

it('settles compact demo replacements while retaining unchanged function identity', async () => {
  const { buildStudioDemoWorkbook } = await import('@application/core/studioDemo');
  const { buildUkTaxDemoWorkbook } = await import('@application/core/ukTaxDemo');
  const before = workbookWithSheets([sheetDocument({ id: 'original', name: 'Original' })]);
  const fetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
    const patch = JSON.parse(String(init.body));
    const response = {
      sheets: [...patch.documents.map(({ id }: { id: string }) => id), ...patch.sheetDeltas.map(({ sheetId }: { sheetId: string }) => sheetId)]
        .map((id: string) => ({ sheetId: id, revision: (patch.guards.sheets.find((guard: { id: string }) => guard.id === id)?.revision ?? -1) + 1 })),
      deletedSheetIds: patch.deletedSheetIds,
      modelRevisions: Object.fromEntries(patch.dataModels.map(({ id }: { id: string }) => [id, (patch.guards.models.find((guard: { id: string }) => guard.id === id)?.revision ?? -1) + 1])),
      deletedModelIds: patch.deletedModelIds,
      ...(patch.sheetIds ? { membershipRevision: patch.guards.membership + 1 } : {}),
      ...(patch.functions ? { functionRevisions: Object.fromEntries(patch.functions.map(({ name }: { name: string }) => [name, { id: `id-${name}`, revision: 0 }])) } : {}),
    };
    return new Response(JSON.stringify(response), { status: 200 });
  });
  vi.stubGlobal('fetch', fetch);

  const studio = (await workbookApi.admitModelLifecycle(before, buildStudioDemoWorkbook(before.functions))).workbook;
  const version = studio.functionRevisions!.BUDGET_STATUS;
  expect(version).toEqual({ id: 'id-BUDGET_STATUS', revision: 0 });
  const repeated = (await workbookApi.admitModelLifecycle(studio, buildStudioDemoWorkbook(studio.functions))).workbook;
  const tax = (await workbookApi.admitModelLifecycle(repeated, buildUkTaxDemoWorkbook(repeated.functions))).workbook;

  expect(JSON.parse(fetch.mock.calls[1][1].body).functions).toBeUndefined();
  expect(JSON.parse(fetch.mock.calls[2][1].body).functions).toBeUndefined();
  expect(repeated.functionRevisions!.BUDGET_STATUS).toEqual(version);
  expect(validLifecycleWorkbook(repeated)).toBe(true);
  expect(validLifecycleWorkbook(tax)).toBe(true);
  expect(tax.functionRevisions!.BUDGET_STATUS).toEqual(version);
  expect(decodeWorkbookBundle(encodeWorkbookBundle(tax)).functionRevisions).toEqual(tax.functionRevisions);
});
