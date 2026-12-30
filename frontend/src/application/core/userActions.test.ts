import { describe, expect, it } from 'vitest';
import { replayWorkbookOperation } from './replayWorkbookOperation';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import {
  applyBackendWorkbookReconciliation,
  applyWorkbookOperation,
  applyStoredCellWrites,


  replayCellPersistenceWrites,
  type BackendWorkbookReconciliation,
  type CellWrite,
  type WorkbookOperation,
} from '@application/core/userActions';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { cellRawContent } from '@workbook/read/queries';
import { type Workbook } from '@workbook/core/model';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';
import { evaluateFormulaCells } from '@calculation/formulaEvaluator';
import { calculationProjection } from '@workbook/read/calculationProjection';

const alpha = sheetDocument({ id: 'alpha', name: 'Alpha', revision: 4, zIndex: 1 });
const beta = sheetDocument({ id: 'beta', name: 'Beta', revision: 7, zIndex: 2 });
const workbook = workbookWithSheets([alpha, beta], 3);
const write = (sheetId: string, cell: { rowId: string; columnId: string }, raw: string): CellWrite => ({ sheetId, ...cell, raw });
const persistenceWrite = (sheetId: string, cell: { rowId: string; columnId: string }, beforeRaw: string | null, afterRaw: string | null) => ({ sheetId, ...cell, beforeRaw, afterRaw });

describe('workbook operations', () => {
  it('rejects invalid replay targets atomically before changing workbook cells', () => {
    const cell = cellIdentityAt(alpha.content, 'A1')!;
    const valid = persistenceWrite('alpha', cell, null, 'new');
    expect(replayCellPersistenceWrites(workbook, [persistenceWrite('missing', cell, null, 'new')], 'before'))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
    expect(replayCellPersistenceWrites(workbook, [persistenceWrite('alpha', { ...cell, rowId: 'missing' }, null, 'new')], 'before'))
      .toEqual({ ok: false, reason: 'invalid-cell' });
    expect(replayCellPersistenceWrites(workbook, [valid, valid], 'before'))
      .toEqual({ ok: false, reason: 'duplicate-cell' });
    expect(cellRawContent(workbook.documents.alpha, 'A1')).toBeUndefined();
  });

  it('rejects frame and rename operations for missing sheets and leaves identical names unchanged', () => {
    expect(applyWorkbookOperation(workbook, { kind: 'rename-sheet', operationId: 'rename', sheetId: 'missing', name: 'New' }))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
    expect(applyWorkbookOperation(workbook, { kind: 'move-sheet-frame', operationId: 'move', sheetId: 'missing', position: { x: 1, y: 2 } }))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
    expect(applyWorkbookOperation(workbook, { kind: 'rename-sheet', operationId: 'rename', sheetId: 'alpha', name: ' Alpha ' }))
      .toMatchObject({ ok: true, value: { changed: false } });
  });
  it.each([
    {
      label: 'metadata rename',
      action: { kind: 'rename-sheet', operationId: 'rename', sheetId: 'alpha', name: ' Renamed ' } satisfies WorkbookOperation,
      impact: 'none',
    },
    {
      label: 'frame move',
      action: { kind: 'move-sheet-frame', operationId: 'move', sheetId: 'alpha', position: { x: 10, y: 20 } } satisfies WorkbookOperation,
      impact: 'none',
    },
    {
      label: 'z-order',
      action: { kind: 'change-sheet-z-order', operationId: 'z-order', sheetId: 'alpha', direction: 'top' } satisfies WorkbookOperation,
      impact: 'none',
    },
  ])('$label returns changed optimistic state and calculation impact', ({ action, impact }) => {
    const result = applyWorkbookOperation(workbook, action);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.changed).toBe(true);
    expect(result.value.nextWorkbook).not.toBe(workbook);
    expect(result.value.calculationImpact.kind).toBe(impact);
  });

  it('stores a bound formula and reports its exact calculation target', () => {
    const raw = '=@Beta!A[1]';
    const stored = prepareUserFormula(raw, workbook, 'alpha');
    for (const key of ['A1', 'B2']) {
      const cell = cellIdentityAt(alpha.content, key)!;
      const result = applyWorkbookOperation(workbook, {
        kind: 'write-cells', operationId: 'formula-write', writes: [write('alpha', cell, raw)],
      });

      expect(result).toMatchObject({
        ok: true,
        value: {
          changed: true,
          calculationImpact: { kind: 'cells', cells: [{ sheetId: 'alpha', key }] },
        },
      });
      if (!result.ok) return;
      expect(result.value.nextWorkbook).not.toBe(workbook);
      expect(cellRawContent(result.value.nextWorkbook.documents.alpha, key)).toBe(stored);
    }
  });

  it('applies resize position and size in one state transition', () => {
    for (const { position, size } of [
      { position: { x: -5, y: 6 }, size: { width: 300, height: 220 } },
      { position: { x: 12, y: 34 }, size: { width: 500, height: 400 } },
    ]) {
      const inputPosition = { ...position };
      const inputSize = { ...size };
      const result = applyWorkbookOperation(workbook, {
        kind: 'resize-sheet-frame', operationId: 'resize', sheetId: 'alpha',
        position: inputPosition, size: inputSize,
      });

      expect(inputPosition).toEqual(position);
      expect(inputSize).toEqual(size);

      expect(result).toMatchObject({
        ok: true,
        value: {
          nextWorkbook: {
            documents: { alpha: { frame: { position, size, visualScale: 1, zIndex: 1 } } },
          },
          changed: true,
          calculationImpact: { kind: 'none' },
        },
      });
      if (!result.ok) return;
      expect(result.value.nextWorkbook).not.toBe(workbook);
    }
  });

  it('commits valid visual scale without calculation invalidation and retains it through resize', () => {
    const scaled = applyWorkbookOperation(workbook, {
      kind: 'set-sheet-visual-scale', operationId: 'scale', sheetId: 'alpha', visualScale: 0.5,
    });
    expect(scaled).toMatchObject({ ok: true, value: { calculationImpact: { kind: 'none' }, persistence: { kind: 'update-sheet-visual-scale', visualScale: 0.5 } } });
    if (!scaled.ok) return;
    const resized = applyWorkbookOperation(scaled.value.nextWorkbook, {
      kind: 'resize-sheet-frame', operationId: 'resize-after-scale', sheetId: 'alpha', position: { x: 1, y: 2 }, size: { width: 320, height: 220 },
    });
    expect(resized).toMatchObject({ ok: true, value: { nextWorkbook: { documents: { alpha: { frame: { visualScale: 0.5 } } } } } });
    expect(applyWorkbookOperation(workbook, {
      kind: 'set-sheet-visual-scale', operationId: 'invalid-scale', sheetId: 'alpha', visualScale: Number.NaN,
    })).toEqual({ ok: false, reason: 'invalid-visual-scale' });
  });

  it('updates every affected sheet in one z-order state transition', () => {
    const result = applyWorkbookOperation(workbook, {
      kind: 'change-sheet-z-order', operationId: 'z-order', sheetId: 'alpha', direction: 'top',
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        nextWorkbook: {
          documents: {
            alpha: { frame: { zIndex: 2 } },
            beta: { frame: { zIndex: 1 } },
          },
        },
        changed: true,
      },
    });
  });

  it('replays z-order atomically in both directions and rejects stale or missing destinations', () => {
    const gamma = sheetDocument({ id: 'gamma', name: 'Gamma', zIndex: 3 });
    const initial = workbookWithSheets([alpha, beta, gamma], 4);
    const result = applyWorkbookOperation(initial, { kind: 'change-sheet-z-order', operationId: 'z', sheetId: 'alpha', direction: 'top' });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.inverse?.kind !== 'change-sheet-z-order' || result.value.persistence?.kind !== 'update-sheet-z-order') throw new Error('expected z-order update');
    const before = result.value.inverse;
    const after = { kind: 'change-sheet-z-order' as const, updates: result.value.persistence.updates };
    const undone = replayWorkbookOperation(result.value.nextWorkbook, after, before);
    expect(undone.ok).toBe(true);
    if (!undone.ok) throw new Error('expected undo');
    expect(undone.value.persistence).toEqual({ kind: 'update-sheet-z-order', updates: before.updates });
    for (const id of ['alpha', 'beta', 'gamma']) expect(undone.value.nextWorkbook.documents[id]!.frame).toEqual(initial.documents[id]!.frame);
    const redone = replayWorkbookOperation(undone.value.nextWorkbook, before, after);
    expect(redone.ok && redone.value.nextWorkbook.documents).toEqual(result.value.nextWorkbook.documents);
    const stale = structuredClone(result.value.nextWorkbook);
    stale.documents.alpha!.frame.zIndex = 99;
    expect(replayWorkbookOperation(stale, after, before)).toEqual({ ok: false, reason: 'unknown-sheet' });
    const absent = structuredClone(initial);
    delete absent.documents.beta;
    const original = structuredClone(absent);
    expect(replayWorkbookOperation(absent, { kind: 'change-sheet-z-order', updates: [{ sheetId: 'alpha', zIndex: 1 }] },
      { kind: 'change-sheet-z-order', updates: [{ sheetId: 'alpha', zIndex: 2 }, { sheetId: 'beta', zIndex: 1 }] }))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
    expect(absent).toEqual(original);
    expect(replayWorkbookOperation(initial, { kind: 'move-sheet-frame', sheetId: 'alpha', position: { x: 999, y: 1 } }, before))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
  });

  it('rejects replaying an older frame position over a newer move', () => {
    const moved = applyWorkbookOperation(workbook, { kind: 'move-sheet-frame', operationId: 'one', sheetId: 'alpha', position: { x: 10, y: 20 } });
    if (!moved.ok || !moved.value.inverse) throw new Error('expected move');
    const later = applyWorkbookOperation(moved.value.nextWorkbook, { kind: 'move-sheet-frame', operationId: 'two', sheetId: 'alpha', position: { x: 30, y: 40 } });
    if (!later.ok) throw new Error('expected later move');
    expect(replayWorkbookOperation(later.value.nextWorkbook, { kind: 'move-sheet-frame', sheetId: 'alpha', position: { x: 10, y: 20 } }, moved.value.inverse))
      .toEqual({ ok: false, reason: 'invalid-cell' });
    expect(later.value.nextWorkbook.documents.alpha!.frame.position).toEqual({ x: 30, y: 40 });
  });

  it.each([
    {
      label: 'row append',
      action: { kind: 'append-row', sheetId: 'alpha', rowId: 'new-row' } satisfies BackendWorkbookReconciliation,
      assertState: (next: Workbook) => expect(next.documents.alpha.content.rows.slice(-1)[0]).toBe('new-row'),
    },
    {
      label: 'column append',
      action: { kind: 'append-column', sheetId: 'alpha', columnId: 'new-column' } satisfies BackendWorkbookReconciliation,
      assertState: (next: Workbook) => expect(next.documents.alpha.content.columns.slice(-1)[0]).toBe('new-column'),
    },
  ])('$label reconciliation deterministically changes current state', ({ action, assertState }) => {
    const first = applyBackendWorkbookReconciliation(workbook, action);
    expect(first).toEqual(applyBackendWorkbookReconciliation(workbook, action));
    if (first.ok) assertState(first.value.nextWorkbook);
  });

  it.each([
    {
      label: 'rename',
      action: { kind: 'rename-sheet', operationId: 'rename', sheetId: 'alpha', name: 'Renamed' } satisfies WorkbookOperation,
      assertState: (next: Workbook) => expect(next.documents.alpha.name).toBe('Renamed'),
    },
    {
      label: 'move',
      action: { kind: 'move-sheet-frame', operationId: 'move', sheetId: 'alpha', position: { x: 8, y: 9 } } satisfies WorkbookOperation,
      assertState: (next: Workbook) => expect(next.documents.alpha.frame.position).toEqual({ x: 8, y: 9 }),
    },
  ])('$label deterministically changes current state', ({ action, assertState }) => {
    const first = applyWorkbookOperation(workbook, action);
    expect(first).toEqual(applyWorkbookOperation(workbook, action));
    if (first.ok) assertState(first.value.nextWorkbook);
  });

  it('deletes deterministically', () => {
    const action = { kind: 'delete-sheet', operationId: 'delete', sheetId: 'alpha' } satisfies WorkbookOperation;
    const first = applyWorkbookOperation(workbook, action);

    expect(first).toEqual(applyWorkbookOperation(workbook, action));
    expect(first).toMatchObject({
      ok: true,
      value: {
        nextWorkbook: { manifest: { sheetIds: ['beta'] } },
        changed: true,
        calculationImpact: { kind: 'structure' },
      },
    });
    if (!first.ok) return;
    expect(first.value.nextWorkbook).not.toBe(workbook);
    expect(first.value.nextWorkbook.documents.alpha).toBeUndefined();
  });

  it.each([
    ['same canonical cell value', workbookWithSheets([sheetDocument({ id: 'alpha', name: 'Alpha', cells: { A1: 'same' } })]), 'same'],
    ['already empty cell', workbook, ''],
  ])('treats $label as no state or calculation work', (_label, source, raw) => {
    const sheet = source.documents.alpha;
    const result = applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'write',
      writes: [write('alpha', cellIdentityAt(sheet.content, 'A1')!, raw)],
    });
    expect(result).toMatchObject({
      ok: true,
      value: { nextWorkbook: source, changed: false, calculationImpact: { kind: 'none' } },
    });
  });

  it('applies a batch of cell writes atomically with canonical persistence and inverse data', () => {
    const a1 = cellIdentityAt(alpha.content, 'A1')!;
    const b2 = cellIdentityAt(alpha.content, 'B2')!;
    const result = applyWorkbookOperation(workbookWithSheets([
      sheetDocument({ id: 'alpha', name: 'Alpha', cells: { A1: 'old' } }), beta,
    ]), {
      kind: 'write-cells', operationId: 'write-1',
      writes: [write('alpha', a1, ''), write('alpha', b2, '=@Beta!A[1]')],
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        changed: true,
        calculationImpact: { kind: 'cells', cells: [{ sheetId: 'alpha', key: 'A1' }, { sheetId: 'alpha', key: 'B2' }] },
        persistence: { kind: 'write-cells', writes: [persistenceWrite('alpha', a1, 'old', null), persistenceWrite('alpha', b2, null, prepareUserFormula('=@Beta!A[1]', workbook, 'alpha'))] },
        inverse: { kind: 'write-cells', writes: [write('alpha', a1, 'old'), write('alpha', b2, '')] },
      },
    });
    if (result.ok) {
      expect(cellRawContent(result.value.nextWorkbook.documents.alpha, 'A1')).toBeUndefined();
      expect(cellRawContent(result.value.nextWorkbook.documents.alpha, 'B2')).toBe(prepareUserFormula('=@Beta!A[1]', workbook, 'alpha'));
    }
  });

  it('rejects incompatible literals atomically on model-bound columns while allowing blanks and formulas', () => {
    const sheet = {
      ...sheetDocument({ id: 'typed', name: 'Typed', rowCount: 2, columnCount: 2, cells: { A1: '1', A2: '2' } }),
      modelId: 'model',
      modelColumnBindings: { quantity: 'typed:column:1' },
    };
    const typedWorkbook = {
      ...workbookWithSheets([sheet]),
      dataModels: { model: { id: 'model', name: 'Model', columns: [
        { id: 'quantity', name: 'Quantity', kind: 'manual' as const, type: 'int' as const },
      ] } },
    };
    const a1 = cellIdentityAt(sheet.content, 'A1')!;
    const a2 = cellIdentityAt(sheet.content, 'A2')!;

    expect(applyWorkbookOperation(typedWorkbook, {
      kind: 'write-cells', operationId: 'invalid-batch', writes: [write(sheet.id, a1, '3'), write(sheet.id, a2, 'three')],
    })).toEqual({ ok: false, reason: 'invalid-cell-type' });
    expect(applyWorkbookOperation(typedWorkbook, {
      kind: 'write-cells', operationId: 'blank', writes: [write(sheet.id, a1, '')],
    })).toMatchObject({ ok: true, value: { changed: true } });
    expect(applyWorkbookOperation(typedWorkbook, {
      kind: 'write-cells', operationId: 'formula', writes: [write(sheet.id, a1, '=1.5')],
    })).toMatchObject({ ok: true, value: { changed: true } });
  });

  it('applies changed cells across sheets in one transaction and its inverse restores exact raw content', () => {
    const fixture = workbookWithSheets([
      sheetDocument({ id: 'alpha', name: 'Alpha', cells: { A1: ' old value ' } }),
      sheetDocument({ id: 'beta', name: 'Beta' }),
    ]);
    const existing = prepareUserFormula('=@Alpha!A[1]', fixture, 'beta');
    const source = workbookWithSheets([
      fixture.documents.alpha,
      sheetDocument({ id: 'beta', name: 'Beta', cells: { B2: existing } }),
    ]);
    const alphaA1 = cellIdentityAt(source.documents.alpha.content, 'A1')!;
    const betaB2 = cellIdentityAt(source.documents.beta.content, 'B2')!;
    const result = applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'cross-sheet',
      writes: [write('alpha', alphaA1, '=@Beta!B[2]'), write('beta', betaB2, '')],
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        calculationImpact: { kind: 'cells', cells: [{ sheetId: 'alpha', key: 'A1' }, { sheetId: 'beta', key: 'B2' }] },
        affected: { sheetIds: ['alpha', 'beta'], cells: [{ sheetId: 'alpha', cell: alphaA1 }, { sheetId: 'beta', cell: betaB2 }] },
        persistence: { kind: 'write-cells', writes: [
          persistenceWrite('alpha', alphaA1, ' old value ', prepareUserFormula('=@Beta!B[2]', source, 'alpha')),
          persistenceWrite('beta', betaB2, existing, null),
        ] },
        inverse: { kind: 'write-cells', writes: [
          write('alpha', alphaA1, ' old value '),
          write('beta', betaB2, existing),
        ] },
      },
    });
    if (!result.ok || result.value.inverse?.kind !== 'write-cells') return;

    const restored = applyStoredCellWrites(result.value.nextWorkbook, result.value.inverse.writes);
    expect(restored).toMatchObject({ ok: true, value: { nextWorkbook: source } });
  });

  it('records independent serializable state transitions for successive edits', () => {
    const source = workbookWithSheets([sheetDocument({ id: 'alpha', name: 'Alpha', cells: { A1: ' original ' } })]);
    const cell = cellIdentityAt(source.documents.alpha.content, 'A1')!;
    const first = applyWorkbookOperation(source, { kind: 'write-cells', operationId: 'first', writes: [write('alpha', cell, '=1+1')] });
    if (!first.ok || first.value.persistence?.kind !== 'write-cells') throw new Error('Expected first cell transition.');
    const firstPersistence = structuredClone(first.value.persistence);
    const second = applyWorkbookOperation(first.value.nextWorkbook, { kind: 'write-cells', operationId: 'second', writes: [write('alpha', cell, '')] });

    expect(first.value.persistence).toEqual(firstPersistence);
    expect(second).toMatchObject({ ok: true, value: { persistence: { kind: 'write-cells', writes: [persistenceWrite('alpha', cell, prepareUserFormula('=1+1', source, 'alpha'), null)] } } });
    expect(JSON.parse(JSON.stringify(first.value.persistence))).toEqual(first.value.persistence);
  });

  it('replays a full content transaction only when every current value matches', () => {
    const source = workbookWithSheets([
      sheetDocument({ id: 'alpha', name: 'Alpha', cells: { A1: 'old' } }),
      sheetDocument({ id: 'beta', name: 'Beta', cells: { B2: '=@alpha!A[1]' } }),
    ]);
    const alphaA1 = cellIdentityAt(source.documents.alpha.content, 'A1')!;
    const betaB2 = cellIdentityAt(source.documents.beta.content, 'B2')!;
    const applied = applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'original',
      writes: [write('alpha', alphaA1, 'new'), write('beta', betaB2, '')],
    });
    if (!applied.ok || applied.value.persistence?.kind !== 'write-cells') throw new Error('Expected persisted cell writes.');

    const restored = replayCellPersistenceWrites(applied.value.nextWorkbook, applied.value.persistence.writes, 'after');
    expect(restored).toMatchObject({ ok: true, value: { nextWorkbook: source } });

    const modified = applyWorkbookOperation(applied.value.nextWorkbook, {
      kind: 'write-cells', operationId: 'intervening', writes: [write('alpha', alphaA1, 'later')],
    });
    if (!modified.ok) throw new Error('Expected intervening write.');
    expect(replayCellPersistenceWrites(modified.value.nextWorkbook, applied.value.persistence.writes, 'after'))
      .toEqual({ ok: false, reason: 'invalid-cell' });
    expect(cellRawContent(modified.value.nextWorkbook.documents.alpha, 'A1')).toBe('later');
  });

  it('omits effective no-op writes and emits nothing when every write is a no-op', () => {
    const source = workbookWithSheets([sheetDocument({ id: 'alpha', name: 'Alpha', cells: { A1: 'same' } }), beta]);
    const alphaA1 = cellIdentityAt(source.documents.alpha.content, 'A1')!;
    const alphaB2 = cellIdentityAt(source.documents.alpha.content, 'B2')!;
    const betaA1 = cellIdentityAt(source.documents.beta.content, 'A1')!;
    const mixed = applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'mixed-no-ops',
      writes: [write('alpha', alphaA1, 'same'), write('alpha', alphaB2, ''), write('beta', betaA1, 'changed')],
    });
    expect(mixed).toMatchObject({
      ok: true,
      value: {
        persistence: { kind: 'write-cells', writes: [persistenceWrite('beta', betaA1, null, 'changed')] },
        inverse: { kind: 'write-cells', writes: [write('beta', betaA1, '')] },
        calculationImpact: { kind: 'cells', cells: [{ sheetId: 'beta', key: 'A1' }] },
      },
    });

    const noOps = applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'all-no-ops',
      writes: [write('alpha', alphaA1, 'same'), write('alpha', alphaB2, '')],
    });
    expect(noOps).toMatchObject({
      ok: true,
      value: { nextWorkbook: source, changed: false, persistence: undefined, inverse: undefined, calculationImpact: { kind: 'none' } },
    });
  });

  it('rejects any invalid batch target before changing a valid target', () => {
    const source = workbookWithSheets([alpha, beta]);
    const result = applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'write-2',
      writes: [write('alpha', cellIdentityAt(alpha.content, 'A1')!, 'valid'), write('alpha', { rowId: 'missing', columnId: 'missing' }, 'invalid')],
    });
    expect(result).toEqual({ ok: false, reason: 'invalid-cell' });
    expect(source).toEqual(workbookWithSheets([alpha, beta]));
  });

  it.each([
    ['duplicate target', (source: Workbook) => {
      const cell = cellIdentityAt(source.documents.alpha.content, 'A1')!;
      return [write('alpha', cell, 'one'), write('alpha', cell, 'two')];
    }, 'duplicate-cell'],
    ['foreign cell identity', (source: Workbook) => [
      write('beta', cellIdentityAt(source.documents.alpha.content, 'A1')!, 'invalid'),
    ], 'invalid-cell'],
    ['unknown sheet after a valid target', (source: Workbook) => [
      write('alpha', cellIdentityAt(source.documents.alpha.content, 'A1')!, 'valid'),
      write('missing', { rowId: 'missing-row', columnId: 'missing-column' }, 'invalid'),
    ], 'unknown-sheet'],
  ])('rejects $label without changing any sheet', (_label, writes, reason) => {
    const source = workbookWithSheets([alpha, beta]);
    const before = structuredClone(source);
    expect(applyWorkbookOperation(source, {
      kind: 'write-cells', operationId: 'invalid-workbook-transaction', writes: writes(source),
    })).toEqual({ ok: false, reason });
    expect(source).toEqual(before);
  });

  it('uses plain serializable operation and persistence shapes', () => {
    const operation = {
      kind: 'write-cells', operationId: 'write-3',
      writes: [write('alpha', cellIdentityAt(alpha.content, 'A1')!, 'value')],
    } satisfies WorkbookOperation;
    const result = applyWorkbookOperation(workbook, operation);
    expect(JSON.parse(JSON.stringify(operation))).toEqual(operation);
    if (result.ok) expect(JSON.parse(JSON.stringify(result.value.persistence))).toEqual(result.value.persistence);
  });

  it.each([
    ['unknown sheet', { kind: 'delete-sheet', operationId: 'delete', sheetId: 'missing' } satisfies WorkbookOperation, 'unknown-sheet'],
    ['invalid cell', { kind: 'write-cells', operationId: 'write', writes: [write('alpha', { rowId: 'missing', columnId: 'missing' }, 'x')] } satisfies WorkbookOperation, 'invalid-cell'],
    ['empty name', { kind: 'rename-sheet', operationId: 'rename', sheetId: 'alpha', name: ' ' } satisfies WorkbookOperation, 'empty-sheet-name'],
    ['duplicate name', { kind: 'rename-sheet', operationId: 'rename', sheetId: 'alpha', name: 'Beta' } satisfies WorkbookOperation, 'duplicate-sheet-name'],
  ])('rejects $label operation without mutating input', (_label, action, reason) => {
    const before: Workbook = structuredClone(workbook);
    expect(applyWorkbookOperation(workbook, action)).toEqual({ ok: false, reason });
    expect(workbook).toEqual(before);
  });

  it.each([
    ['duplicate row id', { kind: 'append-row', sheetId: 'alpha', rowId: alpha.content.rows[0] } satisfies BackendWorkbookReconciliation, 'duplicate-row-id'],
    ['duplicate column id', { kind: 'append-column', sheetId: 'alpha', columnId: alpha.content.columns[0] } satisfies BackendWorkbookReconciliation, 'duplicate-column-id'],
  ])('rejects $label reconciliation without mutating input', (_label, action, reason) => {
    const before: Workbook = structuredClone(workbook);
    expect(applyBackendWorkbookReconciliation(workbook, action)).toEqual({ ok: false, reason });
    expect(workbook).toEqual(before);
  });

  it.each([
    ['an unknown visual scale sheet', { kind: 'set-sheet-visual-scale', operationId: 'scale', sheetId: 'missing', visualScale: 1 } satisfies WorkbookOperation, 'unknown-sheet'],
    ['an invalid visual scale', { kind: 'set-sheet-visual-scale', operationId: 'scale', sheetId: 'alpha', visualScale: Infinity } satisfies WorkbookOperation, 'invalid-visual-scale'],
    ['an unknown axis-size sheet', { kind: 'write-axis-sizes', operationId: 'sizes', sheetId: 'missing', writes: [] } satisfies WorkbookOperation, 'unknown-sheet'],
    ['an invalid axis-size identity', { kind: 'write-axis-sizes', operationId: 'sizes', sheetId: 'alpha', writes: [{ axis: 'row', axisId: 'missing', size: 20 }] } satisfies WorkbookOperation, 'invalid-axis-size'],
    ['an unknown z-order sheet', { kind: 'change-sheet-z-order', operationId: 'z', sheetId: 'missing', direction: 'top' } satisfies WorkbookOperation, 'unknown-sheet'],
  ])('rejects remaining invalid operation boundaries', (_label, action, reason) => {
    expect(applyWorkbookOperation(workbook, action as WorkbookOperation)).toEqual({ ok: false, reason });
  });

  it('rejects reconciliation for an unknown sheet', () => {
    expect(applyBackendWorkbookReconciliation(workbook, { kind: 'append-row', sheetId: 'missing', rowId: 'row' }))
      .toEqual({ ok: false, reason: 'unknown-sheet' });
  });

  it('leaves unchanged frame, scale, axis, and z-order operations as no-ops', () => {
    const rowId = alpha.content.rows[0]!;
    const unchanged = [
      { kind: 'move-sheet-frame', operationId: 'move', sheetId: 'alpha', position: alpha.frame.position },
      { kind: 'resize-sheet-frame', operationId: 'resize', sheetId: 'alpha', position: alpha.frame.position, size: alpha.frame.size },
      { kind: 'set-sheet-visual-scale', operationId: 'scale', sheetId: 'alpha', visualScale: alpha.frame.visualScale },
      { kind: 'write-axis-sizes', operationId: 'axis', sheetId: 'alpha', writes: [{ axis: 'row', axisId: rowId, size: null }] },
      { kind: 'change-sheet-z-order', operationId: 'z', sheetId: 'alpha', direction: 'bottom' },
    ] satisfies WorkbookOperation[];
    for (const operation of unchanged) {
      expect(applyWorkbookOperation(workbook, operation)).toMatchObject({ ok: true, value: { changed: false, nextWorkbook: workbook } });
    }
  });
});



it('rejects wrong temporal literals atomically and diagnoses formula results live through replay', () => {
  const sheet = { ...sheetDocument({ id: 'typed', name: 'Typed', rowCount: 2, columnCount: 2, cells: { A1: '@date:2026-01-01', B1: '@date:2026-01-02' } }),
    modelId: 'model', modelColumnBindings: { day: 'typed:column:1' } };
  const workbook = { ...workbookWithSheets([sheet]), dataModels: { model: { id: 'model', name: 'Model', columns: [
    { id: 'day', name: 'Day', kind: 'manual' as const, type: 'date' as const },
  ] } } };
  const a1 = cellIdentityAt(sheet.content, 'A1')!;
  const b1 = cellIdentityAt(sheet.content, 'B1')!;
  const apply = (source: Workbook, writes: CellWrite[]) => applyWorkbookOperation(source, { kind: 'write-cells', operationId: 'write', writes });
  expect(apply(workbook, [write('typed', a1, '@datetime:2026-01-01 12:00'), write('typed', b1, '123')]))
    .toEqual({ ok: false, reason: 'invalid-cell-type' });
  expect(cellRawContent(workbook.documents.typed, 'B1')).toBe('@date:2026-01-02');

  const saved = apply(workbook, [write('typed', a1, '=@B[1]')]);
  expect(saved.ok).toBe(true);
  if (!saved.ok || saved.value.persistence?.kind !== 'write-cells') throw new Error('formula not saved');
  const persistence = saved.value.persistence.writes;
  expect(evaluateFormulaCells(calculationProjection(saved.value.nextWorkbook)).typed.A1).toMatchObject({ kind: 'date' });
  const undone = replayCellPersistenceWrites(saved.value.nextWorkbook, persistence, 'after');
  if (!undone.ok) throw new Error('undo failed');
  const changed = apply(undone.value.nextWorkbook, [write('typed', b1, '123')]);
  if (!changed.ok) throw new Error('dependency change failed');
  const redone = replayCellPersistenceWrites(changed.value.nextWorkbook, persistence, 'before');
  expect(redone.ok).toBe(true);
  if (!redone.ok) throw new Error('redo failed');
  expect(cellRawContent(redone.value.nextWorkbook.documents.typed, 'A1')).toBe(persistence[0].afterRaw);
  expect(evaluateFormulaCells(calculationProjection(redone.value.nextWorkbook)).typed.A1).toMatchObject({ kind: 'error', error: '#VALUE!' });
});
