import { describe, expect, it } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import {
  preparePasteCellWrites,
  prepareStoredPasteCellWrites,
  prepareMoveCellWrites,
  type CellWrite,
} from '@application/core/userActions';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { decodeCellTextLiteral, encodeCellTextLiteral } from '@workbook/core/cellLiteral';
import { classifyCellValue } from '@calculation/formulaValue';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { projectStoredFormula } from '@workbook/formula/storedFormulaProjection';
import { decodeTsv } from '@grid/clipboardPayload';

const write = (sheetId: string, cell: { rowId: string; columnId: string }, raw: string): CellWrite => ({ sheetId, ...cell, raw });

describe('paste preparation', () => {
  it('classifies unambiguous external dates without guessing ambiguous text', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', columnCount: 4 });
    const result = preparePasteCellWrites(workbookWithSheets([sheet]), sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
      ok: true, value: { kind: 'external', grid: { rowCount: 1, columnCount: 4, rows: [['2024/02/29', '2024-02-29T00:00:00.1200', '03/04/2026', '@date:2024-02-29']] } },
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.writes.map(({ raw }) => classifyCellValue(raw))).toEqual([
      { kind: 'date', value: '2024-02-29' }, { kind: 'datetime', value: '2024-02-29 00:00:00.1200' },
      { kind: 'text', value: '03/04/2026' }, { kind: 'text', value: '@date:2024-02-29' },
    ]);
  });

  it('infers a transport-quoted date while preserving external text envelopes', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', columnCount: 3 });
    const envelope = encodeCellTextLiteral('2024-02-29');
    const decoded = decodeTsv(`"2024-02-29"\t"""2024-02-29"""\t@datetime:2024-02-29 00:00`);
    if (!decoded.ok) throw new Error(decoded.reason);
    const result = preparePasteCellWrites(workbookWithSheets([sheet]), sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
      ok: true, value: { kind: 'external', grid: decoded.value },
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.writes.map(({ raw }) => classifyCellValue(raw))).toEqual([
      { kind: 'date', value: '2024-02-29' },
      { kind: 'text', value: envelope },
      { kind: 'text', value: '@datetime:2024-02-29 00:00' },
    ]);
  });

  it('rejects an entire paste containing an invalid or timezone-bearing date', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', columnCount: 3, cells: { A1: 'old', B1: '2', C1: 'true' } });
    const workbook = workbookWithSheets([sheet]);
    const before = structuredClone(workbook);
    for (const value of ['2023-02-29', '2024-02-29T00:00Z', '2024-02-29Z', '2024-02-29+01:00', '2024-02-2912:00', '2024-02-3', '2024-2-30', '2024-02-']) {
      for (const position of [0, 1, 2]) {
        const fields = ['2024-02-29', 'hello', '42'];
        fields[position] = value;
        const result = preparePasteCellWrites(workbook, sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
          ok: true, value: { kind: 'external', grid: { rowCount: 1, columnCount: 3, rows: [fields] } },
        });
        expect(result).toEqual({ ok: false, reason: 'invalid-temporal-value' });
        expect(workbook).toEqual(before);
      }
    }
  });

  it('retains temporal and date-looking text storage on internal copy and move', () => {
    const values = ['@date:2024-02-29', '@datetime:2024-02-29 00:00:00.1200', encodeCellTextLiteral('2024-02-29'), encodeCellTextLiteral('2024-02-3')];
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 4, cells: { A1: values[0]!, B1: values[1]!, C1: values[2]!, D1: values[3]! } });
    const workbook = workbookWithSheets([sheet]);
    const source = { sheetId: sheet.id, dimensions: { rowCount: 1, columnCount: 4 }, cells: [values.map((raw, index) => ({
      identity: cellIdentityAt(sheet.content, `${String.fromCharCode(65 + index)}1`)!, raw,
    }))] };
    const destination = cellIdentityAt(sheet.content, 'A2')!;
    const copy = preparePasteCellWrites(workbook, sheet.id, destination, {
      ok: true, value: { kind: 'internal', grid: { rowCount: 1, columnCount: 4, rows: [['2024-02-29', '2024-02-29 00:00:00.1200', '2024-02-29', '2024-02-3']] }, source },
    });
    if (!copy.ok) throw new Error(copy.reason);
    expect(copy.writes.map((write) => write.raw)).toEqual(values);
    const move = prepareMoveCellWrites(workbook, sheet.id, destination, source);
    if (!move.ok) throw new Error(move.reason);
    expect(move.writes.filter((write) => write.rowId === destination.rowId).map((write) => write.raw)).toEqual(values);
  });
  it('preserves a stored snapshot and translates its retained references on copy', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet' });
    const workbook = workbookWithSheets([sheet]);
    const identity = cellIdentityAt(sheet.content, 'A1')!;
    const raw = prepareUserFormula('=@A[1]+@Missing!A[0]', workbook, sheet.id);
    const clipboard = { ok: true as const, value: {
      kind: 'internal' as const, grid: { rowCount: 1, columnCount: 1, rows: [['display']] },
      source: { sheetId: sheet.id, dimensions: { rowCount: 1, columnCount: 1 }, cells: [[{ identity, raw }]] },
    } };
    expect(prepareStoredPasteCellWrites(workbook, sheet.id, identity, clipboard)).toEqual({ ok: true, writes: [write(sheet.id, identity, raw)] });
    const copied = prepareStoredPasteCellWrites(workbook, sheet.id, cellIdentityAt(sheet.content, 'B1')!, clipboard);
    expect(copied.ok).toBe(true);
    if (!copied.ok) throw new Error(copied.reason);
    expect(projectStoredFormula(copied.writes[0]!.raw, workbook, sheet.id).text).toBe('=@B[1]+@Missing!A[0]');
  });
  it('classifies scalar-looking direct and tabular fields as numbers and booleans', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet' });
    const workbook = workbookWithSheets([sheet]);
    for (const fields of [[['001']], [['1.00', 'true'], ['001', 'FALSE']]]) {
      const result = preparePasteCellWrites(workbook, sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
        ok: true, value: { kind: 'external', grid: { rowCount: fields.length, columnCount: fields[0]!.length, rows: fields } },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('paste failed');
      expect(result.writes.map(({ raw }) => classifyCellValue(raw)))
        .toEqual(fields.flat().map((value) => classifyCellValue(value)));
    }
  });
  it('preserves formula-like and envelope-like external fields as exact literal text', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet' });
    const envelope = encodeCellTextLiteral('hidden');
    const result = preparePasteCellWrites(workbookWithSheets([sheet]), sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
      ok: true, value: { kind: 'external', grid: { rowCount: 1, columnCount: 2, rows: [['=1+2', envelope]] } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('paste failed');
    expect(result.writes.map((item) => decodeCellTextLiteral(item.raw))).toEqual(['=1+2', envelope]);
  });
  it('materializes blanks and translates an internal canonical formula at its matching source coordinate', () => {
    const source = sheetDocument({ id: 'source', name: 'Source', cells: { A1: '=@B[1]', B1: '4' } });
    const destination = sheetDocument({ id: 'destination', name: 'Destination', cells: { B2: 'old' } });
    const sourceWorkbook = workbookWithSheets([source, destination]);
    const result = preparePasteCellWrites(
      sourceWorkbook,
      destination.id,
      cellIdentityAt(destination.content, 'B2')!,
      {
        ok: true,
        value: {
          kind: 'internal',
          grid: { rowCount: 1, columnCount: 2, rows: [['=@B[1]', '']] },
          source: {
            sheetId: source.id,
            dimensions: { rowCount: 1, columnCount: 2 },
            cells: [[
              { identity: cellIdentityAt(source.content, 'A1')!, raw: '=@source:column:2[source:row:1]' },
              { identity: cellIdentityAt(source.content, 'B1')!, raw: '' },
            ]],
          },
        },
      },
    );

    expect(result).toEqual({
      ok: true,
      writes: [
        write(destination.id, cellIdentityAt(destination.content, 'B2')!, '=@destination:column:3[destination:row:2]'),
        write(destination.id, cellIdentityAt(destination.content, 'C2')!, ''),
      ],
    });
  });

  it('copies a mixed internal range with formula offsets and literal identity intact', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 3, columnCount: 3 });
    const literal = encodeCellTextLiteral('=1+2');
    const result = preparePasteCellWrites(workbookWithSheets([sheet]), sheet.id, cellIdentityAt(sheet.content, 'B2')!, {
      ok: true, value: {
        kind: 'internal', grid: { rowCount: 1, columnCount: 2, rows: [['=@B[1]', '=1+2']] },
        source: { sheetId: sheet.id, dimensions: { rowCount: 1, columnCount: 2 }, cells: [[
          { identity: cellIdentityAt(sheet.content, 'A1')!, raw: '=@sheet:column:2[sheet:row:1]' },
          { identity: cellIdentityAt(sheet.content, 'B1')!, raw: literal },
        ]] },
      },
    });
    expect(result).toEqual({ ok: true, writes: [
      write(sheet.id, cellIdentityAt(sheet.content, 'B2')!, '=@sheet:column:3[sheet:row:2]'),
      write(sheet.id, cellIdentityAt(sheet.content, 'C2')!, literal),
    ] });
  });

  it('rejects an out-of-bounds footprint before generating a partial write', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 1, columnCount: 1 });
    const result = preparePasteCellWrites(workbookWithSheets([sheet]), sheet.id, cellIdentityAt(sheet.content, 'A1')!, {
      ok: true,
      value: { kind: 'external', grid: { rowCount: 1, columnCount: 2, rows: [['one', 'two']] } },
    });
    expect(result).toEqual({ ok: false, reason: 'invalid-paste-footprint' });
  });

  it('rejects malformed parser output, invalid destinations, and invalid internal source snapshots before writing', () => {
    const sheet = sheetDocument({ id: 'sheet', name: 'Sheet' });
    const workbook = workbookWithSheets([sheet]);
    const destination = cellIdentityAt(sheet.content, 'A1')!;
    const grid = { rowCount: 1, columnCount: 1, rows: [['value']] };

    expect(preparePasteCellWrites(workbook, sheet.id, destination, { ok: false, reason: 'malformed-tsv' }))
      .toEqual({ ok: false, reason: 'malformed-tsv' });
    expect(preparePasteCellWrites(workbook, 'missing', destination, { ok: true, value: { kind: 'external', grid } }))
      .toEqual({ ok: false, reason: 'invalid-destination' });
    expect(preparePasteCellWrites(workbook, sheet.id, destination, {
      ok: true, value: { kind: 'external', grid: { rowCount: 1, columnCount: 1, rows: [] } },
    })).toEqual({ ok: false, reason: 'invalid-paste-footprint' });
    expect(preparePasteCellWrites(workbook, sheet.id, destination, {
      ok: true,
      value: {
        kind: 'internal', grid,
        source: { sheetId: 'missing', dimensions: { rowCount: 1, columnCount: 1 }, cells: [[{ identity: destination, raw: 'value' }]] },
      },
    })).toEqual({ ok: false, reason: 'invalid-internal-source' });
    expect(preparePasteCellWrites(workbook, sheet.id, destination, {
      ok: true,
      value: {
        kind: 'internal', grid,
        source: { sheetId: sheet.id, dimensions: { rowCount: 2, columnCount: 1 }, cells: [[{ identity: destination, raw: 'value' }]] },
      },
    })).toEqual({ ok: false, reason: 'invalid-internal-source' });
    expect(preparePasteCellWrites(workbook, sheet.id, destination, {
      ok: true,
      value: {
        kind: 'internal', grid,
        source: {
          sheetId: sheet.id, dimensions: { rowCount: 1, columnCount: 1 },
          cells: [[{ identity: { rowId: 'missing-row', columnId: 'missing-column' }, raw: 'value' }]],
        },
      },
    })).toEqual({ ok: false, reason: 'invalid-internal-source' });
  });
});

it('rejects an internal clipboard copy that repeats a stable cell identity', () => {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2, cells: { A1: 'copied', A2: 'old' } });
  const workbook = workbookWithSheets([sheet]);
  const before = structuredClone(workbook);
  const copied = { identity: cellIdentityAt(sheet.content, 'A1')!, raw: 'copied' };
  const destination = cellIdentityAt(sheet.content, 'A2')!;
  const result = prepareStoredPasteCellWrites(workbook, sheet.id, destination, {
    ok: true, value: {
      kind: 'internal', grid: { rowCount: 1, columnCount: 2, rows: [['copied', 'copied']] },
      source: { sheetId: sheet.id, dimensions: { rowCount: 1, columnCount: 2 }, cells: [[copied, copied]] },
    },
  });
  expect(result).toEqual({ ok: false, reason: 'invalid-internal-source' });
  expect(workbook).toEqual(before);
});

it('refuses the whole stored paste if a relative formula would overflow its target sheet', () => {
  const sheet = sheetDocument({ id: 'sheet', name: 'Sheet', rowCount: 2, columnCount: 2, cells: { A2: 'retained' } });
  const workbook = workbookWithSheets([sheet]);
  const before = structuredClone(workbook);
  const formula = prepareUserFormula('=@B[2]', workbook, sheet.id);
  const result = prepareStoredPasteCellWrites(workbook, sheet.id, cellIdentityAt(sheet.content, 'A2')!, {
    ok: true, value: {
      kind: 'internal', grid: { rowCount: 1, columnCount: 2, rows: [['copied', '0']] },
      source: { sheetId: sheet.id, dimensions: { rowCount: 1, columnCount: 2 }, cells: [[
        { identity: cellIdentityAt(sheet.content, 'A1')!, raw: 'copied' },
        { identity: cellIdentityAt(sheet.content, 'B1')!, raw: formula },
      ]] },
    },
  });
  expect(result).toEqual({ ok: false, reason: 'formula-transform-failed' });
  expect(workbook).toEqual(before);
});
