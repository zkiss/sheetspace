import type { ModelColumnType, Workbook } from '@workbook/core/model';
import { calculationProjection } from '@workbook/read/calculationProjection';
import { analyzeStoredFormula } from '@workbook/formula/storedFormulaAnalysis';
import { FormulaEvaluator } from './formulaEvaluator';
import { builtInFormulaFunctions } from './formulaBuiltins';
import { classifyCellValue, matchesModelColumnType } from './formulaValue';
import { diagnosticError } from './formulaValue';
import { buildFormulaDependencyGraph, storedFormulaParser } from './formulaDependencies';
import { cycleAffectedFormulaNodes } from './formulaCycles';

function recordFormulaEvaluator(workbook: Workbook): FormulaEvaluator {
  const projection = calculationProjection(workbook);
  const graph = buildFormulaDependencyGraph(projection, storedFormulaParser(workbook));
  const cycles = new Map([...cycleAffectedFormulaNodes(graph)].map((node) => [node, diagnosticError('#CYCLE!', 'Structural dependency on a cycle.')]));
  return new FormulaEvaluator(projection, cycles, undefined, builtInFormulaFunctions,
    (formula, currentSheetId) => analyzeStoredFormula(formula, workbook, currentSheetId).result);
}

/** One committed snapshot per validation pass; literals do not need a formula graph. */
export function createRecordValueValidator(workbook: Workbook, sheetId: string) {
  let evaluator: FormulaEvaluator | undefined;
  return (content: string, type: ModelColumnType): boolean => {
    try {
      const value = content.startsWith('=')
        ? (evaluator ??= recordFormulaEvaluator(workbook)).evaluateExpressionContent(content, sheetId)
        : classifyCellValue(content);
      return value.kind !== 'error' && matchesModelColumnType(value, type);
    } catch {
      evaluator = undefined;
      return false;
    }
  };
}
