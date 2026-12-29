import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { useLifecycleSettlement } from './useLifecycleSettlement';
import { useSavedSheetAutosave } from './useSavedSheetAutosave';

const before = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
const proposal = { ...before, manifest: { ...before.manifest, revision: 1 } };

it('settles offline locally and retains result metadata without fabricating a receipt', async () => {
  const current = { current: before };
  const setWorkbook = vi.fn((workbook) => { current.current = workbook; });
  const autosave = {} as ReturnType<typeof useSavedSheetAutosave>;
  const success = vi.fn();
  const publication = vi.fn();
  const { result } = renderHook(() => useLifecycleSettlement({ autosaveEnabled: false, current, setWorkbook, autosave, resetHistory: vi.fn(), reload: async () => undefined }));
  let completion!: ReturnType<typeof result.current.submit>;
  act(() => { completion = result.current.submit(before, { ok: true, value: proposal, metadata: 'retained' }, success, publication); });
  expect(await completion).toEqual({ ok: true, value: proposal, metadata: 'retained' });
  expect(success).toHaveBeenCalledWith(proposal);
  expect(publication).toHaveBeenCalledWith(before, proposal, 'optimistic');
});
