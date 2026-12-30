import { expect, it } from 'vitest';
import { setCustomFunction } from '@calculation/customFunctions';
import { renameSheet } from '@workbook/mutations/operations';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { decodeWorkbookBundle, encodeWorkbookBundle } from './workbookApi';

it('retains the single canonical function body through sheet replacement, rename and reload', () => {
  const target = sheetDocument({ id: 'target', name: 'Shared', rowCount: 2, columnCount: 1 });
  const caller = sheetDocument({ id: 'caller', name: 'Caller' });
  const defined = setCustomFunction(workbookWithSheets([caller, target]), { name: 'F', parameters: [], body: '=@Shared!A[1]' });
  if (!defined.ok) throw new Error(defined.error);
  const original = defined.workbook.functions![0]!.body;
  expect(original).toContain(target.content.rows[0]);
  const renamed = renameSheet(defined.workbook, 'target', 'Renamed');
  if (!renamed.ok) throw new Error(renamed.reason);
  const replacement = sheetDocument({ id: 'replacement', name: 'Shared' });
  const added = { ...renamed.value, manifest: { ...renamed.value.manifest, sheetIds: ['caller', 'replacement'] }, documents: { caller, replacement } };
  const loaded = decodeWorkbookBundle(encodeWorkbookBundle({ ...added, functionRevisions: { F: { id: 'function-id', revision: 0 } } }));
  expect(loaded.functions![0]!.body).toBe(original);
  expect(loaded.functions![0]!.body).not.toContain(replacement.content.rows[0]);
});
