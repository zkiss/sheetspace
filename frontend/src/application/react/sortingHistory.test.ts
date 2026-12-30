import { expect, it, vi } from 'vitest';
import { ContentHistory } from '@application/core/contentHistory';
import { FormulaCalculation } from '@calculation/formulaCalculation';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { createSortingHistory } from './sortingHistory';

it.each(['stale', 'persistence-failed', 'superseded'] as const)('preserves the semantic history cursor on %s replay', async (outcome) => {
  const sheet = sheetDocument({ id: 's', name: 'Source', rowCount: 2, columnCount: 1 });
  const before = workbookWithSheets([sheet]);
  const after = structuredClone(before);
  after.documents.s!.content.rows.reverse();
  const history = new ContentHistory();
  history.recordSemantic(before, after);
  const transaction = history.peekUndo()!;
  const reportReplayFailure = vi.fn(), publishReplay = vi.fn(), publish = vi.fn();
  const submit: Parameters<typeof createSortingHistory>[0]['submit'] = (transform, success) => {
    const live = structuredClone(after);
    if (outcome === 'stale') live.documents.s!.content.rows.reverse();
    const candidate = transform(live);
    if (outcome === 'superseded' && candidate.ok) {
      history.record([{ sheetId: 's', rowId: sheet.content.rows[0]!, columnId: sheet.content.columns[0]!, beforeRaw: null, afterRaw: 'newer' }], { sheetIds: ['s'], cells: [] });
      success(live, candidate.value);
    }
    const result = outcome === 'persistence-failed' ? { ok: false as const, reason: 'persistence-failed' as const } : candidate;
    return { result, completion: Promise.resolve(result) };
  };
  const owner = createSortingHistory({ history, submit, calculation: new FormulaCalculation(), publish, publishReplay, reportReplayFailure });
  owner.replay(transaction, 'undo');
  await Promise.resolve();
  if (outcome !== 'superseded') {
    expect(history.peekUndo()?.identity).toBe(transaction.identity);
    expect(reportReplayFailure).toHaveBeenLastCalledWith(outcome === 'stale' ? 'stale-history' : 'history-save-failed');
  } else expect(history.peekUndo()?.identity).not.toBe(transaction.identity);
  expect(history.canRedo).toBe(false);
  expect(publishReplay).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});
