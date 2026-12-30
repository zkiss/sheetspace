import type { Workbook } from '@workbook/core/model';
import { cellIdentityKey } from '@workbook/core/cellIdentity';
import { deleteRow } from './deleteRow';
import type { ScopedRecordResponse } from './recordReplay';

type Order = { sheetId: string; order: readonly string[] };

export function recordGuards(before: Workbook, sheetId: string, orders: readonly Order[]) {
  const sheet = before.documents[sheetId], model = sheet?.modelId && before.dataModels?.[sheet.modelId];
  if (!sheet || !model) throw new Error('The record is no longer available.');
  const broad = orders.length > 0 || model.columns.some((column) => column.kind === 'calculated')
    || Object.values(before.documents).some((document) => document.sorting?.length);
  const sheets = broad ? Object.values(before.documents) : [sheet];
  const models = broad ? Object.values(before.dataModels ?? {}) : [model];
  return {
    sheets: sheets.map(({ id, revision }) => ({ id, revision })),
    models: models.map(({ id }) => { const revision = before.modelRevisions?.[id]; if (revision === undefined) throw new Error('Missing model revision.'); return { id, revision }; }),
    functions: broad ? (before.functions ?? []).map(({ name }) => { const version = before.functionRevisions?.[name]; if (!version) throw new Error('Missing function revision.'); return { name, version }; }) : [],
    ...(broad ? { membership: before.manifest.revision } : {}),
  };
}

export function applyRecordReceipt(before: Workbook, sheetId: string, rowId: string, orders: readonly Order[], response: ScopedRecordResponse, admission: boolean, values?: Readonly<Record<string, string>>): Workbook {
  if (!response || response.rowId.toLowerCase() !== rowId.toLowerCase() || !Array.isArray(response.cells) || !Array.isArray(response.sheets)) throw new Error('Invalid record response.');
  let result: Workbook;
  const original = before.documents[sheetId];
  if (!original) throw new Error('Invalid record response.');
  if (admission) {
    if (original.content.rows.includes(rowId)) throw new Error('Invalid record response.');
    const cells = { ...original.content.cells };
    const columns = new Set<string>();
    for (const cell of response.cells) {
      if (cell.rowId !== rowId || !original.content.columns.includes(cell.columnId) || !cell.content || columns.has(cell.columnId)) throw new Error('Invalid record response.');
      columns.add(cell.columnId);
      cells[cellIdentityKey(cell)] = cell.content;
    }
    if (values) {
      for (const [property, value] of Object.entries(values)) {
        const column = original.modelColumnBindings?.[property];
        if (!column || (cells[cellIdentityKey({ rowId, columnId: column })] ?? '') !== value) throw new Error('Invalid record response.');
      }
    }
    result = { ...before, documents: { ...before.documents, [sheetId]: { ...original, content: { ...original.content, rows: [...original.content.rows, rowId], cells } } } };
  } else {
    if (response.cells.length) throw new Error('Invalid record response.');
    const deleted = deleteRow(before, sheetId, rowId);
    if (!deleted.ok) throw new Error('Invalid record response.');
    result = deleted.value;
  }
  const changed = new Set([sheetId]);
  for (const { sheetId: id, order } of orders) {
    const sheet = result.documents[id];
    if (!sheet || order.length !== sheet.content.rows.length || new Set(order).size !== order.length || order.some((row) => !sheet.content.rows.includes(row))) throw new Error('Invalid record response.');
    if (order.some((row, index) => row !== sheet.content.rows[index])) changed.add(id);
    result = { ...result, documents: { ...result.documents, [id]: { ...sheet, content: { ...sheet.content, rows: [...order] } } } };
  }
  const ids = response.sheets.map((sheet) => sheet.sheetId);
  if (new Set(ids).size !== ids.length || ids.length !== changed.size || ids.some((id) => !changed.has(id))) throw new Error('Invalid record response.');
  const documents = { ...result.documents };
  for (const { sheetId: id, revision } of response.sheets) {
    if (!Number.isSafeInteger(revision) || revision !== before.documents[id].revision + 1) throw new Error('Invalid record response.');
    documents[id] = { ...documents[id], revision };
  }
  return { ...result, documents };
}
