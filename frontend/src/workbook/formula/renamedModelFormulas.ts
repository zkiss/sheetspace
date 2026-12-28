import { formatPublicColumnReference } from './publicReferenceFormatting';
import type { Workbook } from '../core/model';
import { namedColumns } from '../core/columnNames';
import { columnIndexToLabel, columnLabelToIndex } from '../core/address';
import { formatPropertyReferenceToken, parseUserFormulaSyntax } from './syntax';
import { modelFormulaAssociations } from './modelFormulaAssociation';
import { escapeFormulaText } from './opaqueFormulaText';
import type { ModelFormulaBindings } from '../core/modelFormula';
import type { StoredFormulaContent } from '../core/storedFormulaContent';

export type FormulaNameEdit = { start: number; end: number; text: string };

export function applyFormulaNameEdits(text: string, edits: readonly FormulaNameEdit[]): string {
  return [...edits].sort((a, b) => b.start - a.start).reduce((value, edit) => value.slice(0, edit.start) + edit.text + value.slice(edit.end), text);
}

export function projectOpaqueModelTemplate(content: string, declaration: string, edits: readonly FormulaNameEdit[]): string {
  const associations = modelFormulaAssociations(content, declaration);
  if (!associations) throw new Error('Invalid model formula association');
  const replacements: FormulaNameEdit[] = [];
  for (const association of associations) {
    const span = association.declaration.sourceSpan;
    const matching = edits.filter((edit) => edit.start >= span.start && edit.end <= span.end);
    if (!matching.length || !association.opaque) continue;
    const source = declaration.slice(span.start, span.end);
    const relative = matching.map((edit) => ({ ...edit, start: edit.start - span.start, end: edit.end - span.start }));
    replacements.push({ ...association.opaque, text: escapeFormulaText(applyFormulaNameEdits(source, relative)) });
  }
  return applyFormulaNameEdits(content, replacements);
}

export type ModelFormulaEditPlan = Readonly<Record<string, Readonly<Record<string, { declaration: string; edits: readonly FormulaNameEdit[] }>>>>;

export function projectRenamedModelFormulas(before: Workbook, after: Workbook, receivePlans?: (plans: ModelFormulaEditPlan) => void, bindingsForSheet?: (sheetId: string) => ModelFormulaBindings | undefined): Workbook {
  const plans: Record<string, Record<string, { declaration: string; edits: FormulaNameEdit[] }>> = {};
  const models = Object.fromEntries(Object.entries(after.dataModels ?? {}).map(([id, model]) => {
    const previous = before.dataModels?.[id];
    const token = (workbook: Workbook, sheet: Workbook['documents'][string], columnId: string): string | undefined => {
      const index = sheet.content.columns.indexOf(columnId);
      if (index < 0) return undefined;
      const named = namedColumns(workbook, sheet);
      const own = named.find((item) => item.columnId === columnId);
      return formatPublicColumnReference(index, own?.name, (label) => named.some((item) => item.name === label));
    };
    const resolve = (qualifier: string | undefined, name: string, escaped: boolean, positionalAllowed: boolean) => {
      if (!qualifier) {
        if (escaped) return undefined;
        const property = previous?.columns.find((item) => item.name === name);
        const next = property && model.columns.find((item) => item.id === property.id)?.name;
        return next && formatPropertyReferenceToken(next);
      }
      const sheet = Object.values(before.documents).find((item) => item.name === qualifier);
      const nextSheet = sheet && after.documents[sheet.id];
      if (!sheet || !nextSheet) return undefined;
      const named = namedColumns(before, sheet);
      const target = !escaped && named.find((item) => item.name === name);
      if (target) return namedColumns(after, nextSheet).some((item) => item.columnId === target.columnId && item.id === target.id) ? token(after, nextSheet, target.columnId) : undefined;
      if (!positionalAllowed) return undefined;
      const index = columnLabelToIndex(name);
      if (!index.ok) return undefined;
      const columnId = sheet.content.columns[index.value];
      if (!columnId || named.some((item) => item.columnId === columnId)) return undefined;
      const nextIndex = nextSheet.content.columns.indexOf(columnId);
      if (nextIndex < 0) return undefined;
      return token(after, nextSheet, columnId);
    };
    return [id, { ...model, columns: model.columns.map((property) => {
      if (property.kind !== 'calculated') return property;
      const old = previous?.columns.find((item) => item.id === property.id);
      if (old?.kind !== 'calculated' || old.formula !== property.formula) return property;
      const syntax = parseUserFormulaSyntax(old.formula, () => true);
      const edits = syntax.referenceLexemes.flatMap((lexeme) => lexeme.endpoints.flatMap((endpoint, endpointIndex) => {
        if (endpoint.kind !== 'named' && endpoint.kind !== 'a1') return [];
        const escaped = endpoint.kind === 'a1';
        const oldName = endpoint.kind === 'named' ? endpoint.value.propertyName : columnIndexToLabel(endpoint.value.columnIndex);
        const rawStart = endpoint.sourceSpan.start;
        const tokenStart = rawStart + (old.formula[rawStart] === '%' ? 1 : 0) + (endpoint.anchors.column ? 1 : 0);
        const quoted = old.formula[tokenStart] === "'";
        const columnEnd = endpoint.payloadSpans.column.end + (quoted && old.formula[endpoint.payloadSpans.column.end] === "'" ? 1 : 0);
        const positionalAllowed = !quoted && (endpointIndex > 0 || endpoint.payloadSpans.row.end > endpoint.payloadSpans.row.start) && /^[A-Za-z]+$/.test(oldName);
        let name: string | undefined;
        let priorToken: string | undefined;
        let hasCanonical = false;
        let invalidCanonical = false;
        for (const consumer of Object.values(before.documents)) {
          if (consumer.modelId !== id) continue;
          const binding = bindingsForSheet?.(consumer.id)?.[property.id] ?? consumer.modelFormulaBindings?.[property.id];
          const association = binding && modelFormulaAssociations(binding.content, old.formula)?.find((item) => item.declaration.sourceSpan.start === lexeme.sourceSpan.start);
          const target = association?.stored?.endpoints[endpointIndex];
          if (!target || !('columnId' in target.value)) continue;
          hasCanonical = true;
          const columnId = target.value.columnId;
          const targetSheetId = association?.stored?.qualifier?.value ?? consumer.id;
          const oldSheet = before.documents[targetSheetId];
          const nextSheet = after.documents[targetSheetId];
          if (!oldSheet || !nextSheet) { invalidCanonical = true; continue; }
          const oldIndex = oldSheet.content.columns.indexOf(columnId);
          const newIndex = nextSheet.content.columns.indexOf(columnId);
          if (oldIndex < 0 || newIndex < 0) { invalidCanonical = true; continue; }
          const oldNamed = namedColumns(before, oldSheet).find((column) => column.columnId === columnId);
          const nextNamed = namedColumns(after, nextSheet).find((column) => column.columnId === columnId);
          const propertyId = 'propertyId' in target.value ? target.value.propertyId : undefined;
          if (propertyId && (oldNamed?.id !== propertyId || nextNamed?.id !== propertyId)) { invalidCanonical = true; continue; }
          if (oldNamed ? (escaped || oldNamed.name !== oldName) : (!positionalAllowed || columnIndexToLabel(oldIndex) !== oldName.toUpperCase())) { invalidCanonical = true; continue; }
          const previousToken = token(before, oldSheet, columnId);
          if (!previousToken || (priorToken && priorToken !== previousToken)) { invalidCanonical = true; continue; }
          priorToken = previousToken;
          const projected = token(after, nextSheet, columnId);
          if (!projected) { invalidCanonical = true; continue; }
          if (name && name !== projected) { invalidCanonical = true; break; }
          name = projected;
        }
        // A canonical endpoint is authority; don't replace it using a same-looking
        // current name if its target has disappeared or no longer matches.
        if (invalidCanonical) name = undefined;
        else if (!hasCanonical) name = resolve(lexeme.qualifier?.value, oldName, escaped, positionalAllowed);
        const existing = old.formula.slice(endpoint.sourceSpan.start, columnEnd);
        const replacement = name && (name.startsWith('%') ? '%' : '') + (endpoint.anchors.column ? '$' : '') + (name.startsWith('%') ? name.slice(1) : name);
        return replacement && replacement !== existing ? [{ start: endpoint.sourceSpan.start, end: columnEnd, text: replacement }] : [];
      }));
      if (!edits.length) return property;
      (plans[id] ??= {})[property.id] = { declaration: old.formula, edits };
      return { ...property, formula: applyFormulaNameEdits(old.formula, edits) };
    }) }];
  }));
  receivePlans?.(plans);
  let documents = after.documents;
  for (const sheet of Object.values(after.documents)) {
    if (!sheet.modelId || !sheet.modelFormulaBindings) continue;
    const bindings = projectRenamedBindings(sheet.modelFormulaBindings, plans[sheet.modelId]);
    if (bindings !== sheet.modelFormulaBindings) documents = { ...documents, [sheet.id]: { ...sheet, modelFormulaBindings: bindings } };
  }
  return { ...after, dataModels: models, documents };
}

export function projectRenamedBindings(bindings: ModelFormulaBindings, plans: ModelFormulaEditPlan[string] | undefined): ModelFormulaBindings {
  if (!plans) return bindings;
  let result = bindings;
  for (const [id, plan] of Object.entries(plans)) {
    const binding = bindings[id];
    if (!binding) continue;
    const content = projectOpaqueModelTemplate(binding.content, plan.declaration, plan.edits) as StoredFormulaContent;
    if (content !== binding.content) result = { ...result, [id]: { ...binding, content } };
  }
  return result;
}
