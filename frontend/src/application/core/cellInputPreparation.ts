import { classifyTemporalInput, decodeTemporalValue, encodeTemporalValue } from '@workbook/core/temporal';
import { decodeCellTextLiteral, encodeCellTextLiteral } from '@workbook/core/cellLiteral';
import type { Workbook } from '@workbook/core/model';
import { prepareFormulaEdit, prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { requireStoredFormula } from '@workbook/formula/storedFormula';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';

export function openCellInput(raw: string, workbook: Workbook, sheetId: string): string {
  const temporal = decodeTemporalValue(raw);
  if (temporal) return temporal.value;
  if (raw.startsWith('=')) return projectStoredFormula(raw, workbook, sheetId).text;
  return classifyTemporalInput(raw).kind !== 'not-temporal' ? encodeCellTextLiteral(raw) : raw;
}

export function prepareCellEdit(text: string, workbook: Workbook, sheetId: string, original?: string):
  | { ok: true; raw: string }
  | { ok: false; message: string } {
  if (decodeCellTextLiteral(text) !== undefined) return { ok: true, raw: text };
  const temporal = classifyTemporalInput(text);
  if (temporal.kind === 'valid') return { ok: true, raw: encodeTemporalValue(temporal.value) };
  if (temporal.kind === 'invalid') return { ok: false, message: 'Enter a valid date (YYYY-MM-DD) or local date and time (YYYY-MM-DD HH:mm). Use double quotes to keep it as text.' };
  return { ok: true, raw: prepareCellInput(text, workbook, sheetId, original) };
}

/** Prepare fresh editor text, never interpreting its spelling as trusted storage. */
export function prepareCellInput(text: string, workbook: Workbook, sheetId: string, original?: string): string {
  if (text.startsWith('=')) return original?.startsWith('=')
    ? prepareFormulaEdit(text, requireStoredFormula(original), workbook, sheetId)
    : prepareUserFormula(text, workbook, sheetId);
  if (needsLiteralEscape(text)) return encodeCellTextLiteral(text);
  return text;
}

function needsLiteralEscape(text: string): boolean {
  return decodeCellTextLiteral(text) !== undefined || text.startsWith('@date:') || text.startsWith('@datetime:');
}

export function prepareExternalPasteInput(raw: string): string | undefined {
  if (!raw) return raw;
  const temporal = classifyTemporalInput(raw);
  if (temporal.kind === 'valid') return encodeTemporalValue(temporal.value);
  if (temporal.kind === 'invalid') return undefined;
  if (raw.startsWith('=') || needsLiteralEscape(raw)) return encodeCellTextLiteral(raw);
  return raw;
}
