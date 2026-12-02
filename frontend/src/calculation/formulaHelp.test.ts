import { describe, expect, it } from 'vitest';
import { builtInFormulaFunctions } from './formulaBuiltins';
import { helpParameterAt, lookupFunctionHelp } from './formulaHelp';
import { matchFormulaCriterion, parseFormulaCriterion } from './formulaCriteria';

describe('function help catalog', () => {
  it('covers every registered builtin with a signature matching its arity', () => {
    for (const [name, definition] of builtInFormulaFunctions) {
      const help = lookupFunctionHelp(name.toLowerCase());
      expect(help, name).toBeDefined();
      expect(help!.description).not.toBe('');
      expect(help!.parameters.every((item) => item.name && item.description)).toBe(true);
      expect(help!.parameters.filter((item) => !item.optional).length).toBe(definition.arity.min);
      expect(help!.repeatFrom === undefined ? help!.parameters.length : undefined).toBe(definition.arity.max);
      if (help!.repeatFrom !== undefined) expect(help!.repeatFrom).toBeLessThan(help!.parameters.length);
    }
  });

  it('explains defaults, errors, laziness, and typed criteria', () => {
    expect(lookupFunctionHelp('sumif')!.parameters[2].description).toContain('Defaults to criteria_range');
    expect(lookupFunctionHelp('average')!.description).toContain('#DIV/0!');
    expect(lookupFunctionHelp('if')!.description).toContain('Only the selected branch');
    expect(lookupFunctionHelp('countif')!.parameters[1].description).toContain('type-sensitive');
  });

  it('describes criterion operand parsing and blank matching for both conditional aggregates', () => {
    for (const name of ['COUNTIF', 'SUMIF']) {
      const description = lookupFunctionHelp(name)!.parameters[1].description;
      expect(description).toContain('1 and TRUE are parsed as numbers and booleans');
      expect(description).toContain('"""1""" matches text 1');
      expect(description).toContain('"=" and "<>" match blank and nonblank');
    }
    for (const [text, candidate, expected] of [
      ['1', { kind: 'number', value: 1 }, true],
      ['1', { kind: 'text', value: '1' }, false],
      ['"1"', { kind: 'text', value: '1' }, true],
      ['TRUE', { kind: 'boolean', value: true }, true],
      ['=', { kind: 'blank' }, true],
      ['<>', { kind: 'text', value: '' }, true],
    ] as const) {
      const parsed = parseFormulaCriterion({ kind: 'text', value: text });
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(matchFormulaCriterion(parsed.value, candidate)).toEqual({ ok: true, value: expected });
    }
  });

  it('describes conditional error propagation for lazy logical collections', () => {
    for (const name of ['AND', 'OR']) {
      expect(lookupFunctionHelp(name)!.parameters[0].description).toContain('only if reached before a decisive value');
    }
  });

  it('maps repeating groups and rejects invalid or out-of-range slots', () => {
    const help = { name: 'EXAMPLE', description: 'Example', parameters: [{ name: 'first', description: 'first' }, { name: 'left', description: 'left' }, { name: 'right', description: 'right' }], repeatFrom: 1 };
    expect([0, 1, 2, 3, 4, 5].map((index) => helpParameterAt(help, index)?.name)).toEqual(['first', 'left', 'right', 'left', 'right', 'left']);
    expect(helpParameterAt(help, -1)).toBeUndefined();
    expect(helpParameterAt(help, 1.5)).toBeUndefined();
    expect(helpParameterAt(lookupFunctionHelp('abs')!, 1)).toBeUndefined();
    expect(helpParameterAt({ ...help, repeatFrom: 3 }, 4)).toBeUndefined();
  });

  it('projects custom declarations without inventing descriptions', () => {
    const custom = [{ name: 'MyFunc', parameters: [{ name: 'Input', type: 'float' as const }, { name: 'Label', type: 'string' as const }], body: '=Input' }];
    expect(lookupFunctionHelp('myfunc', custom)).toEqual({ name: 'MyFunc', description: 'No description available.', parameters: [{ name: 'Input', type: 'float', description: 'No description available.' }, { name: 'Label', type: 'string', description: 'No description available.' }] });
    expect(lookupFunctionHelp('unknown', custom)).toBeUndefined();
    expect(lookupFunctionHelp('sum', custom)?.name).toBe('SUM');
  });
});
