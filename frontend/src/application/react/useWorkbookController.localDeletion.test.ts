import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deletionFixture, endpointContents } from '@test-support/recordDeletionFixture';
import { useWorkbookController } from '@test-support/testWorkbookController';

describe('model record deletion with an injected adapter', () => {
  it.each([false, true])('restores exact endpoints when sorting is %s', async (sorting) => {
    const { initial, rowId } = deletionFixture(sorting);
    const { result } = renderHook(() => useWorkbookController({ initialWorkbook: initial }));
    await act(async () => {
      expect((await result.current.commands.deleteRow('sheet', rowId).completion).ok).toBe(true);
    });
    const deleted = endpointContents(result.current.workbook);
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.commands.undo());
    await waitFor(() => expect(result.current.canRedo).toBe(true));
    expect(endpointContents(result.current.workbook)).toEqual(endpointContents(initial));
    act(() => result.current.commands.redo());
    await waitFor(() => expect(endpointContents(result.current.workbook)).toEqual(deleted));
  });
});
