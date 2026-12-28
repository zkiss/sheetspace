import { describe, expect, it } from 'vitest';
import { getSheetCellDisplayText, gridCellKeyboardAction } from './sheetGridModel';

describe('sheet grid model', () => {
  it('prefers evaluated formula display text over raw content and displays empty cells', () => {
    expect(getSheetCellDisplayText('=SUM(@A[1])', { kind: 'number', value: 12 })).toBe('12');
    expect(getSheetCellDisplayText('Raw value')).toBe('Raw value');
    expect(getSheetCellDisplayText(undefined)).toBe('');
  });

  it('uses the resolved number format for raw content and formula values', () => {
    const percent = { kind: 'percent', precision: 1 } as const;
    expect(getSheetCellDisplayText('1.25', undefined, percent)).toBe('125.0%');
    expect(getSheetCellDisplayText('=@A[1]', { kind: 'number', value: 1.25 }, percent)).toBe('125.0%');
  });

  it('maps active cell keyboard input to spreadsheet intents', () => {
    expect(
      gridCellKeyboardAction({
        altKey: false,
        ctrlKey: false,
        isActive: true,
        isCellTarget: true,
        key: 'ArrowRight',
        metaKey: false,
      }),
    ).toEqual({ kind: 'navigate', request: { key: 'ArrowRight', command: false, shift: false } });
    expect(
      gridCellKeyboardAction({
        altKey: false,
        ctrlKey: false,
        isActive: true,
        isCellTarget: true,
        key: 'Delete',
        metaKey: false,
      }),
    ).toEqual({ kind: 'clear-cell' });
    expect(
      gridCellKeyboardAction({
        altKey: false,
        ctrlKey: false,
        isActive: true,
        isCellTarget: true,
        key: 'x',
        metaKey: false,
      }),
    ).toEqual({ kind: 'start-edit', initialValue: 'x' });

    const base = {
      altKey: false,
      ctrlKey: false,
      isActive: true,
      isCellTarget: true,
      metaKey: false,
    };
    expect(gridCellKeyboardAction({ ...base, key: 'Enter' })).toEqual({ kind: 'start-edit' });
    expect(gridCellKeyboardAction({ ...base, key: 'F2' })).toEqual({ kind: 'start-edit' });
    expect(gridCellKeyboardAction({ ...base, key: 'ArrowLeft' })).toEqual({ kind: 'navigate', request: { key: 'ArrowLeft', command: false, shift: false } });
    expect(gridCellKeyboardAction({ ...base, key: 'ArrowUp' })).toEqual({ kind: 'navigate', request: { key: 'ArrowUp', command: false, shift: false } });
    expect(gridCellKeyboardAction({ ...base, key: 'ArrowDown' })).toEqual({ kind: 'navigate', request: { key: 'ArrowDown', command: false, shift: false } });
    expect(gridCellKeyboardAction({ ...base, key: 'Backspace' })).toEqual({ kind: 'clear-cell' });
    expect(gridCellKeyboardAction({ ...base, key: 'Escape' })).toEqual({ kind: 'none' });
  });

  it('ignores inactive cells, nested editor events, and unrelated modified commands', () => {
    const inactive = {
      altKey: false,
      ctrlKey: false,
      isActive: false,
      isCellTarget: true,
      key: 'Enter',
      metaKey: false,
    };

    expect(gridCellKeyboardAction(inactive)).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...inactive, isActive: true, isCellTarget: false })).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...inactive, isActive: true, ctrlKey: true })).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...inactive, isActive: true, altKey: true })).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...inactive, isActive: true, metaKey: true })).toEqual({ kind: 'none' });
  });

  it('routes keyboard navigation modifiers through the navigation model', () => {
    const base = { altKey: false, ctrlKey: false, isActive: true, isCellTarget: true, metaKey: false };
    expect(gridCellKeyboardAction({ ...base, key: 'Home', shiftKey: true })).toEqual(
      { kind: 'navigate', request: { key: 'Home', command: false, shift: true } },
    );
    expect(gridCellKeyboardAction({ ...base, key: 'ArrowDown', ctrlKey: true })).toEqual(
      { kind: 'navigate', request: { key: 'ArrowDown', command: true, shift: false } },
    );
    expect(gridCellKeyboardAction({ ...base, key: 'Tab', shiftKey: true })).toEqual(
      { kind: 'navigate', request: { key: 'Tab', command: false, shift: true } },
    );
    expect(gridCellKeyboardAction({ ...base, key: 'Enter', shiftKey: true })).toEqual(
      { kind: 'navigate', request: { key: 'Enter', command: false, shift: true } },
    );
  });

  it('leaves command-modified traversal shortcuts to the browser', () => {
    const base = { altKey: false, ctrlKey: false, isActive: true, isCellTarget: true, metaKey: false };

    expect(gridCellKeyboardAction({ ...base, key: 'Tab', ctrlKey: true })).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...base, key: 'Tab', metaKey: true, shiftKey: true })).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...base, key: 'Enter', ctrlKey: true, shiftKey: true })).toEqual({ kind: 'none' });
    expect(gridCellKeyboardAction({ ...base, key: 'Enter', metaKey: true, shiftKey: true })).toEqual({ kind: 'none' });
  });
});
