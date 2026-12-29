import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DataModel, Workbook } from '@workbook/core/model';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { persistedWorkbookClient } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useWorkbookController } from './useWorkbookController';

function fixture(sorting = true) {
  const model: DataModel = { id: 'model', name: 'Model', columns: [
    { id: 'input', name: 'Input', kind: 'manual', type: 'float' },
    { id: 'output', name: 'Output', kind: 'calculated', type: 'float', formula: '=SUM(@Input[1])' },
  ] };
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 2, cells: { A1: '3' } });
  const other = sheetDocument({ id: 'other', name: 'Other', rowCount: 2, columnCount: 1, cells: { A1: '=@Sheet!A[#2]', A2: '2' } });
  const bound = bindSheetToModel({ ...workbookWithSheets([sheet, other]), dataModels: { model } }, 'sheet', 'model', () => 'unused');
  if (!bound.ok) throw new Error(bound.reason);
  const target = bound.value.documents.sheet!;
  const dependent = bound.value.documents.other!;
  const initial: Workbook = { ...bound.value, documents: { ...bound.value.documents,
    sheet: { ...target, sorting: sorting ? [{ columnId: target.modelColumnBindings!.output!, direction: 'ascending' }] : undefined },
    other: { ...dependent, sorting: sorting ? [{ columnId: dependent.content.columns[0]!, direction: 'ascending' }] : undefined, content: { ...dependent.content, rows: [...dependent.content.rows].reverse(), cells: { ...dependent.content.cells, [cellIdentityKey({ rowId: dependent.content.rows[0]!, columnId: dependent.content.columns[0]! })]: prepareUserFormula('=@Sheet!Input[#2]', bound.value, 'other') } } },
  } };
  return { api: persistedWorkbookClient(initial), initial };
}

async function submit(result: { current: ReturnType<typeof useWorkbookController> }) {
  act(() => result.current.commands.changeEntryField('sheet', 'input', '1'));
  await act(async () => { await result.current.commands.submitEntryDraft('sheet'); });
}

async function replay(result: { current: ReturnType<typeof useWorkbookController> }, direction: 'undo' | 'redo', expected: string[]) {
  act(() => result.current.commands[direction]());
  await waitFor(() => expect(result.current.workbook.documents.sheet!.content.rows).toEqual(expected));
}

function assertEndpoint(result: { current: ReturnType<typeof useWorkbookController> }, initial: Workbook, rowId: string, admitted: boolean) {
  const target = initial.documents.sheet!;
  const dependent = initial.documents.other!;
  const input = target.modelColumnBindings!.input!;
  const output = target.modelColumnBindings!.output!;
  const inputKey = cellIdentityKey({ rowId, columnId: input });
  const outputKey = cellIdentityKey({ rowId, columnId: output });
  const cells = admitted ? { ...target.content.cells, [inputKey]: '1', [outputKey]: prepareUserFormula('=SUM(@Input[1])', result.current.workbook, 'sheet') } : target.content.cells;
  expect(result.current.workbook.documents.sheet!.content).toEqual({
    ...target.content, rows: admitted ? [rowId, ...target.content.rows] : target.content.rows, cells,
  });
  expect(result.current.workbook.documents.other!.content).toEqual({
    ...dependent.content, rows: admitted ? [...dependent.content.rows].reverse() : dependent.content.rows,
  });
  if (!admitted) {
    expect(Object.prototype.hasOwnProperty.call(result.current.workbook.documents.sheet!.content.cells, inputKey)).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result.current.workbook.documents.sheet!.content.cells, outputKey)).toBe(false);
  }
  expect(result.current.canUndo).toBe(admitted);
  expect(result.current.canRedo).toBe(!admitted);
}

function assertNoSubstituteWrites(api: ReturnType<typeof persistedWorkbookClient>) {
  expect(api.admitRecord).toHaveBeenCalledOnce();
  expect(api.writeCells).not.toHaveBeenCalled();
  expect(api.admitModelLifecycle).toHaveBeenCalledTimes(3);
  expect(api.writeSorting).not.toHaveBeenCalled();
  expect(api.writeAxisOrder).not.toHaveBeenCalled();
}

describe('persisted record replay integration', () => {
  it('adopts exact authoritative endpoints through an admission and three history moves', async () => {
    const { api, initial } = fixture();
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial, apiClient: api }));
    expect(result.current.workbook.documents.sheet!.content).toEqual(initial.documents.sheet!.content);
    expect(result.current.workbook.documents.other!.content).toEqual(initial.documents.other!.content);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
    await submit(result);
    const admitted = result.current.workbook;
    const rowId = api.admitRecord.mock.calls[0]![1].rowId;
    const request = api.admitRecord.mock.calls[0]![1];
    const bindings = initial.documents.sheet!.modelColumnBindings!;
    expect(Object.prototype.hasOwnProperty.call(initial.documents.sheet!.content.cells, cellIdentityKey({ rowId, columnId: bindings.input! }))).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(initial.documents.sheet!.content.cells, cellIdentityKey({ rowId, columnId: bindings.output! }))).toBe(false);
    assertEndpoint(result, initial, rowId, true);
    expect(request.before.documents.sheet!.content.rows).toEqual(initial.documents.sheet!.content.rows);
    expect(request.before.documents.other!.content.rows).toEqual(initial.documents.other!.content.rows);
    expect(request.rowOrders).toEqual([
      { sheetId: 'sheet', order: [rowId, initial.documents.sheet!.content.rows[0]] },
      { sheetId: 'other', order: [...initial.documents.other!.content.rows].reverse() },
    ]);
    expect(admitted.documents.sheet!.content.rows).toEqual([rowId, initial.documents.sheet!.content.rows[0]]);
    expect(admitted.documents.other!.content.rows).toEqual([...initial.documents.other!.content.rows].reverse());
    const admittedCells = admitted.documents.sheet!.content.cells;
    const output = admitted.documents.sheet!.modelColumnBindings!.output!;
    const formula = admittedCells[cellIdentityKey({ rowId, columnId: output })];
    const input = admitted.documents.sheet!.modelColumnBindings!.input!;
    expect(admittedCells[cellIdentityKey({ rowId, columnId: input })]).toBe('1');
    expect(formula).toBe(prepareUserFormula('=SUM(@Input[1])', result.current.workbook, 'sheet'));
    expect(Object.keys(admittedCells).filter((key) => key.startsWith(`${rowId}\0`)).sort()).toEqual([
      cellIdentityKey({ rowId, columnId: input }), cellIdentityKey({ rowId, columnId: output }),
    ].sort());

    await replay(result, 'undo', initial.documents.sheet!.content.rows);
    assertEndpoint(result, initial, rowId, false);
    await replay(result, 'redo', admitted.documents.sheet!.content.rows);
    assertEndpoint(result, initial, rowId, true);
    await replay(result, 'undo', initial.documents.sheet!.content.rows);
    assertEndpoint(result, initial, rowId, false);
    expect(api.admitModelLifecycle.mock.calls.map((call) => call[1].documents.sheet!.content.rows)).toEqual([
      initial.documents.sheet!.content.rows, admitted.documents.sheet!.content.rows, initial.documents.sheet!.content.rows,
    ]);
    assertNoSubstituteWrites(api);
  });
});
