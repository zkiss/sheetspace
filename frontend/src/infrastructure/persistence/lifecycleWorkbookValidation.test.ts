import { expect, it } from 'vitest';
import type { Workbook } from '@workbook/core/model';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { validLifecycleWorkbook } from './lifecycleWorkbookValidation';

it('rejects malformed or internally inconsistent workbook responses before adoption', () => {
  const sheet = sheetDocument({ id: 's', name: 'Sheet' });
  const workbook = workbookWithSheets([sheet]);
  expect(validLifecycleWorkbook(workbook)).toBe(true);
  const malformed = [
    { ...workbook, functions: [{ name: 'F', body: '=1', parameters: [] }] },
    { ...workbook, dataModels: { wrong: { id: 'different', name: 'Model', columns: [] } } },
    { ...workbook, manifest: { ...workbook.manifest, sheetIds: ['s', 's'] } },
    { ...workbook, documents: { s: { ...sheet, id: 'wrong' } } },
    { ...workbook, documents: { s: { ...sheet, frame: { ...sheet.frame, position: { x: NaN, y: 0 } } } } },
    { ...workbook, documents: { s: { ...sheet, revision: -1 } } },
  ];
  for (const invalid of malformed) expect(validLifecycleWorkbook(invalid as Workbook)).toBe(false);
});
