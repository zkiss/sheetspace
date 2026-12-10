import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { sheetDocument } from '@test-support/workbookFactories';
import { cellIdentityAt } from '@workbook/core/cellIdentity';
import { useWorkspaceHistoryReveal } from './useWorkspaceHistoryReveal';

describe('content history reveal destination', () => {
  it('reports the destination even inside canvas bounds and only once per feedback', () => {
    const sheet = sheetDocument({ id: 'history', name: 'History' });
    const cell = cellIdentityAt(sheet.content, 'A1')!;
    const feedback = {
      identity: 'one', affected: { sheetIds: [sheet.id], cells: [] }, before: [],
      after: [{ sheetId: sheet.id, ...cell, raw: null, display: null }],
    };
    const navigateToTarget = vi.fn();
    const reveal = vi.fn();
    const controller = {
      workspaceSurfaceSize: { width: 1000, height: 1000 },
      workspaceSurfaceRef: { current: document.createElement('div') },
      viewport: { x: 0, y: 0, scale: 1 },
      navigateToTarget,
    };
    const { rerender } = renderHook(() => useWorkspaceHistoryReveal(feedback, false, [sheet], {}, controller, reveal));
    rerender();
    expect(reveal).toHaveBeenCalledOnce();
    expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ sheetId: sheet.id, outsideViewport: false }));
    expect(navigateToTarget).not.toHaveBeenCalled();
  });
});

it.each([true, false])('delays an after-edit reveal and navigates only for an offscreen cell (%s)', (outside) => {
  const base = sheetDocument({ id: 'history', name: 'History' });
  const sheet = outside ? { ...base, frame: { ...base.frame, position: { x: 1500, y: 0 } } } : base;
  const cell = cellIdentityAt(sheet.content, 'A1')!;
  const feedback = { identity: 'edit', affected: { sheetIds: [sheet.id], cells: [] }, before: [], after: [{ sheetId: sheet.id, ...cell, raw: '42', display: '42' }] };
  const navigateToTarget = vi.fn();
  const controller = { workspaceSurfaceSize: { width: 1000, height: 1000 }, workspaceSurfaceRef: { current: null }, viewport: { x: 0, y: 0, scale: 1 }, navigateToTarget };
  const { rerender } = renderHook(({ editing }) => useWorkspaceHistoryReveal(feedback, editing, [sheet], {}, controller), { initialProps: { editing: true } });
  expect(navigateToTarget).not.toHaveBeenCalled();
  rerender({ editing: false });
  if (outside) {
    expect(navigateToTarget).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ left: expect.any(Number) }), { preserveVisibleAxes: true });
    expect(navigateToTarget.mock.calls[0][0].left).toBeGreaterThan(1000);
  } else expect(navigateToTarget).not.toHaveBeenCalled();
});

it('does not consume a history reveal before the changed cell is available', () => {
  const sheet = sheetDocument({ id: 'history', name: 'History' });
  const cell = cellIdentityAt(sheet.content, 'A1')!;
  const feedback = { identity: 'late-sheet', affected: { sheetIds: [sheet.id], cells: [] }, before: [], after: [{ sheetId: sheet.id, ...cell, raw: '42', display: '42' }] };
  const controller = { workspaceSurfaceSize: { width: 1000, height: 1000 }, workspaceSurfaceRef: { current: null }, viewport: { x: 0, y: 0, scale: 1 }, navigateToTarget: vi.fn() };
  const reveal = vi.fn();
  const { rerender } = renderHook(({ visible }) => useWorkspaceHistoryReveal(feedback, false, [visible], {}, controller, reveal), {
    initialProps: { visible: { ...sheet, content: { ...sheet.content, rows: ['different-row'] } } },
  });
  expect(reveal).not.toHaveBeenCalled();
  rerender({ visible: sheet });
  expect(reveal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sheetId: sheet.id }));
});
