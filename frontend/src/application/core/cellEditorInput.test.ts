import { expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { openCellInput, prepareCellEdit } from './cellInputPreparation';

const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 1 });
const workbook = workbookWithSheets([sheet]);

it.each([
  ['2024/02/29', '@date:2024-02-29'],
  ['2024-02-29T12:34:56.123400000', '@datetime:2024-02-29 12:34:56.123400000'],
  ['03/04/2026', '03/04/2026'],
  ['"2024-02-29"', '"2024-02-29"'],
  ['"2024-02-29 12:30"', '"2024-02-29 12:30"'],
  ['"=1+2"', '"=1+2"'],
  ['"A ""quote"""', '"A ""quote"""'],
  ['@date:2024-02-29', '"@date:2024-02-29"'],
  ['@datetime:bad', '"@datetime:bad"'],
  ['', ''],
])('prepares %j as %j', (text, raw) => {
  expect(prepareCellEdit(text, workbook, sheet.id)).toEqual({ ok: true, raw });
});

it.each([
  '2023-02-29', '2024-02-29T12:30Z', '2024-02-29T12:30+01:00',
  '2024-02-29 12:30:00.1234567890',
])('rejects %s with a corrective message', (text) => {
  expect(prepareCellEdit(text, workbook, sheet.id)).toMatchObject({ ok: false, message: expect.stringContaining('Use double quotes') });
});

it.each([
  ['@datetime:2024-02-29 12:30:01.001000000', '2024-02-29 12:30:01.001000000'],
  ['@date:2024-02-29', '2024-02-29'],
  ['"2024-02-29"', '"2024-02-29"'],
  ['2024-02-29', '"2024-02-29"'],
  ['42', '42'],
])('opens stored %j as %j', (raw, draft) => {
  expect(openCellInput(raw, workbook, sheet.id)).toBe(draft);
});
