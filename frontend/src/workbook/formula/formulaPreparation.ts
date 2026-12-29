import type { SheetDocument, Workbook } from '../core/model';
import { namedColumns } from '../core/columnNames';
import { parseFormulaSyntax, type FormulaReferenceLexeme, type FormulaSourceSpan } from './syntax';
import { requireStoredFormula } from './storedFormula';
import type { StoredFormulaContent } from '../core/storedFormulaContent';
import { escapeFormulaText, opaqueFormulaText } from './opaqueFormulaText';
import { formatCanonicalFormulaEndpoint } from './reference';
import { projectStoredFormula } from './storedFormulaProjection';

type Replacement = FormulaSourceSpan & { text: string };

/** Reparse raw fragments on every explicit commit; retain unchanged canonical tokens. */
export function prepareFormulaEdit(text: string, original: StoredFormulaContent, workbook: Workbook, currentSheetId?: string): StoredFormulaContent {
  const projected = projectStoredFormula(original, workbook, currentSheetId);
  let prefix = 0;
  while (prefix < text.length && prefix < projected.text.length && text[prefix] === projected.text[prefix]) prefix++;
  let suffix = 0;
  while (suffix < text.length - prefix && suffix < projected.text.length - prefix
    && text[text.length - suffix - 1] === projected.text[projected.text.length - suffix - 1]) suffix++;
  const delta = text.length - projected.text.length;
  const retained = projected.references.flatMap(({ sourceSpan, displaySpan }): Replacement[] => {
    const start = displaySpan.end <= prefix ? displaySpan.start : displaySpan.start >= projected.text.length - suffix ? displaySpan.start + delta : -1;
    return start < 0 ? [] : [{ start, end: start + displaySpan.end - displaySpan.start, text: original.slice(sourceSpan.start, sourceSpan.end) }];
  });
  return prepare(text, workbook, currentSheetId, retained);
}

/** Literal internal-looking input has no authority to supply stored identities. */
export function prepareUserFormula(text: string, workbook: Workbook, currentSheetId?: string): StoredFormulaContent {
  return prepare(text, workbook, currentSheetId, []);
}

/** Global functions have no implicit caller sheet. Only qualified workbook references can bind. */
export function prepareFunctionBody(text: string, workbook: Workbook, parameters: readonly string[]): StoredFormulaContent {
  return prepare(text, workbook, undefined, brokenReferences(text).map((span) => ({ ...span, text: escapeFormulaText('#REF!') })), false, parameters);
}

export function prepareFunctionBodyEdit(text: string, original: string, workbook: Workbook, parameters: readonly string[], previousParameters: readonly string[]): StoredFormulaContent {
  const projection = projectStoredFormula(original, workbook, '', previousParameters);
  if (text === projection.text && JSON.stringify(parameters) === JSON.stringify(previousParameters)) return requireStoredFormula(original);
  const oldSpans = [...projection.references, ...opaqueFormulaText(original).map((sourceSpan) => ({
    sourceSpan, displaySpan: projection.displaySpan(sourceSpan),
  }))];
  const occurrences = new Map<string, Replacement[]>();
  for (const { sourceSpan, displaySpan } of oldSpans.sort((a, b) => a.displaySpan.start - b.displaySpan.start)) {
    const spelling = projection.text.slice(displaySpan.start, displaySpan.end);
    const entries = occurrences.get(spelling) ?? [];
    entries.push({ ...displaySpan, text: original.slice(sourceSpan.start, sourceSpan.end) });
    occurrences.set(spelling, entries);
  }
  const syntax = parseFormulaSyntax(text, { referenceMode: 'user', parameters, isNamedColumn: () => true });
  const retained: Replacement[] = [];
  const cursors = new Map<string, number>();
  for (const { sourceSpan } of syntax.referenceLexemes) {
    const spelling = text.slice(sourceSpan.start, sourceSpan.end);
    const cursor = cursors.get(spelling) ?? 0;
    const match = occurrences.get(spelling)?.[cursor];
    cursors.set(spelling, cursor + 1);
    if (match) retained.push({ ...sourceSpan, text: match.text });
  }
  // Broken projected references are not normal reference lexemes. Preserve their identity
  // when they are unchanged, rather than trying to resolve the name of a replacement sheet.
  const broken = occurrences.get('#REF!') ?? [];
  retained.push(...brokenReferences(text).map((span, index) => ({ ...span, text: broken[index]?.text ?? escapeFormulaText('#REF!') })));
  return prepare(text, workbook, undefined, retained, false, parameters);
}

function brokenReferences(text: string): FormulaSourceSpan[] {
  const spans: FormulaSourceSpan[] = [];
  let quote: string | undefined;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quote) {
      if (character === quote) {
        if (text[index + 1] === quote) index++;
        else quote = undefined;
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (text.startsWith('#REF!', index)) {
      spans.push({ start: index, end: index + 5 });
      index += 4;
    }
  }
  return spans;
}

/** A model declaration supplies the row recipe even before its first output row exists. */
export function prepareModelFormulaContent(text: string, workbook: Workbook, currentSheetId: string): StoredFormulaContent {
  return prepare(text, workbook, currentSheetId, [], true);
}

function prepare(text: string, workbook: Workbook, currentSheetId: string | undefined, retained: Replacement[], modelTemplate = false, parameters?: readonly string[]): StoredFormulaContent {
  const sheetFor = (qualifier?: string) => qualifier === undefined
    ? currentSheetId === undefined ? undefined : workbook.documents[currentSheetId]
    : Object.values(workbook.documents).find((sheet) => sheet.name === qualifier);
  const propertiesFor = (sheet?: SheetDocument) => sheet ? namedColumns(workbook, sheet) : [];
  const retainedByStart = new Map<number, Replacement>();
  for (const span of retained) {
    retainedByStart.set(span.start, span);
  }
  const retainedInOrder = [...retained].sort((a, b) => a.start - b.start);
  const containsRetained = (span: FormulaSourceSpan) => {
    let low = 0, high = retainedInOrder.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (retainedInOrder[middle].start <= span.start) low = middle + 1;
      else high = middle;
    }
    return low > 0 && retainedInOrder[low - 1].end >= span.end;
  };
  const syntax = parseFormulaSyntax(text, { referenceMode: 'user', parameters, isNamedColumn: (qualifier, name, span) => {
    return containsRetained(span) || propertiesFor(sheetFor(qualifier)).some((property) => property.name === name);
  } });
  const replacements: Replacement[] = [];
  const parameterStarts = new Set(syntax.tokens.filter((token) => token.kind === 'text' && text[token.sourceSpan.start] === '@').map((token) => token.sourceSpan.start));
  for (const lexeme of syntax.referenceLexemes) {
    const retainedSpan = retainedByStart.get(lexeme.sourceSpan.start);
    if (retainedSpan && retainedSpan.end === lexeme.sourceSpan.end) { replacements.push(retainedSpan); continue; }
    const sheet = sheetFor(lexeme.qualifier?.value);
    const endpoints = lexeme.endpoints.map((endpoint) => bindEndpoint(endpoint, sheet, workbook, modelTemplate));
    if (sheet && endpoints.every((endpoint) => endpoint !== undefined)) {
      replacements.push({ ...lexeme.sourceSpan, text: `@${lexeme.qualifier ? `${sheet.id}!` : ''}${endpoints.join(':')}` });
    } else {
      replacements.push({ ...lexeme.sourceSpan, text: escapeFormulaText(text.slice(lexeme.sourceSpan.start, lexeme.sourceSpan.end)) });
    }
  }
  if (parameters !== undefined) replacements.push(...retained.filter((span) => text.slice(span.start, span.end) === '#REF!'
    && !replacements.some((reference) => reference.start < span.end && span.start < reference.end)));
  replacements.sort((a, b) => a.start - b.start);
  let quoted = false, replacementIndex = 0;
  const escapes: Replacement[] = [];
  for (let index = 0; index < text.length; index++) {
    const bound = replacements[replacementIndex];
    if (bound?.start === index) { index = bound.end - 1; replacementIndex++; continue; }
    if (text[index] === '"') {
      if (quoted && text[index + 1] === '"') index++;
      else quoted = !quoted;
    } else if (!quoted && !parameterStarts.has(index) && (text[index] === '@' || text.startsWith('~{', index))) {
      escapes.push({ start: index, end: index + 1, text: escapeFormulaText(text[index]) });
    }
  }
  const all = [...replacements, ...escapes].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const span of all) {
    parts.push(text.slice(cursor, span.start), span.text); cursor = span.end;
  }
  parts.push(text.slice(cursor));
  return requireStoredFormula(parts.join(''));
}

function bindEndpoint(endpoint: FormulaReferenceLexeme['endpoints'][number], sheet: SheetDocument | undefined, workbook: Workbook, modelTemplate: boolean): string | undefined {
  if (!sheet || endpoint.kind !== 'a1' && endpoint.kind !== 'named') return undefined;
  if (!endpoint.open && endpoint.rowMode !== 'positional' && (endpoint.kind === 'a1' ? endpoint.value.rowIndex : endpoint.value.row - 1) >= 2147483647) return undefined;
  const property = endpoint.kind === 'named' ? namedColumns(workbook, sheet).find((property) => property.name === (endpoint.value as { propertyName: string }).propertyName) : undefined;
  const columnId = endpoint.kind === 'a1' ? sheet.content.columns[endpoint.value.columnIndex] : property?.columnId;
  if (endpoint.kind === 'a1' && namedColumns(workbook, sheet).some((item) => item.columnId === columnId)) return undefined;
  const rowIndex = endpoint.kind === 'a1' ? endpoint.value.rowIndex : endpoint.value.row - 1;
  if (columnId && sheet.content.columns.includes(columnId) && (endpoint.open || endpoint.rowMode === 'positional')) return formatCanonicalFormulaEndpoint({ columnId, rowIndex }, endpoint.anchors, property?.id, endpoint.open);
  const rowId = sheet.content.rows[rowIndex] ?? (modelTemplate ? 'unavailable-model-row' : undefined);
  if (!columnId || !rowId || !sheet.content.columns.includes(columnId)) return undefined;
  return formatCanonicalFormulaEndpoint({ columnId, rowId }, endpoint.anchors, property?.id, endpoint.open);
}
