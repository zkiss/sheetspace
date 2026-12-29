import type { CustomFunction, Workbook } from '../core/model';
import { analyzeStoredFormula } from './storedFormulaAnalysis';
import { requireStoredFormula } from './storedFormula';
import { parseFormulaSyntax, type FormulaDiagnostic } from './syntax';

/** Function storage accepts arbitrary strings; malformed storage syntax is not a trusted formula. */
export function storedFunctionBody(body: string) {
  if (!body.startsWith('=')) return undefined;
  try { return requireStoredFormula(body); } catch { return undefined; }
}

/** A saved function is evaluated from its global, stored body, never from a caller's sheet. */
export function analyzeFunctionBody(definition: CustomFunction, workbook: Workbook) {
  const parameters = definition.parameters.map((parameter) => parameter.name);
  const content = storedFunctionBody(definition.body);
  if (!content) {
    const syntax = parseFormulaSyntax(definition.body, { parameters });
    const diagnostics: FormulaDiagnostic[] = [{ kind: 'syntax', code: '#PARSE!', sourceSpan: { start: 0, end: definition.body.length } }];
    return { syntax, diagnostics, bound: undefined };
  }
  const bound = analyzeStoredFormula(content, workbook, '', parameters);
  if (bound.references.some(({ lexeme }) => !lexeme.qualifier)) {
    // Even a directly supplied stored string cannot acquire caller-relative meaning.
    return { syntax: bound.syntax, diagnostics: bound.diagnostics, bound: { ...bound, result: { kind: 'error' as const, raw: definition.body, error: '#REF!' as const } } };
  }
  return { syntax: bound.syntax, diagnostics: bound.diagnostics, bound };
}
