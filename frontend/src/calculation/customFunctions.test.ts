import { describe, expect, it } from 'vitest';
import { deleteCustomFunction, displayFunctionBody, setCustomFunction, validateCustomFunction } from './customFunctions';
import type { CustomFunction, Workbook } from '@workbook/core/model';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';

const definition: CustomFunction = { name: 'fibonacci', parameters: [{ name: 'a', type: 'int' }, { name: 'b', type: 'float' }], body: '=SUM(a,b)' };
const workbook: Workbook = { manifest: { version: 1, revision: 0, sheetIds: [] }, documents: {} };

describe('custom function declarations', () => {
  it('accepts arbitrary parameter counts and preserves malformed bodies', () => {
    const result = setCustomFunction(workbook, { ...definition, parameters: Array.from({ length: 100 }, (_, index) => ({ name: `p${index}`, type: 'boolean' })), body: '=broken(' });
    expect(result.ok && result.workbook.functions?.[0].body).toBe('=broken(');
    expect(validateCustomFunction({ ...definition, parameters: [] }, [])).toBeUndefined();
  });

  it('preserves non-formula drafts without preparing invalid stored formulas', () => {
    const sheet = sheetDocument({ id: 'first', name: 'First', rowCount: 1, columnCount: 1 });
    const result = setCustomFunction(workbookWithSheets([sheet]), { ...definition, body: 'broken' });
    if (!result.ok) throw new Error(result.error);
    expect(result.workbook.functions![0]).toMatchObject({ body: 'broken' });
  });

  it('can display and repair an arbitrary string received from storage', () => {
    const malformed = { ...definition, body: '=~{invalid}' };
    const source = { ...workbook, functions: [malformed] };
    expect(displayFunctionBody(malformed, source)).toBe(malformed.body);
    const repaired = setCustomFunction(source, { ...definition, body: '=@a+1' }, definition.name);
    expect(repaired.ok && repaired.workbook.functions![0].body).toBe('=@a+1');
  });

  it('rejects invalid or colliding names and parameter declarations', () => {
    expect(validateCustomFunction({ ...definition, name: '1abc' }, [])).toBe('invalid-name');
    expect(validateCustomFunction({ ...definition, name: 'sum' }, [])).toBe('built-in-name');
    expect(validateCustomFunction({ ...definition, name: 'FIBONACCI' }, [definition])).toBe('duplicate-name');
    expect(validateCustomFunction({ ...definition, parameters: [{ name: 'true', type: 'int' }] }, [])).toBe('invalid-parameter-name');
    expect(validateCustomFunction({ ...definition, parameters: [{ name: 'a', type: 'int' }, { name: 'A', type: 'string' }] }, [])).toBe('duplicate-parameter-name');
    expect(validateCustomFunction({ ...definition, parameters: [{ name: 'x', type: 'unknown' as 'int' }] }, [])).toBe('invalid-parameter-type');
  });

  it('reserves everyday built-in names without regard to case', () => {
    for (const name of ['concat', 'len', 'left', 'right', 'mid', 'trim', 'upper', 'lower', 'round', 'roundup', 'rounddown', 'int', 'mod', 'power', 'iferror', 'iserror', 'isblank', 'isnumber', 'istext', 'islogical']) {
      expect(validateCustomFunction({ ...definition, name }, [])).toBe('built-in-name');
    }
  });

  it('renames and deletes definitions case-insensitively without mutating the original', () => {
    const original = { ...workbook, functions: [definition] };
    const result = setCustomFunction(original, { ...definition, name: 'next' }, 'FIBONACCI');
    expect(result.ok && result.workbook.functions?.map((item) => item.name)).toEqual(['next']);
    expect(original.functions).toEqual([definition]);
    expect(result.ok && deleteCustomFunction(result.workbook, 'NEXT').functions).toEqual([]);
  });

  it('sorts a renamed declaration by name', () => {
    const other = { name: 'other', parameters: [], body: '=1' };
    const source = { ...workbook, functions: [definition, other] };
    const result = setCustomFunction(source, { ...definition, name: 'zebra' }, definition.name);
    expect(result.ok && result.workbook.functions?.map((item) => item.name)).toEqual(['other', 'zebra']);
  });

  it('stores one body for all sheets, unchanged by adding a new caller', () => {
    const first = sheetDocument({ id: 'first', name: 'First', rowCount: 2, columnCount: 1 });
    const second = sheetDocument({ id: 'second', name: 'Second', rowCount: 2, columnCount: 1 });
    const result = setCustomFunction(workbookWithSheets([first]), { name: 'f', parameters: [], body: '=@First!A[1]' });
    if (!result.ok) throw new Error(result.error);
    const fn = result.workbook.functions![0];
    const withSecond = { ...result.workbook, documents: { ...result.workbook.documents, [second.id]: second } };
    expect(fn.body).toContain(first.content.rows[0]);
    expect(displayFunctionBody(fn, withSecond)).toBe('=@First!A[1]');
    expect(Object.keys(fn).sort()).toEqual(['body', 'name', 'parameters']);
  });
});
