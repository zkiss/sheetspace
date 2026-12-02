import { helpParameterAt, lookupFunctionHelp, type FunctionHelp, type HelpParameter } from '@calculation/formulaHelp';
import type { CustomFunction } from '@workbook/core/model';
import { skipFormulaTextLiteral } from '@workbook/formula/syntaxTokens';

export type FormulaCallContext = {
  help: FunctionHelp;
  argumentIndex: number;
  parameter: HelpParameter | undefined;
};

type Frame = { name?: string; argumentIndex: number };

/** Finds the enclosing call from the draft prefix, even when the formula is incomplete. */
export function formulaCallContext(raw: string, caret: number, customFunctions: readonly CustomFunction[] = []): FormulaCallContext | undefined {
  if (!raw.startsWith('=') || caret < 1) return undefined;
  const end = Math.min(raw.length, caret);
  const stack: Frame[] = [];
  let operand = true;
  let index = 1;
  while (index < end) {
    const char = raw[index]!;
    if (/\s/.test(char)) { index++; continue; }
    if (char === '"') {
      index = Math.min(end, skipFormulaTextLiteral(raw, index));
      operand = false;
      continue;
    }
    if (char === '@') {
      index = skipReference(raw, index + 1, end);
      operand = false;
      continue;
    }
    if (/[A-Za-z]/.test(char)) {
      const start = index;
      while (index < end && /[A-Za-z0-9_]/.test(raw[index]!)) index++;
      const name = raw.slice(start, index);
      let next = index;
      while (next < end && /\s/.test(raw[next]!)) next++;
      if (operand && raw[next] === '(' && next < end && !/^(TRUE|FALSE)$/i.test(name)) {
        stack.push({ name, argumentIndex: 0 });
        index = next + 1;
        operand = true;
      } else operand = false;
      continue;
    }
    if (char === '(') { stack.push({ argumentIndex: 0 }); operand = true; }
    else if (char === ')') { stack.pop(); operand = false; }
    else if (char === ',') {
      const frame = stack[stack.length - 1];
      if (frame) frame.argumentIndex++;
      operand = true;
    } else if (/[+\-*/=<>]/.test(char)) operand = true;
    else operand = false;
    index++;
  }
  const frame = [...stack].reverse().find((item) => item.name !== undefined);
  if (!frame?.name) return undefined;
  const help = lookupFunctionHelp(frame.name, customFunctions);
  return help ? { help, argumentIndex: frame.argumentIndex, parameter: helpParameterAt(help, frame.argumentIndex) } : undefined;
}

function skipReference(raw: string, start: number, end: number): number {
  let index = start;
  let quoted = false;
  let bracket = false;
  while (index < end) {
    const char = raw[index]!;
    if (char === "'") {
      if (quoted && raw[index + 1] === "'" && index + 1 < end) { index += 2; continue; }
      quoted = !quoted;
    } else if (!quoted && char === '[') bracket = true;
    else if (!quoted && char === ']') bracket = false;
    else if (!quoted && !bracket && /[+\-*/=<>(),]/.test(char)) break;
    index++;
  }
  return index;
}
