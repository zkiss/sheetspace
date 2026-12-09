import { useState } from 'react';
import { testRect } from '@test-support/domGeometry';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FormulaReferenceResolver } from '@workbook/formula/reference';
import { FormulaEditorPanel } from './FormulaEditorPanel';
import { keymap, type Binding } from '@shared/keyboard/keymap';
import type { CellInputMode } from '@application/core/cellInputPreparation';
import userEvent from '@testing-library/user-event';

const resolver: FormulaReferenceResolver = {
  currentSheetId: 'sheet', sheetByQualifier: () => undefined, coordinateAt: () => undefined, addressOf: () => undefined,
};

function setup(mode: 'light' | 'heavy' | 'model') {
  const apply = vi.fn(); const cancel = vi.fn(); const commit = vi.fn(); const parent = vi.fn();
  function Editor() {
    const [raw, setRaw] = useState('=S');
    return <div onKeyDown={parent}><FormulaEditorPanel ariaLabel="Formula" autoFocus cellMode={mode === 'model' ? undefined : mode} onApply={apply} onCancel={cancel} onCommitAndNavigate={commit} onRawChange={setRaw} raw={raw} resolver={resolver} sheetNames={[]} /></div>;
  }
  render(<Editor />);
  const input = screen.getByLabelText('Formula') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: '=SU' } });
  return { input, apply, cancel, commit, parent };
}

describe('formula completion keyboard handling', () => {
  it.each(['light', 'heavy'] as const)('reaches and changes input type from the %s editor without committing or changing the draft', async (mode) => {
    const user = userEvent.setup();
    const commit = vi.fn(); const apply = vi.fn(); const leave = vi.fn(); const change = vi.fn();
    function Editor() {
      const [raw, setRaw] = useState('=SUM(');
      const [inputMode, setInputMode] = useState<CellInputMode>('auto');
      return <FormulaEditorPanel ariaLabel="Formula" autoFocus cellMode={mode} inputMode={inputMode}
        onInputModeChange={(value) => { change(value); setInputMode(value); }} onRawChange={setRaw} raw={raw}
        onApply={apply} onCancel={() => {}} onFocusLeave={leave} onCommitAndNavigate={commit} resolver={resolver} sheetNames={[]} />;
    }
    render(<Editor />);
    const input = screen.getByLabelText('Formula');
    const select = screen.getByRole('combobox', { name: 'Input type' });
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription('(Alt+↑)');
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(select).toHaveFocus();
    await user.selectOptions(select, 'date');
    expect(change).toHaveBeenCalledWith('date');
    expect(input).toHaveValue('=SUM(');
    expect(commit).not.toHaveBeenCalled(); expect(apply).not.toHaveBeenCalled(); expect(leave).not.toHaveBeenCalled();
    await user.tab();
    expect(input).toHaveFocus();
    if (mode === 'light') {
      await user.tab();
      expect(commit).toHaveBeenCalledWith({ key: 'Tab', shift: false });
    } else {
      await user.tab();
      expect(input).toHaveValue('  =SUM(');
      expect(commit).not.toHaveBeenCalled();
    }
  });
  it('uses rebound completion and navigation actions and displays their bindings', () => {
    const map = keymap as unknown as Record<string, Binding>;
    const originals = { ...map };
    try {
      map['completion-next'] = [{ key: 'F6' }];
      map['completion-previous'] = [{ key: 'F5' }];
      map['completion-accept'] = [{ key: 'F7' }];
      map['completion-dismiss'] = [{ key: 'F8' }];
      map['editor-commit-previous'] = [{ key: 'F9' }];
      const { input, commit } = setup('light');
      expect(screen.getByText(/F5 \/ F6 select · F7 accepts selection · F8 dismisses/)).toBeInTheDocument();
      fireEvent.keyDown(input, { key: 'F6' });
      expect(screen.getByRole('option', { selected: true })).toHaveTextContent('SUM');
      fireEvent.keyDown(input, { key: 'F6' });
      expect(screen.getByRole('option', { selected: true })).toHaveTextContent('SUMIF');
      fireEvent.keyDown(input, { key: 'F5' });
      expect(screen.getByRole('option', { selected: true })).toHaveTextContent(/^SUM$/);
      fireEvent.keyDown(input, { key: 'F7' });
      expect(input).toHaveValue('=SUM');
      expect(commit).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'F9' });
      expect(commit).toHaveBeenCalledWith({ key: 'Tab', shift: true });
      fireEvent.change(input, { target: { value: '=SU' } });
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
      fireEvent.keyDown(input, { key: 'F5' });
      expect(screen.getByRole('option', { selected: true })).toHaveTextContent('SUMIF');
      fireEvent.keyDown(input, { key: 'F8', shiftKey: true });
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      fireEvent.keyDown(input, { key: 'F8' });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    } finally { Object.assign(map, originals); }
  });

  it.each(['MacIntel', 'Linux x86_64'])('uses only the native primary modifier on %s', (platform) => {
    const platformMock = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    try {
      const { input, apply, cancel } = setup('model');
      const native = platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true };
      const wrong = platform.startsWith('Mac') ? { ctrlKey: true } : { metaKey: true };
      fireEvent.keyDown(input, { key: 'Enter', ...wrong });
      expect(apply).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Enter', ...native, shiftKey: true });
      expect(apply).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Escape', ...wrong });
      expect(cancel).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Escape', ...native, shiftKey: true });
      expect(apply).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Enter', ...native });
      fireEvent.keyDown(input, { key: 'Escape', ...native });
      expect(apply).toHaveBeenCalledOnce(); expect(cancel).toHaveBeenCalledOnce();
    } finally { platformMock.mockRestore(); }
  });

  it.each([
    ['editor-commit-down', { key: 'Enter', shift: false }],
    ['editor-commit-next', { key: 'Tab', shift: false }],
    ['editor-commit-previous', { key: 'Tab', shift: true }],
  ] as const)('translates rebound %s to its navigation payload', (action, payload) => {
    const map = keymap as unknown as Record<string, Binding>;
    const original = map[action];
    try {
      map[action] = [{ key: 'F9' }];
      const { input, commit, apply, cancel, parent } = setup('light');
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument();
      fireEvent.keyDown(input, { key: 'F9', altKey: true });
      expect(commit).not.toHaveBeenCalled();
      parent.mockClear();
      expect(fireEvent.keyDown(input, { key: 'F9' })).toBe(false);
      expect(commit).toHaveBeenCalledOnce(); expect(commit).toHaveBeenCalledWith(payload);
      expect(input).toHaveValue('=SU');
      expect(apply).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled(); expect(parent).not.toHaveBeenCalled();
    } finally { map[action] = original; }
  });

  it.each(['MacIntel', 'Linux x86_64'])('opens completion only with the native unmodified primary chord on %s', (platform) => {
    const platformMock = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    try {
      const { input } = setup('model');
      const native = platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true };
      const wrong = platform.startsWith('Mac') ? { ctrlKey: true } : { metaKey: true };
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ...wrong });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ...native, shiftKey: true });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ...native });
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ...wrong });
      expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument();
      fireEvent.keyDown(input, { key: ' ', code: 'Space', ...native, altKey: true });
      expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument();
    } finally { platformMock.mockRestore(); }
  });

  it('separates rebound completion dismissal from light editor cancellation', () => {
    const map = keymap as unknown as Record<string, Binding>;
    const originals = { ...map };
    try {
      map['completion-dismiss'] = [{ key: 'F8' }];
      map['editor-close'] = [{ key: 'F9' }];
      const { input, cancel } = setup('light');
      fireEvent.keyDown(input, { key: 'F8' });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(cancel).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'F8' });
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(cancel).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'F9' });
      expect(cancel).toHaveBeenCalledOnce();
    } finally { Object.assign(map, originals); }
  });

  it('uses the rebound close action, not completion dismissal, for read-only editors and hints', () => {
    const map = keymap as unknown as Record<string, Binding>;
    const originals = { ...map }; const cancel = vi.fn();
    try {
      map['completion-dismiss'] = [{ key: 'F8' }];
      map['editor-close'] = [{ key: 'F9' }];
      render(<FormulaEditorPanel ariaLabel="Formula" readOnly onApply={vi.fn()} onCancel={cancel} onRawChange={vi.fn()} raw="=SU" resolver={resolver} sheetNames={[]} />);
      const input = screen.getByLabelText('Formula');
      expect(screen.getByRole('button', { name: 'Close formula' })).toHaveAttribute('title', expect.stringContaining('F9'));
      expect(screen.getByRole('button', { name: 'Close formula' })).not.toHaveAttribute('title', expect.stringContaining('F8'));
      fireEvent.keyDown(input, { key: 'F8' });
      expect(cancel).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'F9' });
      expect(cancel).toHaveBeenCalledOnce();
    } finally { Object.assign(map, originals); }
  });

  it.each(['light', 'heavy', 'model'] as const)('accepts a selected completion in %s with Enter or Tab', (mode) => {
    const { input, apply, cancel, commit, parent } = setup(mode);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return 1; });
    for (const key of ['Enter', 'Tab']) {
      if (key === 'Tab') { fireEvent.change(input, { target: { value: '=SU' } }); fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true }); }
      input.setSelectionRange(3, 3);
      expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(false);
      expect(input.selectionStart).toBe(3);
      expect(fireEvent.keyDown(input, { key })).toBe(false);
      act(() => { for (const callback of frames.splice(0)) callback(0); });
      expect(input).toHaveValue('=SUM');
      expect(input.selectionStart).toBe(4);
      expect(input).toHaveFocus();
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    }
    expect(apply).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(parent).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it.each(['light', 'heavy', 'model'] as const)('dismisses selected and unselected suggestions before normal Escape in %s', (mode) => {
    const { input, cancel } = setup(mode);
    input.setSelectionRange(1, 2);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('=SU'); expect(input.selectionStart).toBe(1); expect(input.selectionEnd).toBe(2); expect(input).toHaveFocus();
    expect(cancel).not.toHaveBeenCalled(); expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(cancel).toHaveBeenCalledTimes(mode === 'light' ? 1 : 0);
    fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue('=SU'); expect(input.selectionStart).toBe(1); expect(input.selectionEnd).toBe(2);
  });

  it.each(['Enter', 'Tab'])('retains light navigation for unselected %s', (key) => {
    const { input, commit } = setup('light');
    fireEvent.keyDown(input, { key });
    expect(commit).toHaveBeenCalledWith({ key, shift: false });
  });

  it.each(['light', 'heavy', 'model'] as const)('preserves modified commands in %s', (mode) => {
    const { input, apply, cancel } = setup(mode);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'Escape', metaKey: true });
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape', ctrlKey: true });
    expect(apply).toHaveBeenCalledOnce(); expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(['heavy', 'model'] as const)('preserves ordinary unselected keys in %s', (mode) => {
    const { input, commit } = setup(mode);
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false);
    expect(input).toHaveValue('  =SU');
    expect(commit).not.toHaveBeenCalled();
  });
});

it('scrolls clipped completion choices into view in both directions while keeping the draft', () => {
  const { input, apply, commit } = setup('heavy');
  fireEvent.change(input, { target: { value: '=S' } });
  input.setSelectionRange(2, 2);
  fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
  const list = screen.getByRole('listbox', { name: 'Formula completions' });
  const [first, second] = screen.getAllByRole('option');
  list.scrollTop = 10;
  list.getBoundingClientRect = () => testRect({ left: 10, top: 10, width: 100, height: 24 });
  first.getBoundingClientRect = () => testRect({ left: 10, top: 10 - list.scrollTop, width: 100, height: 20 });
  second.getBoundingClientRect = () => testRect({ left: 10, top: 30 - list.scrollTop, width: 100, height: 20 });

  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(second).toHaveAttribute('aria-selected', 'true');
  expect(list.scrollTop).toBe(16);
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(first).toHaveAttribute('aria-selected', 'true');
  expect(list.scrollTop).toBe(0);
  expect(input).toHaveFocus();
  expect(input).toHaveValue('=S');
  expect(apply).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});
