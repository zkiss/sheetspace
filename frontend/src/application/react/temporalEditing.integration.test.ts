import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useWorkbookController } from '@test-support/testWorkbookController';
import { useCellEditing } from '@grid/useCellEditing';
import { cellTargetAt } from '@grid/cellInteraction';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { cellRawContent } from '@workbook/read/queries';
import { decodeWorkbookBundle, encodeWorkbookBundle } from '@infrastructure/persistence/workbookApi';

function editingHarness(initialWorkbook = workbookWithSheets([
  sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2 }),
])) {
  const { result } = renderHook(() => {
    const controller = useWorkbookController({ initialWorkbook });
    return { controller, editing: useCellEditing({ commands: controller.commands, workbook: controller.workbook }) };
  });
  const target = (address: string) => cellTargetAt(result.current.controller.workbook.documents.sheet, address)!;
  const raw = (address = 'A1') => cellRawContent(result.current.controller.workbook.documents.sheet, address);
  const edit = (value: string, address = 'A1') => {
    act(() => result.current.editing.startEditingCell(target(address)));
    act(() => result.current.editing.updateEditingCellValue(value));
    act(() => result.current.editing.commitActiveEdit());
  };
  const reload = () => decodeWorkbookBundle(JSON.parse(JSON.stringify(encodeWorkbookBundle(result.current.controller.workbook))));
  return { result, target, raw, edit, reload };
}

it('preserves inferred dates and datetimes through formatting, reload and formula references', () => {
  const h = editingHarness();
  h.edit('2024-02-29T12:30:01.123400000');
  h.edit('2024-03-01', 'B1');
  act(() => {
    h.result.current.controller.commands.updateCellContent('sheet', 'A2', '=@A[1]');
    h.result.current.controller.commands.updateCellContent('sheet', 'B2', '=@B[1]');
    h.result.current.controller.commands.writeNumberFormats('sheet', [{
      scope: 'column', targetId: h.result.current.controller.workbook.documents.sheet.content.columns[0]!,
      properties: { numberFormat: { kind: 'number', precision: 2 } },
    }]);
  });
  const reloaded = editingHarness(h.reload());
  expect(reloaded.raw()).toBe('@datetime:2024-02-29 12:30:01.123400000');
  expect(reloaded.raw('B1')).toBe('@date:2024-03-01');
  expect(reloaded.result.current.controller.formulaResults.sheet.A2).toMatchObject({ kind: 'datetime', value: '2024-02-29 12:30:01.123400000' });
  expect(reloaded.result.current.controller.formulaResults.sheet.B2).toMatchObject({ kind: 'date', value: '2024-03-01' });
  act(() => reloaded.result.current.editing.startEditingCell(reloaded.target('A1')));
  expect(reloaded.result.current.editing.editingCell).toMatchObject({ draft: '2024-02-29 12:30:01.123400000' });
});

it.each(['=1+2', '2024-02-29', '2024-02-29 12:30', '2023-02-29'])('retains quoted %s as text after reload', (value) => {
  const h = editingHarness();
  const quoted = `"${value}"`;
  h.edit(quoted);
  h.edit('=@A[1]', 'B1');
  const reloaded = editingHarness(h.reload());
  expect(reloaded.result.current.controller.formulaResults.sheet.B1).toMatchObject({ kind: 'text', value });
  act(() => reloaded.result.current.editing.startEditingCell(reloaded.target('A1')));
  expect(reloaded.result.current.editing.editingCell).toMatchObject({ draft: quoted });
});
