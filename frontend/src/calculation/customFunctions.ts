import { builtInFormulaFunctions } from './formulaBuiltins';
import { canonicalFunctions, type CustomFunction, type Workbook } from '@workbook/core/model';
import { prepareFunctionBody, prepareFunctionBodyEdit } from '@workbook/formula/formulaPreparation';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { storedFunctionBody } from '@workbook/formula/functionBodyAnalysis';

export type CustomFunctionDeclarationError =
  | 'invalid-name'
  | 'duplicate-name'
  | 'built-in-name'
  | 'invalid-parameter-name'
  | 'duplicate-parameter-name'
  | 'invalid-parameter-type';

const identifier = /^[A-Za-z][A-Za-z0-9_]*$/;
const parameterTypes = new Set(['int', 'float', 'string', 'boolean']);

export function displayFunctionBody(definition: CustomFunction, workbook?: Workbook): string {
  const content = storedFunctionBody(definition.body);
  return workbook && content
    ? projectStoredFormula(content, workbook, '', definition.parameters.map((parameter) => parameter.name)).text
    : definition.body;
}

/** Validates the declaration independently of its editable formula body. */
export function validateCustomFunction(
  definition: CustomFunction,
  existing: readonly CustomFunction[],
  previousName?: string,
): CustomFunctionDeclarationError | undefined {
  const name = definition.name.toUpperCase();
  if (!identifier.test(definition.name) || name === 'TRUE' || name === 'FALSE') return 'invalid-name';
  if (builtInFormulaFunctions.has(name)) return 'built-in-name';
  if (existing.some((item) => item.name.toUpperCase() === name && item.name.toUpperCase() !== previousName?.toUpperCase())) return 'duplicate-name';
  const names = new Set<string>();
  for (const parameter of definition.parameters) {
    const normalized = parameter.name.toUpperCase();
    if (!identifier.test(parameter.name) || normalized === 'TRUE' || normalized === 'FALSE') return 'invalid-parameter-name';
    if (names.has(normalized)) return 'duplicate-parameter-name';
    if (!parameterTypes.has(parameter.type)) return 'invalid-parameter-type';
    names.add(normalized);
  }
  return undefined;
}

export function setCustomFunction(
  workbook: Workbook,
  definition: CustomFunction,
  previousName?: string,
): { ok: true; workbook: Workbook } | { ok: false; error: CustomFunctionDeclarationError } {
  const functions = workbook.functions ?? [];
  const error = validateCustomFunction(definition, functions, previousName);
  if (error) return { ok: false, error };
  const previous = functions.find((item) => item.name.toUpperCase() === previousName?.toUpperCase());
  const parameters = definition.parameters.map((parameter) => parameter.name);
  const previousParameters = previous?.parameters.map((parameter) => parameter.name) ?? [];
  const priorBody = previous && storedFunctionBody(previous.body);
  const body = !definition.body.startsWith('=') ? definition.body
    : priorBody ? prepareFunctionBodyEdit(definition.body, priorBody, workbook, parameters, previousParameters)
      : prepareFunctionBody(definition.body, workbook, parameters);
  const updated = { name: definition.name, parameters: definition.parameters, body };
  return { ok: true, workbook: { ...workbook, functions: canonicalFunctions(previous ? functions.map((item) => item === previous ? updated : item) : [...functions, updated]) } };
}

export function deleteCustomFunction(workbook: Workbook, name: string): Workbook {
  return { ...workbook, functions: (workbook.functions ?? []).filter((item) => item.name.toUpperCase() !== name.toUpperCase()) };
}
