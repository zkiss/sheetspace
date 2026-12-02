import { builtInFormulaFunctions } from './formulaBuiltins';
import type { CustomFunction } from '@workbook/core/model';

export type HelpParameter = {
  name: string;
  description: string;
  optional?: boolean;
  type?: string;
};

export type FunctionHelp = {
  name: string;
  description: string;
  parameters: readonly HelpParameter[];
  /** The parameters from this index onward repeat as a group. */
  repeatFrom?: number;
};

const parameter = (name: string, description: string, optional = false): HelpParameter =>
  optional ? { name, description, optional } : { name, description };
const scalar = 'A scalar value or cell; ranges are not accepted.';
const number = 'A number or cell containing a number; ranges are not accepted.';
const collection = 'A value, cell, or range. Errors propagate.';
const text = 'Text or a cell containing text; ranges are not accepted.';
const count = 'A nonnegative integer or cell containing one.';
const criterion = 'A scalar criterion: a number, boolean, blank, or text with an optional comparison operator (=, <>, <, <=, >, >=). Text operands such as 1 and TRUE are parsed as numbers and booleans; enclose the operand in double quotes to force text (in a formula, """1""" matches text 1). The text criteria "=" and "<>" match blank and nonblank cells respectively. Comparisons are type-sensitive; wildcards are not supported.';
const reference = 'A cell or rectangular range reference, not a computed value.';
const p = parameter;

const catalog: Record<string, Omit<FunctionHelp, 'name'>> = {
  SUM: { description: 'Adds numbers, ignoring blanks, text, and booleans. SUM() returns 0.', parameters: [p('value', collection, true)], repeatFrom: 0 },
  AVERAGE: { description: 'Averages numbers, ignoring blanks, text, and booleans. No numbers gives #DIV/0!.', parameters: [p('value', collection)], repeatFrom: 0 },
  MIN: { description: 'Returns the smallest number, ignoring nonnumbers. No numbers gives #VALUE!.', parameters: [p('value', collection)], repeatFrom: 0 },
  MAX: { description: 'Returns the largest number, ignoring nonnumbers. No numbers gives #VALUE!.', parameters: [p('value', collection)], repeatFrom: 0 },
  COUNT: { description: 'Counts numbers, ignoring blanks, text, and booleans.', parameters: [p('value', collection)], repeatFrom: 0 },
  COUNTA: { description: 'Counts nonblank values, including text and booleans.', parameters: [p('value', collection)], repeatFrom: 0 },
  ABS: { description: 'Returns the absolute value.', parameters: [p('number', number)] },
  SQRT: { description: 'Returns the square root; negative numbers give #VALUE!.', parameters: [p('number', number)] },
  ROUND: { description: 'Rounds to the nearest digit, with halves away from zero. ROUND(-1.5, 0) returns -2.', parameters: [p('number', number), p('digits', 'An integer; negative digits round to the left of the decimal point.')] },
  ROUNDUP: { description: 'Rounds away from zero to the specified digit.', parameters: [p('number', number), p('digits', 'An integer; negative digits round to the left of the decimal point.')] },
  ROUNDDOWN: { description: 'Rounds toward zero to the specified digit.', parameters: [p('number', number), p('digits', 'An integer; negative digits round to the left of the decimal point.')] },
  INT: { description: 'Rounds down to an integer. INT(-1.2) returns -2.', parameters: [p('number', number)] },
  MOD: { description: 'Returns the remainder with the sign of the divisor. A zero divisor gives #DIV/0!.', parameters: [p('number', number), p('divisor', number)] },
  POWER: { description: 'Raises a number to a power. Zero to a negative power gives #DIV/0!; nonfinite results give #VALUE!.', parameters: [p('base', number), p('exponent', number)] },
  CONCAT: { description: 'Joins displayed values in order, including values in ranges. CONCAT() returns empty text.', parameters: [p('value', collection, true)], repeatFrom: 0 },
  LEN: { description: 'Counts Unicode code points in text.', parameters: [p('text', text)] },
  LEFT: { description: 'Returns characters from the start of text.', parameters: [p('text', text), p('count', count)] },
  RIGHT: { description: 'Returns characters from the end of text.', parameters: [p('text', text), p('count', count)] },
  MID: { description: 'Returns characters starting at a 1-based position.', parameters: [p('text', text), p('start', 'A positive integer, starting at 1.'), p('count', count)] },
  TRIM: { description: 'Removes leading and trailing ASCII spaces and collapses repeated ASCII spaces inside text.', parameters: [p('text', text)] },
  UPPER: { description: 'Converts text to uppercase.', parameters: [p('text', text)] },
  LOWER: { description: 'Converts text to lowercase.', parameters: [p('text', text)] },
  IF: { description: 'Returns the selected scalar branch. Only the selected branch is evaluated; the condition must be boolean.', parameters: [p('condition', 'A boolean or cell containing a boolean.'), p('if_true', scalar), p('if_false', scalar)] },
  AND: { description: 'Returns FALSE on the first FALSE, otherwise TRUE. Blanks are ignored; other nonbooleans or no booleans give #VALUE!. Stops at the first decisive value or error.', parameters: [p('value', 'A value, cell, or range. Errors propagate only if reached before a decisive value.')], repeatFrom: 0 },
  OR: { description: 'Returns TRUE on the first TRUE, otherwise FALSE. Blanks are ignored; other nonbooleans or no booleans give #VALUE!. Stops at the first decisive value or error.', parameters: [p('value', 'A value, cell, or range. Errors propagate only if reached before a decisive value.')], repeatFrom: 0 },
  NOT: { description: 'Inverts a boolean; other types give #VALUE!.', parameters: [p('value', 'A boolean or cell containing a boolean.')] },
  IFERROR: { description: 'Returns the fallback only if value is an error other than #CYCLE!; otherwise returns value. The fallback is evaluated lazily.', parameters: [p('value', scalar), p('fallback', scalar)] },
  ISERROR: { description: 'Returns TRUE for an error except #CYCLE!, which propagates.', parameters: [p('value', scalar)] },
  ISNUMBER: { description: 'Returns TRUE for a number. #CYCLE! propagates; other errors return FALSE.', parameters: [p('value', scalar)] },
  ISTEXT: { description: 'Returns TRUE for text. #CYCLE! propagates; other errors return FALSE.', parameters: [p('value', scalar)] },
  ISLOGICAL: { description: 'Returns TRUE for a boolean. #CYCLE! propagates; other errors return FALSE.', parameters: [p('value', scalar)] },
  ISBLANK: { description: 'Returns TRUE for a blank. #CYCLE! propagates; other errors return FALSE.', parameters: [p('value', scalar)] },
  COUNTIF: { description: 'Counts cells matching a criterion. Errors in the criteria range propagate.', parameters: [p('criteria_range', reference), p('criterion', criterion)] },
  SUMIF: { description: 'Sums numeric matching cells, ignoring nonnumbers. Criteria and sum references must have the same shape. Errors in criteria cells and matched sum cells propagate.', parameters: [p('criteria_range', reference), p('criterion', criterion), p('sum_range', `${reference} Defaults to criteria_range.`, true)] },
};

export function lookupFunctionHelp(name: string, customFunctions: readonly CustomFunction[] = []): FunctionHelp | undefined {
  const key = name.toUpperCase();
  const builtin = builtInFormulaFunctions.has(key) ? catalog[key] : undefined;
  if (builtin) return { name: key, ...builtin };
  const custom = customFunctions.find((item) => item.name.toUpperCase() === key);
  if (!custom) return undefined;
  return {
    name: custom.name,
    description: 'No description available.',
    parameters: custom.parameters.map((item) => ({ name: item.name, type: item.type, description: 'No description available.' })),
  };
}

export function helpParameterAt(help: FunctionHelp, argumentIndex: number): HelpParameter | undefined {
  if (!Number.isInteger(argumentIndex) || argumentIndex < 0) return undefined;
  if (argumentIndex < help.parameters.length) return help.parameters[argumentIndex];
  if (help.repeatFrom === undefined || help.repeatFrom >= help.parameters.length) return undefined;
  return help.parameters[help.repeatFrom + (argumentIndex - help.repeatFrom) % (help.parameters.length - help.repeatFrom)];
}
