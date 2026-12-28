import { describe, expect, it, vi } from 'vitest';
import { createGridAxisMetrics } from './gridAxisMetrics';
import { projectGridAxes } from './gridAxisProjection';
import { axisKey, savedAxisIndexAtOffset, parseCellAddress, isAddressInRange, hasDurableIndex, pinnedAxisIndices, dragTargetForSource, mergeVirtualIndexes, virtualItemsOrTestFallback } from './sheetGridProjection';
import { sheetDocument } from '@test-support/workbookFactories';

describe('grid projection selection boundaries', () => {
  const sheet = sheetDocument({ id: 's', name: 'S', cells: { A1: '1', B2: '2' } });
  const projection = { ...sheet.content, id: sheet.id, name: sheet.name, revision: sheet.revision };
  const { rows, columns } = projectGridAxes(sheet.content, { rows: [{ kind: 'creating', operationId: 'pending', boundary: 1 }], columns: [] });
  const metrics = createGridAxisMetrics(rows, 10);

  it('resolves pending and outside offsets to the nearest saved row, but rejects nonfinite input', () => {
    expect(savedAxisIndexAtOffset(rows, metrics, NaN)).toBeUndefined();
    expect(savedAxisIndexAtOffset([], createGridAxisMetrics([], 10), 0)).toBeUndefined();
    expect(savedAxisIndexAtOffset(rows, metrics, 5)).toBe(0);
    expect(savedAxisIndexAtOffset(rows, metrics, 11)).toBe(0);
    expect(savedAxisIndexAtOffset(rows, metrics, 19)).toBe(2);
    expect(savedAxisIndexAtOffset(rows, metrics, -20)).toBe(0);
    expect(savedAxisIndexAtOffset(rows, metrics, 10000)).toBe(rows.length - 1);
  });

  it('uses the geometry hit directly without visiting unrelated axis entries', () => {
    const visit = vi.fn();
    const measured = new Proxy(rows, { get(entries, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visit(key);
      return Reflect.get(entries, key, receiver);
    } });
    expect(savedAxisIndexAtOffset(measured, metrics, 24)).toBe(2);
    expect(visit.mock.calls).toEqual([['2']]);
  });

  it('distinguishes saved, pending and missing axis identities', () => {
    expect(axisKey(undefined)).toBe('');
    expect(axisKey(rows[0])).toBe(sheet.content.rows[0]);
    expect(axisKey(rows[1])).toBe('pending');
    expect(hasDurableIndex(rows[0], 0)).toBe(true);
    expect(hasDurableIndex(rows[1], 0)).toBe(false);
    expect(hasDurableIndex(undefined, 0)).toBe(false);
    expect(pinnedAxisIndices(rows, [1, 99, 0])).toEqual([2, 0]);
  });

  it('rejects missing, invalid, and out-of-sheet addresses and checks each range edge', () => {
    expect(parseCellAddress(null, projection)).toBeUndefined();
    expect(parseCellAddress('not an address', projection)).toBeUndefined();
    expect(parseCellAddress('Z99', projection)).toBeUndefined();
    expect(parseCellAddress('A1', projection)).toEqual({ columnIndex: 0, rowIndex: 0 });
    const range = { start: { columnIndex: 1, rowIndex: 1 }, end: { columnIndex: 2, rowIndex: 2 } };
    expect(isAddressInRange({ columnIndex: 1, rowIndex: 2 }, range)).toBe(true);
    expect(isAddressInRange({ columnIndex: 1, rowIndex: 2 })).toBe(false);
    for (const point of [{ columnIndex: 0, rowIndex: 1 }, { columnIndex: 3, rowIndex: 1 }, { columnIndex: 1, rowIndex: 0 }, { columnIndex: 1, rowIndex: 3 }]) expect(isAddressInRange(point, range)).toBe(false);
  });
  it('targets only valid durable cells and axes while dragging', () => {
    const source = document.createElement('div');
    expect(dragTargetForSource(source, 'cells', projection, rows, columns)).toBeNull();
    source.dataset.cellKey = 'Z999';
    expect(dragTargetForSource(source, 'cells', projection, rows, columns)).toBeNull();
    source.dataset.cellKey = 'A1';
    expect(dragTargetForSource(source, 'cells', projection, rows, columns)?.cell).toEqual({ rowId: sheet.content.rows[0], columnId: sheet.content.columns[0] });
    source.dataset.axisDurableIndex = 'not-a-number';
    expect(dragTargetForSource(source, 'rows', projection, rows, columns)).toBeNull();
    source.dataset.axisDurableIndex = '1';
    expect(dragTargetForSource(source, 'rows', projection, [], columns)).toBeNull();
    expect(dragTargetForSource(source, 'columns', projection, rows, [])).toBeNull();
    expect(dragTargetForSource(source, 'rows', projection, rows, columns)?.cell.rowId).toBe(sheet.content.rows[1]);
    expect(dragTargetForSource(source, 'columns', projection, rows, columns)?.cell.columnId).toBe(sheet.content.columns[1]);
    source.dataset.axisDurableIndex = '999';
    expect(dragTargetForSource(source, 'rows', projection, rows, columns)).toBeNull();
  });

  it('merges pinned virtual rows without duplicates and uses live metrics', () => {
    const existing = { index: 0, key: 'old', start: 999, end: 999, size: 0, lane: 0 };
    const available = { index: 2, key: 'cached', start: 1, end: 2, size: 1, lane: 0 };
    const virtualizer = { getVirtualItems: () => [available] } as Parameters<typeof mergeVirtualIndexes>[2];
    const merged = mergeVirtualIndexes([existing], [2, 0, 3], virtualizer, 5, metrics);
    expect(merged.map(({ index }) => index)).toEqual([0, 2, 3]);
    expect(merged[0]).toMatchObject({ start: 5, end: 15, size: 10 });
    expect(merged[1]).toMatchObject({ key: 'cached', start: 25, end: 35 });
    expect(merged[2]).toMatchObject({ key: rows[3].kind === 'saved' ? rows[3].id : rows[3].operationId, start: 35 });
    expect(virtualItemsOrTestFallback([existing], metrics, 5)).toEqual([existing]);
    expect(virtualItemsOrTestFallback([], metrics, 5)).toHaveLength(Math.min(rows.length, 30));
  });

});
