import type { EagerFormulaFunction } from '@calculation/formulaFunctions';
import { diagnosticError, formulaScalarValue, type FormulaScalarValue } from '@calculation/formulaValue';

type Calculation = (values: number[]) => FormulaScalarValue;
const invalid = (message: string) => diagnosticError('#VALUE!', message);
const number = (value: number): FormulaScalarValue => Number.isFinite(value)
  ? { kind: 'number', value }
  : invalid('Numeric result is not finite.');

function numericFunction(name: string, arity: number, calculate: Calculation): EagerFormulaFunction {
  return {
    evaluation: 'eager',
    arity: { min: arity, max: arity },
    argumentKind: () => 'scalar',
    invoke: (arguments_) => {
      const values: number[] = [];
      for (const argument of arguments_) {
        const value = formulaScalarValue(argument);
        if (value.kind !== 'number') return invalid(`${name} expected a number.`);
        values.push(value.value);
      }
      return calculate(values);
    },
  };
}

function roundDecimal(value: number, digits: number, mode: 'nearest' | 'up' | 'down'): FormulaScalarValue {
  if (!Number.isInteger(digits)) return invalid('Rounding digits must be an integer.');
  if (value === 0) return number(value);
  const [mantissa, exponentText] = Math.abs(value).toString().split('e');
  const exponent = Number(exponentText ?? 0);
  const [whole, fraction = ''] = mantissa.split('.');
  const coefficient = BigInt(whole + fraction);
  const shift = exponent - fraction.length + digits;
  if (shift >= 0) return number(value);
  if (shift < -400) {
    if (mode !== 'up') return number(value < 0 ? -0 : 0);
    return number((value < 0 ? -1 : 1) * 10 ** -digits);
  }
  const divisor = 10n ** BigInt(-shift);
  let rounded = coefficient / divisor;
  const remainder = coefficient % divisor;
  if ((mode === 'up' && remainder !== 0n) || (mode === 'nearest' && remainder * 2n >= divisor)) rounded += 1n;
  if (rounded === 0n) return number(value < 0 ? -0 : 0);
  return number(Number(`${value < 0 ? '-' : ''}${rounded}e${-digits}`));
}

export const everydayNumericFunctions: [string, EagerFormulaFunction][] = [
  ['ROUND', numericFunction('ROUND', 2, ([value, digits]) => roundDecimal(value, digits, 'nearest'))],
  ['ROUNDUP', numericFunction('ROUNDUP', 2, ([value, digits]) => roundDecimal(value, digits, 'up'))],
  ['ROUNDDOWN', numericFunction('ROUNDDOWN', 2, ([value, digits]) => roundDecimal(value, digits, 'down'))],
  ['INT', numericFunction('INT', 1, ([value]) => number(Math.floor(value)))],
  ['MOD', numericFunction('MOD', 2, ([value, divisor]) => {
    if (divisor === 0) return diagnosticError('#DIV/0!', 'MOD divisor cannot be zero.');
    const remainder = value % divisor;
    return number(remainder !== 0 && (remainder < 0) !== (divisor < 0) ? remainder + divisor : remainder);
  })],
  ['POWER', numericFunction('POWER', 2, ([base, exponent]) => {
    if (base === 0 && exponent < 0) return diagnosticError('#DIV/0!', 'Zero cannot be raised to a negative power.');
    return number(base ** exponent);
  })],
];
