import { describe, expect, it } from 'vitest';
import { formulaCallContext } from './formulaCallContext';
import { applyFormulaCompletion, formulaCompletions } from './formulaEditorLogic';

const custom = [{ name: 'MyFunc', parameters: [{ name: 'Input', type: 'float' as const }], body: '=@Input' }];
const atEnd = (raw: string) => formulaCallContext(raw, raw.length, custom);

describe('formula call context', () => {
  it('tracks boundaries, whitespace, nested calls and grouping', () => {
    expect(atEnd('=sum')).toBeUndefined();
    expect(atEnd('=sum \n(')?.parameter?.name).toBe('value');
    expect(atEnd('=IF(1, (2 + 3),\n MyFunc(')?.help.name).toBe('MyFunc');
    expect(atEnd('=IF(1, (2 + 3),\n MyFunc(4)')?.argumentIndex).toBe(2);
    expect(atEnd('=IF(1, (2, 3)')?.argumentIndex).toBe(1);
    expect(atEnd('=IF(1)')).toBeUndefined();
    expect(formulaCallContext('=IF()', 4)?.argumentIndex).toBe(0);
    expect(formulaCallContext('=IF()', 5)).toBeUndefined();
  });

  it('does not attribute unknown calls or quoted punctuation to the outer call', () => {
    expect(atEnd('=IF(1, unknown(')).toBeUndefined();
    expect(atEnd('=IF(1, unknown(2),')?.argumentIndex).toBe(2);
    expect(atEnd('=IF("a,""(", @\'a,\'\'(b\'!\'x,y\'[1],')?.argumentIndex).toBe(2);
    expect(atEnd('=IF("unfinished,(')?.argumentIndex).toBe(0);
    expect(atEnd('=IF(@partial(')?.help.name).toBe('IF');
    expect(atEnd('=1SUM(')).toBeUndefined();
  });

  it('maps repeated and excess argument slots without inventing parameters', () => {
    expect(atEnd('=SUM(1,2,3,')?.parameter?.name).toBe('value');
    expect(atEnd('=IF(1,2,3,')?.parameter).toBeUndefined();
    expect(atEnd('=MyFunc(1,')?.parameter).toBeUndefined();
    expect(atEnd('plain')).toBeUndefined();
  });
});

describe('custom function completions', () => {
  it('matches case insensitively and preserves spelling and replacement', () => {
    const raw = '=myfOO + 1';
    const completion = formulaCompletions(raw, { start: 4, end: 4 }, { sheetNames: [], customFunctions: custom }).find((item) => item.label === 'MyFunc')!;
    expect(applyFormulaCompletion(raw, completion)).toBe('=MyFunc + 1');
    expect(formulaCompletions('=@my', { start: 4, end: 4 }, { sheetNames: ['mySheet'], customFunctions: custom }).every((item) => item.kind !== 'function')).toBe(true);
  });
});
