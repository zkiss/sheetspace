import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { bindSheetToModel } from '@application/core/modelLifecycle';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import type { DataModel } from '@workbook/core/model';
import { useWorkbookController } from '@test-support/testWorkbookController';

it('publishes draft changes and feedback without changing the workbook', () => {
  const model: DataModel = { id: 'm', name: 'Model', columns: [{ id: 'n', name: 'Number', kind: 'manual', type: 'int' }] };
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 1, columnCount: 1 });
  const initial = { ...workbookWithSheets([sheet]), dataModels: { m: model } };
  const bound = bindSheetToModel(initial, 's', 'm', () => 'new');
  if (!bound.ok) throw new Error(bound.reason);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: bound.value }));
  const baseline = result.current.workbook;
  act(() => result.current.commands.changeEntryField('s', 'n', '1e'));
  expect(result.current.entrySessions.s?.draft.fields.n?.invalid).toBe(false);
  act(() => result.current.commands.leaveEntryField('s', 'n'));
  expect(result.current.entrySessions.s?.draft.fields.n?.invalid).toBe(true);
  act(() => result.current.commands.dismissEntryFeedback('s', 'n'));
  expect(result.current.entrySessions.s?.draft.fields.n).toEqual({ raw: '1e', invalid: true });
  expect(result.current.workbook).toBe(baseline);
});

it('keeps a sheet and its unfinished entry draft when deletion is attempted', () => {
  const model: DataModel = { id: 'm', name: 'Model', columns: [{ id: 'n', name: 'Number', kind: 'manual', type: 'int' }] };
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 1, columnCount: 1 });
  const bound = bindSheetToModel({ ...workbookWithSheets([sheet]), dataModels: { m: model } }, sheet.id, model.id, () => 'new');
  if (!bound.ok) throw new Error(bound.reason);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: bound.value }));
  const baseline = result.current.workbook;
  act(() => result.current.commands.changeEntryField(sheet.id, 'n', '15'));
  act(() => {
    expect(result.current.commands.deleteSheet(sheet.id)).toEqual({ ok: false, reason: 'pending-model-transition' });
  });
  expect(result.current.workbook).toBe(baseline);
  expect(result.current.entrySessions.s?.draft.fields.n?.raw).toBe('15');
});

it('ignores a late entry-field event from a sheet after its deletion', () => {
  const sheet = sheetDocument({ id: 'removed', name: 'Removed', rowCount: 1, columnCount: 1 });
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbookWithSheets([sheet]) }));
  const oldCommands = result.current.commands;
  act(() => { expect(result.current.commands.deleteSheet(sheet.id)).toMatchObject({ ok: true }); });
  const after = result.current.workbook;
  act(() => {
    oldCommands.changeEntryField(sheet.id, 'retired-property', 'late edit');
    oldCommands.leaveEntryField(sheet.id, 'retired-property');
    oldCommands.dismissEntryFeedback(sheet.id, 'retired-property');
    expect(oldCommands.updateCellContent(sheet.id, 'A1', 'late edit')).toEqual({ ok: false, reason: 'unknown-sheet' });
    expect(oldCommands.renameSheet(sheet.id, 'late rename')).toEqual({ ok: false, reason: 'unknown-sheet' });
  });

  expect(result.current.workbook).toBe(after);
  expect(result.current.workbook.documents).not.toHaveProperty(sheet.id);
  expect(result.current.entrySessions).not.toHaveProperty(sheet.id);
});

it('rejects a cell edit at a coordinate outside the durable axes', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet', rowCount: 1, columnCount: 1 });
  const workbook = workbookWithSheets([sheet]);
  const { result } = renderHook(() => useWorkbookController({ initialWorkbook: workbook }));
  act(() => {
    expect(result.current.commands.updateCellContent(sheet.id, 'A2', 'unavailable')).toEqual({ ok: false, reason: 'invalid-cell' });
  });
  expect(result.current.workbook).toBe(workbook);
});
