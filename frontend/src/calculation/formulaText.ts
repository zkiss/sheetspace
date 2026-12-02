import type { EagerFormulaFunction } from '@calculation/formulaFunctions';
import { diagnosticError, displayFormulaValue, formulaCollectionValues, formulaScalarValue, type FormulaScalarValue } from '@calculation/formulaValue';

const invalid = (message: string) => diagnosticError('#VALUE!', message);
const text = (value: string): FormulaScalarValue => ({ kind: 'text', value });

const concat: EagerFormulaFunction = {
  evaluation: 'eager',
  arity: { min: 0 },
  argumentKind: () => 'collection',
  invoke: (arguments_) => {
    let result = '';
    for (const argument of arguments_) {
      for (const value of formulaCollectionValues(argument)) {
        if (value.kind === 'error') return value;
        result += displayFormulaValue(value, { kind: 'general' }).display;
      }
    }
    return text(result);
  },
};

function textFunction(name: string, arity: number, calculate: (characters: string[], counts: number[]) => FormulaScalarValue): EagerFormulaFunction {
  return {
    evaluation: 'eager',
    arity: { min: arity, max: arity },
    argumentKind: () => 'scalar',
    invoke: (arguments_) => {
      const value = formulaScalarValue(arguments_[0]);
      if (value.kind !== 'text') return invalid(`${name} expected text.`);
      const counts: number[] = [];
      for (let i = 1; i < arguments_.length; i += 1) {
        const count = formulaScalarValue(arguments_[i]);
        if (count.kind !== 'number' || !Number.isInteger(count.value) || count.value < (name === 'MID' && i === 1 ? 1 : 0)) {
          return invalid(`${name} expected a valid integer ${name === 'MID' && i === 1 ? 'start' : 'count'}.`);
        }
        counts.push(count.value);
      }
      return calculate(Array.from(value.value), counts);
    },
  };
}

export const textFormulaFunctions: [string, EagerFormulaFunction][] = [
  ['CONCAT', concat],
  ['LEN', textFunction('LEN', 1, (characters) => ({ kind: 'number', value: characters.length }))],
  ['LEFT', textFunction('LEFT', 2, (characters, [count]) => text(characters.slice(0, count).join('')))],
  ['RIGHT', textFunction('RIGHT', 2, (characters, [count]) => text(count === 0 ? '' : characters.slice(-count).join('')))],
  ['MID', textFunction('MID', 3, (characters, [start, count]) => text(characters.slice(start - 1, start - 1 + count).join('')))],
  ['TRIM', textFunction('TRIM', 1, (characters) => text(characters.join('').replace(/^ +| +(?![\s\S])/g, '').replace(/ +/g, ' ')))],
  ['UPPER', textFunction('UPPER', 1, (characters) => text(characters.join('').toUpperCase()))],
  ['LOWER', textFunction('LOWER', 1, (characters) => text(characters.join('').toLowerCase()))],
];
