import { describe, expect, it } from 'vitest';
import { ClipboardPayloadStore, decodeTsv, encodeTsv } from '@grid/clipboardPayload';
import { cellTargetAt } from '@grid/cellInteraction';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { encodeCellTextLiteral } from '@workbook/core/cellLiteral';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { cellIdentityKey } from '@workbook/core/cellIdentity';

describe('TSV clipboard codec', () => {
  it('round trips blank cells, rows, trailing fields, ragged rows, and scalar values as a rectangular footprint', () => {
    const text = encodeTsv([['left', '', ''], [], ['bottom']]);
    expect(text).toBe('left\t\t\n\t\t\nbottom\t\t');
    expect(decodeTsv(text)).toEqual({ ok: true, value: { rowCount: 3, columnCount: 3, rows: [['left', '', ''], ['', '', ''], ['bottom', '', '']] } });
    expect(decodeTsv('')).toEqual({ ok: true, value: { rowCount: 1, columnCount: 1, rows: [['']] } });
    expect(encodeTsv('scalar')).toBe('scalar');
    expect(decodeTsv('one\ttwo\nthree')).toEqual({ ok: true, value: { rowCount: 2, columnCount: 2, rows: [['one', 'two'], ['three', '']] } });
  });

  it('preserves a trailing empty single-column record rather than a terminal delimiter', () => {
    const text = encodeTsv([['value'], ['']]);
    expect(text).toBe('value\n""');
    expect(decodeTsv(text)).toEqual({ ok: true, value: { rowCount: 2, columnCount: 1, rows: [['value'], ['']] } });
    expect(decodeTsv(encodeTsv([[''], ['']]))).toEqual({ ok: true, value: { rowCount: 2, columnCount: 1, rows: [[''], ['']] } });
  });

  it('handles LF and CRLF records plus quoted tabs, quotes, and embedded newlines', () => {
    const text = encodeTsv([['a\tb', 'a"b'], ['one\ntwo', '']]);
    expect(text).toBe('"a\tb"\t"a""b"\n"one\ntwo"\t');
    expect(decodeTsv('"a\tb"\t"a""b"\r\n"one\ntwo"\t')).toEqual({ ok: true, value: { rowCount: 2, columnCount: 2, rows: [['a\tb', 'a"b'], ['one\ntwo', '']] } });
  });

  it('does not manufacture a blank row for a terminal LF or CRLF record delimiter', () => {
    const expected = { ok: true, value: { rowCount: 1, columnCount: 2, rows: [['A', 'B']] } };
    expect(decodeTsv('A\tB\n')).toEqual(expected);
    expect(decodeTsv('A\tB\r\n')).toEqual(expected);
  });

  it('makes malformed quoting an explicit failure', () => {
    expect(decodeTsv('"unterminated')).toEqual({ ok: false, reason: 'malformed-tsv' });
    expect(decodeTsv('"quoted"tail')).toEqual({ ok: false, reason: 'malformed-tsv' });
    expect(decodeTsv('bare\rreturn')).toEqual({ ok: false, reason: 'malformed-tsv' });
    expect(decodeTsv('prefix"quoted"')).toEqual({ ok: true, value: { rows: [['prefix"quoted"']], rowCount: 1, columnCount: 1 } });
  });
});

describe('clipboard payload provenance', () => {
  it('exports temporal values without private encoding while retaining typed and text snapshots', () => {
    const values = ['@date:2024-02-29', '@datetime:2024-02-29 00:00:00.1200', encodeCellTextLiteral('2024-02-29')];
    const sheet = sheetDocument({ id: 'temporal', name: 'Dates', cells: { A1: values[0]!, B1: values[1]!, C1: values[2]! } });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const selection = { mode: 'cells' as const, anchor: cellTargetAt(sheet, 'A1')!, extent: cellTargetAt(sheet, 'C1')! };
    for (const operation of ['copy', 'cut'] as const) {
      const result = store[operation](workbook, selection);
      if (!result.ok) throw new Error(result.reason);
      expect(result.value.text).toBe('2024-02-29\t2024-02-29 00:00:00.1200\t2024-02-29');
      const parsed = store.parse(workbook, result.value);
      if (!parsed.ok || parsed.value.kind === 'external') throw new Error('missing provenance');
      expect(parsed.value.source.cells[0]!.map((cell) => cell.raw)).toEqual(values);
    }
  });
  it('rejects scattered axis selections without discarding a pending cut', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', rowCount: 3, columnCount: 3 });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const first = cellTargetAt(sheet, 'A1')!;
    const last = cellTargetAt(sheet, 'C3')!;
    const cut = store.cut(workbook, { mode: 'cells', anchor: first, extent: first });
    expect(cut.ok).toBe(true);
    for (const mode of ['rows', 'columns'] as const) {
      const axis = mode === 'rows' ? sheet.content.rows : sheet.content.columns;
      const scattered = { mode, anchor: first, extent: last, members: [axis[0]!, axis[2]!] };
      expect(store.copy(workbook, scattered)).toEqual({ ok: false, reason: 'invalid-selection' });
      expect(store.cut(workbook, scattered)).toEqual({ ok: false, reason: 'invalid-selection' });
      expect(store.pendingCutSource).toBeDefined();
      expect(store.copy(workbook, { ...scattered, members: [...axis] }).ok).toBe(true);
      store.cut(workbook, { mode: 'cells', anchor: first, extent: first });
    }
  });

  it('retains stored formula metadata in an internal snapshot', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', rowCount: 1, columnCount: 1 });
    const workbook = workbookWithSheets([sheet]);
    const raw = prepareUserFormula('=@A[1]+@Missing!A[0]', workbook, sheet.id);
    const key = cellIdentityKey({ rowId: sheet.content.rows[0]!, columnId: sheet.content.columns[0]! });
    const withFormula = workbookWithSheets([{ ...sheet, content: { ...sheet.content, cells: { [key]: raw } } }]);
    const target = cellTargetAt(sheet, 'A1')!;
    const store = new ClipboardPayloadStore();
    const copied = store.copy(withFormula, { mode: 'cells', anchor: target, extent: target });
    if (!copied.ok) throw new Error('copy failed');
    expect(store.parse(withFormula, copied.value)).toMatchObject({ ok: true, value: { kind: 'internal', source: { cells: [[{ raw }]] } } });
  });
  it('exports readable frozen text while retaining its non-executable storage for internal copy', () => {
    const raw = encodeCellTextLiteral('=not a formula');
    const sheet = sheetDocument({ id: 'literal', name: 'Literal', cells: { A1: raw } });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const target = cellTargetAt(sheet, 'A1')!;
    const copied = store.copy(workbook, { mode: 'cells', anchor: target, extent: target });
    if (!copied.ok) throw new Error('copy failed');
    expect(copied.value.text).toBe('=not a formula');
    expect(store.parse(workbook, copied.value)).toMatchObject({ ok: true, value: { kind: 'internal', source: { cells: [[{ raw }]] } } });
  });
  it('keeps a cut pending only for its exact clipboard payload, and cancels it on replacement', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', cells: { A1: 'one', B1: 'two' } });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const cut = store.cut(workbook, { mode: 'cells', anchor: cellTargetAt(sheet, 'A1')!, extent: cellTargetAt(sheet, 'B1')! });
    if (!cut.ok) throw new Error('cut failed');

    expect(store.pendingCutSource).toMatchObject({ sheetId: sheet.id });
    expect(store.parse(workbook, cut.value)).toMatchObject({ ok: true, value: { kind: 'cut' } });
    expect(store.parse(workbook, { text: 'outside' })).toMatchObject({ ok: true, value: { kind: 'external' } });
    expect(store.pendingCutSource).toBeUndefined();

    const replacement = store.cut(workbook, { mode: 'cells', anchor: cellTargetAt(sheet, 'A1')!, extent: cellTargetAt(sheet, 'A1')! });
    if (!replacement.ok) throw new Error('replacement cut failed');
    store.cancelCut();
    expect(store.pendingCutSource).toBeUndefined();
    expect(store.parse(workbook, replacement.value)).toMatchObject({ ok: true, value: { kind: 'internal' } });
  });

  it('treats a structurally stale pending cut as a cut for atomic validation', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', cells: { A1: 'one' } });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const cut = store.cut(workbook, { mode: 'cells', anchor: cellTargetAt(sheet, 'A1')!, extent: cellTargetAt(sheet, 'A1')! });
    if (!cut.ok) throw new Error('cut failed');
    const deletedSource = { ...sheet, content: { ...sheet.content, rows: sheet.content.rows.slice(1) } };

    expect(store.parse(workbookWithSheets([deletedSource]), cut.value)).toMatchObject({ ok: true, value: { kind: 'cut' } });
  });

  it('does not create pending provenance for an invalid cut selection', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source' });
    const store = new ClipboardPayloadStore();
    const target = cellTargetAt(sheet, 'A1')!;

    expect(store.cut(workbookWithSheets([sheet]), {
      mode: 'cells', anchor: target, extent: { ...target, sheetId: 'missing' },
    })).toEqual({ ok: false, reason: 'invalid-selection' });
    expect(store.pendingCutSource).toBeUndefined();
  });

  it('exports raw content with formulas projected for people, while preserving canonical source raws privately', () => {
    const source = sheetDocument({ id: 'source', name: 'Source', rowCount: 2, columnCount: 2, cells: { A1: 'literal', B1: '' } });
    const workbook = workbookWithSheets([source]);
    const canonical = prepareUserFormula('=@A[1]', workbook, source.id);
    const formulaSheet = { ...source, content: { ...source.content, cells: { ...source.content.cells, [source.content.rows[1]! + '\u0000' + source.content.columns[0]!]: canonical } } };
    const model = workbookWithSheets([formulaSheet]);
    const a1 = cellTargetAt(formulaSheet, 'A1')!;
    const a2 = cellTargetAt(formulaSheet, 'A2')!;
    const store = new ClipboardPayloadStore();
    const copied = store.copy(model, { mode: 'cells', anchor: a1, extent: a2 });
    expect(copied).toMatchObject({ ok: true, value: { text: 'literal\n=@A[1]', dimensions: { rowCount: 2, columnCount: 1 } } });
    if (!copied.ok) throw new Error('copy failed');
    const parsed = store.parse(model, copied.value);
    expect(parsed).toMatchObject({ ok: true, value: { kind: 'internal', source: { cells: [[{ raw: 'literal' }], [{ raw: canonical }]] } } });
  });

  it('uses stable range identities for finite row and column selections', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', rowCount: 2, columnCount: 2, cells: { A1: 'a', B1: 'b', A2: 'c', B2: 'd' } });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const copied = store.copy(workbook, { mode: 'rows', anchor: cellTargetAt(sheet, 'B1')!, extent: cellTargetAt(sheet, 'A2')! });
    expect(copied).toMatchObject({ ok: true, value: { text: 'a\tb\nc\td' } });
    const columns = store.copy(workbook, { mode: 'columns', anchor: cellTargetAt(sheet, 'A2')!, extent: cellTargetAt(sheet, 'B1')! });
    expect(columns).toMatchObject({ ok: true, value: { text: 'a\tb\nc\td' } });
  });

  it('rejects unknown and non-finite selections while treating an untracked marker as external text', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', rowCount: 2, columnCount: 2 });
    const other = sheetDocument({ id: 'other', name: 'Other' });
    const workbook = workbookWithSheets([sheet, other]);
    const store = new ClipboardPayloadStore();
    const a1 = cellTargetAt(sheet, 'A1')!;

    expect(store.copy(workbook, { mode: 'cells', anchor: { ...a1, sheetId: 'missing' }, extent: { ...a1, sheetId: 'missing' } }))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
    expect(store.copy(workbook, { mode: 'cells', anchor: a1, extent: { ...cellTargetAt(other, 'A1')!, sheetId: other.id } }))
      .toEqual({ ok: false, reason: 'invalid-selection' });
    expect(store.copy(workbook, { mode: 'cells', anchor: a1, extent: { sheetId: sheet.id, cell: { rowId: 'missing', columnId: 'missing' } } }))
      .toEqual({ ok: false, reason: 'invalid-selection' });
    expect(store.parse(workbook, { text: 'outside', marker: 'sheetspace:not-owned' }))
      .toMatchObject({ ok: true, value: { kind: 'external', grid: { rows: [['outside']] } } });
    const copied = store.copy(workbook, { mode: 'cells', anchor: a1, extent: a1 });
    if (!copied.ok) throw new Error('copy failed');
    expect(store.parse(workbookWithSheets([other]), copied.value)).toMatchObject({ ok: true, value: { kind: 'external' } });
    const withoutColumn = { ...sheet, content: { ...sheet.content, columns: sheet.content.columns.slice(1) } };
    expect(store.parse(workbookWithSheets([withoutColumn, other]), copied.value)).toMatchObject({ ok: true, value: { kind: 'external' } });
  });

  it('only trusts the latest exact marker, text, dimensions, and surviving source identities', () => {
    const sheet = sheetDocument({ id: 'source', name: 'Source', rowCount: 2, columnCount: 2, cells: { A1: 'one', B1: 'two' } });
    const workbook = workbookWithSheets([sheet]);
    const store = new ClipboardPayloadStore();
    const copied = store.copy(workbook, { mode: 'cells', anchor: cellTargetAt(sheet, 'A1')!, extent: cellTargetAt(sheet, 'B1')! });
    if (!copied.ok) throw new Error('copy failed');
    expect(store.parse(workbook, copied.value)).toMatchObject({ ok: true, value: { kind: 'internal' } });
    expect(store.parse(workbook, { text: copied.value.text })).toMatchObject({ ok: true, value: { kind: 'external' } });
    expect(store.parse(workbook, { text: 'one\tchanged', marker: copied.value.marker })).toMatchObject({ ok: true, value: { kind: 'external' } });
    expect(store.parse(workbook, { text: 'one', marker: copied.value.marker })).toMatchObject({ ok: true, value: { kind: 'external' } });
    const replacement = store.copy(workbook, { mode: 'cells', anchor: cellTargetAt(sheet, 'A1')!, extent: cellTargetAt(sheet, 'A1')! });
    expect(store.parse(workbook, copied.value)).toMatchObject({ ok: true, value: { kind: 'external' } });
    if (!replacement.ok) throw new Error('replacement copy failed');
    const removedRow = { ...sheet, content: { ...sheet.content, rows: sheet.content.rows.slice(1) } };
    expect(store.parse(workbookWithSheets([removedRow]), replacement.value)).toMatchObject({ ok: true, value: { kind: 'external' } });
  });
});
