import { describe, expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { setCustomFunction } from './customFunctions';
import { FormulaCalculation } from './formulaCalculation';
import { createRecordValueValidator } from './recordValidation';

describe('record validation with workbook functions', () => {
  it('validates everyday formulas with the same value and type rules', () => {
    const sheet = sheetDocument({ id: 'records', name: 'Records' });
    sheet.modelId = 'model';
    sheet.modelColumnBindings = { value: sheet.content.columns[0] };
    const validate = (type: 'int' | 'string' | 'boolean', formula: string) => createRecordValueValidator({
      ...workbookWithSheets([sheet]),
      dataModels: { model: { id: 'model', name: 'Model', columns: [{ id: 'value', name: 'Value', kind: 'manual', type }] } },
    }, sheet.id)(formula, type);
    expect(validate('int', '=IF(ROUND(1.005,2)=1.01,3,1/0)')).toBe(true);
    expect(validate('string', '="a"+UPPER("b")')).toBe(true);
    expect(validate('boolean', '=ISLOGICAL(FALSE)')).toBe(true);
    expect(validate('int', '=IFERROR(1/0,INT(-1.2))')).toBe(true);
    expect(validate('int', '=CONCAT(1)')).toBe(false);
    expect(validate('int', '=1+"2"')).toBe(false);
  });
  it('uses the same bound body identity as workbook calculation after reordering', () => {
    const sheet = sheetDocument({ id: 'records', name: 'Records', cells: { A1: '3', A2: '0', B1: '=firstvalue()' } });
    sheet.modelId = 'model';
    sheet.modelColumnBindings = { value: sheet.content.columns[0] };
    const source = { ...workbookWithSheets([sheet]), dataModels: { model: { id: 'model', name: 'Model', columns: [
      { id: 'value', name: 'Value', kind: 'manual' as const, type: 'float' as const },
    ] } } };
    const admitted = setCustomFunction(source, { name: 'firstvalue', parameters: [], body: '=@Records!Value[1]' });
    if (!admitted.ok) throw new Error(admitted.error);
    const reordered = { ...sheet, content: { ...sheet.content, rows: [sheet.content.rows[1], sheet.content.rows[0], ...sheet.content.rows.slice(2)] } };
    const workbook = { ...admitted.workbook, documents: { records: reordered } };
    const result = new FormulaCalculation().update(calculationProjection(workbook), { kind: 'structure' });
    expect(result.records.B2).toMatchObject({ kind: 'number', value: 3 });
    expect(createRecordValueValidator(workbook, sheet.id)('=1/firstvalue()', 'float')).toBe(true);
    expect(createRecordValueValidator({ ...workbook, functions: [] }, sheet.id)('=firstvalue()', 'float')).toBe(false);
  });
});
