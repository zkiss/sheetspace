import type { FormulaErrorCode, FormulaExpression, FunctionFormula } from '@workbook/formula/syntax';
import {
  diagnosticError,
  formulaDiagnostic,
  type FormulaRangeValue,
  type FormulaScalarValue,
  type FormulaValue,
} from '@calculation/formulaValue';

export type FormulaFunctionArgumentKind = 'scalar' | 'collection' | 'reference';

export type FormulaFunctionArity = {
  min: number;
  max?: number;
};

type FormulaFunctionDefinitionBase = {
  arity: FormulaFunctionArity;
  argumentKind: (index: number) => FormulaFunctionArgumentKind;
  resolveScalarSyntax?: boolean;
  validateArguments?: (arguments_: readonly FormulaExpression[]) => { error: FormulaErrorCode; message: string } | undefined;
};

export type FormulaReferenceArgument = {
  values: Iterable<FormulaScalarValue>;
  rowCount: number;
  columnCount: number;
};

export type FormulaReferenceArgumentResult =
  | { ok: true; value: FormulaReferenceArgument }
  | { ok: false; error: FormulaErrorCode; message?: string };

export type EagerFormulaFunction = FormulaFunctionDefinitionBase & {
  evaluation: 'eager';
  invoke: (arguments_: readonly FormulaValue[]) => FormulaScalarValue;
};

export type LazyFormulaFunctionContext = {
  evaluateArgument: (
    expression: FormulaExpression,
    kind: FormulaFunctionArgumentKind,
  ) => FormulaValue;
  evaluateCollectionArgument: (expression: FormulaExpression) => FormulaValue;
  evaluateReferenceArgument: (expression: FormulaExpression) => FormulaReferenceArgumentResult;
};

export type LazyFormulaFunction = FormulaFunctionDefinitionBase & {
  evaluation: 'lazy';
  invoke: (
    arguments_: readonly FormulaExpression[],
    context: LazyFormulaFunctionContext,
  ) => FormulaScalarValue;
};

export type FormulaFunctionDefinition = EagerFormulaFunction | LazyFormulaFunction;
export type FormulaFunctionRegistry = ReadonlyMap<string, FormulaFunctionDefinition>;

export type FormulaFunctionEvaluationContext = {
  evaluateExpression: (expression: FormulaExpression) => FormulaValue;
  evaluateReferenceArgument?: (expression: FormulaExpression) => FormulaReferenceArgumentResult;
  resolveSyntax?: (expression: FormulaExpression) => FormulaExpression;
};

export function evaluateFunctionCall(
  expression: FunctionFormula,
  context: FormulaFunctionEvaluationContext,
  registry: FormulaFunctionRegistry,
): FormulaScalarValue {
  const definition = registry.get(expression.functionName.toUpperCase());
  if (!definition) {
    return diagnosticError('#NAME!', `Unknown function ${expression.functionName}.`);
  }
  if (!acceptsArity(definition.arity, expression.arguments.length)) {
    const expected = definition.arity.max === definition.arity.min ? `${definition.arity.min}` : `${definition.arity.min} to ${definition.arity.max ?? 'unlimited'}`;
    return diagnosticError('#VALUE!', `${expression.functionName} expected ${expected} arguments, got ${expression.arguments.length}.`);
  }

  const syntaxArguments = expression.arguments.map((argument, index) => (definition.argumentKind(index) === 'reference' || (definition.resolveScalarSyntax && definition.argumentKind(index) === 'scalar')) && context.resolveSyntax ? context.resolveSyntax(argument) : argument);
  for (let index = 0; index < expression.arguments.length; index += 1) {
    const kind = definition.argumentKind(index);
    if (kind === 'scalar' && isSyntacticRange(syntaxArguments[index], definition.resolveScalarSyntax)) {
      return diagnosticError('#VALUE!', `${expression.functionName} argument ${index + 1} expected a scalar, got a range.`);
    }
    if (kind === 'reference' && !isSyntacticReference(syntaxArguments[index])) {
      return diagnosticError('#VALUE!', `${expression.functionName} argument ${index + 1} expected a reference.`);
    }
  }
  const validationError = definition.validateArguments?.(syntaxArguments);
  if (validationError) {
    return diagnosticError(validationError.error, validationError.message);
  }

  const invocationContext: LazyFormulaFunctionContext = {
    evaluateArgument: (argument, kind) => evaluateArgument(argument, kind, context),
    evaluateCollectionArgument: (argument) => context.evaluateExpression(argument),
    evaluateReferenceArgument: context.evaluateReferenceArgument
      ?? (() => ({ ok: false, error: '#VALUE!' })),
  };
  if (definition.evaluation === 'lazy') {
    return definition.invoke(expression.arguments, invocationContext);
  }

  const values: FormulaValue[] = [];
  const failures: FormulaScalarValue[] = [];
  for (let index = 0; index < expression.arguments.length; index += 1) {
    const value = invocationContext.evaluateArgument(
      expression.arguments[index],
      definition.argumentKind(index),
    );
    if (value.kind === 'error') {
      failures.push(value);
    }
    values.push(value);
  }
  if (failures.length === 1) return failures[0];
  if (failures.length > 1) {
    const first = failures[0];
    if (first.kind === 'error') {
      return diagnosticError(first.error, `${expression.functionName} has multiple failing arguments.`, failures.map((failure) => formulaDiagnostic(failure) ?? { message: failure.kind === 'error' ? failure.error : 'Invalid argument.', causes: [] }));
    }
  }
  return definition.invoke(values);
}

function acceptsArity(arity: FormulaFunctionArity, argumentCount: number): boolean {
  return argumentCount >= arity.min && (arity.max === undefined || argumentCount <= arity.max);
}

function isSyntacticRange(expression: FormulaExpression, includeRowRanges = false): boolean {
  return expression.kind === 'range'
    || (expression.kind === 'canonical' && expression.range !== undefined)
    || (includeRowRanges && expression.kind === 'row-reference' && expression.endpoints.length > 1)
    || (expression.kind === 'group' && isSyntacticRange(expression.expression, includeRowRanges));
}

function isSyntacticReference(expression: FormulaExpression): boolean {
  return expression.kind === 'cell'
    || expression.kind === 'range'
    || expression.kind === 'canonical'
    || expression.kind === 'row-reference'
    || (expression.kind === 'group' && isSyntacticReference(expression.expression));
}

function evaluateArgument(
  expression: FormulaExpression,
  kind: FormulaFunctionArgumentKind,
  context: FormulaFunctionEvaluationContext,
): FormulaValue {
  if (kind === 'reference') {
    return diagnosticError('#VALUE!', 'A reference argument cannot be evaluated as a scalar.');
  }
  const value = context.evaluateExpression(expression);
  if (value.kind === 'error') {
    return value;
  }
  if (kind === 'scalar') {
    return value.kind === 'range' ? diagnosticError('#VALUE!', 'Expected a scalar, got a range.') : value;
  }
  if (value.kind !== 'range') {
    return value;
  }

  const values: FormulaScalarValue[] = [];
  const failures: FormulaScalarValue[] = [];
  for (const item of value.values) {
    if (item.kind === 'error') {
      failures.push(item);
    }
    values.push(item);
  }
  if (failures.length === 1) return failures[0];
  if (failures.length > 1) {
    const first = failures[0];
    if (first.kind === 'error') {
      return diagnosticError(first.error, 'Multiple cells in the range failed.', failures.map((failure) => formulaDiagnostic(failure) ?? { message: failure.kind === 'error' ? failure.error : 'Invalid value.', causes: [] }));
    }
  }
  const materialized: FormulaRangeValue = { ...value, values };
  return materialized;
}
