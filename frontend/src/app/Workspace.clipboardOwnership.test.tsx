import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { smallSheetDocument } from '@test-support/workbookFactories';
import { formattingSelection } from '@test-support/formattingProjection';
import { formattingWorkspaceProps } from '@test-support/formattingWorkspace';
import { Workspace } from './Workspace';
import { systemClipboard } from './systemClipboard';

vi.mock('@shared/keyboard/keymap', async (importOriginal) => {
  const original = await importOriginal<typeof import('@shared/keyboard/keymap')>();
  const keymap = { ...original.keymap, copy: [{ key: 'c', mod: true, shift: true }], cut: [{ key: 'x', mod: true, shift: true }], paste: [{ key: 'v', mod: true, shift: true }] };
  return {
    ...original, keymap,
    matchesShortcut: (event: never, id: string, platform = original.detectPlatform(), map = keymap) => original.matchesShortcut(event, id, platform, map),
    dispatchShortcut: (event: never, commands: never, context: never, platform = original.detectPlatform(), map = keymap) => original.dispatchShortcut(event, commands, context, platform, map),
    shortcutLabel: (id: string, platform = original.detectPlatform(), map = keymap) => original.shortcutLabel(id, platform, map),
  };
});

afterEach(() => vi.restoreAllMocks());

function clipboardData(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return { getData: (type: string) => values.get(type) ?? '', setData: (type: string, value: string) => { values.set(type, value); }, get types() { return [...values.keys()]; } };
}

function setup() {
  const sheet = smallSheetDocument({ id: 'clipboard', name: 'Clipboard', rowCount: 4, columnCount: 4 });
  const props = formattingWorkspaceProps(sheet, formattingSelection(sheet, 'cells'));
  vi.mocked(props.commands.pasteStoredCells).mockReturnValue({ ok: true, changed: true });
  const view = render(<Workspace {...props} />);
  const cell = view.container.querySelector<HTMLElement>('[data-cell-key][data-active-cell="true"]')!;
  return { props, cell };
}

describe('registered clipboard alternatives and native grid ownership', () => {
  it.each([
    ['pending-model-transition', 'pending workbook change'],
    ['pending-axis-creation', 'Wait for row or column creation to finish saving, then try again. No cells were changed.'],
    ['pending-sheet-creation', 'Wait for sheet creation to finish saving, then try again. No cells were changed.'],
    ['blocked-persistence-prerequisite', 'Retry earlier failed saves, then try again. No cells were changed.'],
    ['persistence-failed', 'could not be saved'],
    ['sorting-history-too-large', 'too large to undo'],
  ] as const)('explains %s when a paste or clear is rejected', (reason, message) => {
    const { props, cell } = setup();
    vi.mocked(props.commands.pasteStoredCells).mockReturnValue({ ok: false, reason });
    vi.mocked(props.onClearCell).mockReturnValue({ ok: false, reason });

    fireEvent.paste(cell, { clipboardData: clipboardData({ 'text/plain': 'value' }) });
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    fireEvent.keyDown(cell, { key: 'Delete' });
    expect(props.onClearCell).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  });

  it('explains a rejected move and retains the cut for retry', () => {
    const { props, cell } = setup();
    vi.mocked(props.commands.moveStoredCells).mockReturnValue({ ok: false, reason: 'pending-axis-creation' });
    const data = clipboardData();
    fireEvent.cut(cell, { clipboardData: data });
    fireEvent.paste(cell, { clipboardData: data });
    expect(props.commands.moveStoredCells).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert')).toHaveTextContent('Wait for row or column creation to finish saving, then try again. No cells were changed.');
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
  });

  it('explains a rejected edit commit', () => {
    const sheet = smallSheetDocument({ id: 'edit', name: 'Edit', rowCount: 4, columnCount: 4 });
    const props = formattingWorkspaceProps(sheet, formattingSelection(sheet, 'cells'));
    props.editingCell = { target: props.activeCell!, draft: 'changed', sessionId: 1 };
    vi.mocked(props.onCommitEditAndNavigate).mockReturnValue({ ok: false, reason: 'sorting-history-too-large' });
    render(<Workspace {...props} />);

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(props.onCommitEditAndNavigate).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('too large to undo');
  });

  it.each(['copy', 'cut', 'paste', 'cancel'] as const)('abandons a deferred alternative paste after native %s', async (route) => {
    for (const outcome of ['resolve', 'reject'] as const) {
    vi.spyOn(systemClipboard, 'canRead').mockReturnValue(true);
    let resolve!: (value: { text: string }) => void;
    let reject!: (error: Error) => void;
    let resolveNext!: (value: { text: string }) => void;
    const read = vi.spyOn(systemClipboard, 'read').mockReturnValueOnce(new Promise((done, fail) => { resolve = done; reject = fail; })).mockReturnValueOnce(new Promise((done) => { resolveNext = done; }));
    const { props, cell } = setup();
    if (route === 'cancel') {
      fireEvent.cut(cell, { clipboardData: clipboardData() });
      expect(cell).toHaveAttribute('data-pending-cut', 'true');
    }
    fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true, shiftKey: true });
    expect(read).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
    const data = clipboardData({ 'text/plain': 'native' });
    if (route === 'copy') fireEvent.copy(cell, { clipboardData: data });
    if (route === 'cut') fireEvent.cut(cell, { clipboardData: data });
    if (route === 'paste') fireEvent.paste(cell, { clipboardData: data });
    if (route === 'cancel') fireEvent.keyDown(cell, { key: 'Escape' });
    if (route === 'copy' || route === 'cut') {
      expect(data.types).toContain('text/plain');
      expect(data.getData('application/x-sheetspace-clipboard')).toMatch(/^sheetspace:/);
    }
    if (route === 'cut') expect(cell).toHaveAttribute('data-pending-cut', 'true');
    if (route === 'cancel') expect(cell).not.toHaveAttribute('data-pending-cut');
    if (route === 'paste') expect(props.commands.pasteStoredCells).toHaveBeenCalledOnce();
    expect(cell).toHaveAttribute('data-active-cell', 'true');
    const writes = vi.mocked(props.commands.pasteCells).mock.calls.length + vi.mocked(props.commands.pasteStoredCells).mock.calls.length;
    fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true, shiftKey: true });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { if (outcome === 'resolve') resolve({ text: 'obsolete' }); else reject(new Error('obsolete')); });
    expect(vi.mocked(props.commands.pasteCells).mock.calls.length + vi.mocked(props.commands.pasteStoredCells).mock.calls.length).toBe(writes);
    expect(props.onRestoreGridFocus).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => resolveNext({ text: 'subsequent' }));
    vi.restoreAllMocks();
    cleanup();
    }
  });

  it.each(['resolve', 'reject'] as const)('suppresses an old alternative copy after native paste on %s', async (outcome) => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const write = vi.spyOn(systemClipboard, 'write').mockReturnValueOnce(new Promise<void>((done, fail) => { resolve = done; reject = fail; }));
    const { props, cell } = setup();
    fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true, shiftKey: true });
    expect(write).toHaveBeenCalledOnce();
    fireEvent.paste(cell, { clipboardData: clipboardData({ 'text/plain': 'native' }) });
    expect(props.commands.pasteStoredCells).toHaveBeenCalledOnce();
    await act(async () => { if (outcome === 'resolve') resolve(); else reject(new Error('obsolete')); });
    expect(props.commands.pasteStoredCells).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
    expect(props.onRestoreGridFocus).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['rows', 'columns'] as const)('rejects scattered %s in native and palette routes', (mode) => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    vi.spyOn(systemClipboard, 'canRead').mockReturnValue(true);
    const write = vi.spyOn(systemClipboard, 'write').mockResolvedValue();
    const read = vi.spyOn(systemClipboard, 'read').mockResolvedValue({ text: 'clipboard' });
    const sheet = smallSheetDocument({ id: 'scatter', name: 'Scatter', rowCount: 4, columnCount: 4 });
    const base = formattingSelection(sheet, mode);
    const members = mode === 'rows' ? sheet.content.rows : sheet.content.columns;
    const props = formattingWorkspaceProps(sheet, { ...base, members: [members[0]!, members[2]!] });
    const view = render(<Workspace {...props} />);
    const cell = view.container.querySelector<HTMLElement>('[data-cell-key][data-active-cell="true"]')!;
    const data = clipboardData();
    fireEvent.copy(cell, { clipboardData: data });
    fireEvent.cut(cell, { clipboardData: data });
    fireEvent.paste(cell, { clipboardData: clipboardData({ 'text/plain': 'native' }) });
    expect(data.types).toHaveLength(0);
    expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    const search = screen.getByLabelText('Command search');
    fireEvent.change(search, { target: { value: 'Copy selection' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    fireEvent.change(search, { target: { value: 'Cut selection' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    fireEvent.change(search, { target: { value: 'Paste' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects a selection owned by another sheet on native and palette routes', () => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    vi.spyOn(systemClipboard, 'canRead').mockReturnValue(true);
    const write = vi.spyOn(systemClipboard, 'write').mockResolvedValue();
    const read = vi.spyOn(systemClipboard, 'read').mockResolvedValue({ text: 'clipboard' });
    const sheet = smallSheetDocument({ id: 'owned', name: 'Owned', rowCount: 4, columnCount: 4 });
    const selection = formattingSelection(sheet, 'cells');
    const props = formattingWorkspaceProps(sheet, { ...selection, extent: { ...selection.extent, sheetId: 'other' } });
    const view = render(<Workspace {...props} />);
    const cell = view.container.querySelector<HTMLElement>('[data-cell-key][data-active-cell="true"]')!;
    const data = clipboardData();
    fireEvent.copy(cell, { clipboardData: data });
    fireEvent.cut(cell, { clipboardData: data });
    fireEvent.paste(cell, { clipboardData: clipboardData({ 'text/plain': 'native' }) });
    expect(data.types).toHaveLength(0);
    expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
    expect(props.commands.pasteCells).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    const search = screen.getByLabelText('Command search');
    for (const command of ['Copy selection', 'Cut selection', 'Paste']) {
      fireEvent.change(search, { target: { value: command } });
      fireEvent.keyDown(search, { key: 'Enter' });
    }
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
    expect(props.commands.pasteCells).not.toHaveBeenCalled();
  });

  it.each(['rows', 'columns'] as const)('copies contiguous %s through native and palette routes', async (mode) => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    const write = vi.spyOn(systemClipboard, 'write').mockResolvedValue();
    const sheet = smallSheetDocument({ id: 'contiguous', name: 'Contiguous', rowCount: 4, columnCount: 4 });
    const members = mode === 'rows' ? sheet.content.rows : sheet.content.columns;
    const props = formattingWorkspaceProps(sheet, { ...formattingSelection(sheet, mode), members: members.slice(0, 3) });
    const view = render(<Workspace {...props} />);
    const cell = view.container.querySelector<HTMLElement>('[data-cell-key][data-active-cell="true"]')!;
    const data = clipboardData();
    fireEvent.copy(cell, { clipboardData: data });
    expect(data.types).toContain('text/plain');
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    const search = screen.getByLabelText('Command search');
    fireEvent.change(search, { target: { value: 'Copy selection' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(write).toHaveBeenCalledOnce();
    await act(async () => {});
  });

  it('blocks native events while an actual palette cut is pending and completes it normally', async () => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    let resolve!: () => void;
    const write = vi.spyOn(systemClipboard, 'write').mockReturnValue(new Promise<void>((done) => { resolve = done; }));
    const { props, cell } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    const search = screen.getByLabelText('Command search');
    fireEvent.change(search, { target: { value: 'Cut selection' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(write).toHaveBeenCalledOnce();
    const data = clipboardData({ 'text/plain': 'native' });
    fireEvent.copy(cell, { clipboardData: data });
    fireEvent.cut(cell, { clipboardData: data });
    fireEvent.paste(cell, { clipboardData: data });
    expect(data.getData('application/x-sheetspace-clipboard')).toBe('');
    expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
    await act(async () => resolve());
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
  });

  it('abandons a pending palette cut on close before a newer native cut', async () => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    let reject!: (error: Error) => void;
    vi.spyOn(systemClipboard, 'write').mockReturnValue(new Promise<void>((_, fail) => { reject = fail; }));
    const { props, cell } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    const search = screen.getByLabelText('Command search');
    fireEvent.change(search, { target: { value: 'Cut selection' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
    fireEvent.keyDown(search, { key: 'Escape' });
    const data = clipboardData();
    fireEvent.cut(cell, { clipboardData: data });
    expect(data.getData('application/x-sheetspace-clipboard')).toMatch(/^sheetspace:/);
    await act(async () => reject(new Error('obsolete')));
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)('keeps a newer native cut when an older alternative cut %ss', async (outcome) => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    vi.spyOn(systemClipboard, 'write').mockReturnValueOnce(new Promise<void>((done, fail) => { resolve = done; reject = fail; }));
    const { props, cell } = setup();
    fireEvent.keyDown(document.body, { key: 'x', ctrlKey: true, shiftKey: true });
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
    const data = clipboardData();
    fireEvent.cut(cell, { clipboardData: data });
    expect(data.getData('application/x-sheetspace-clipboard')).toMatch(/^sheetspace:/);
    await act(async () => { if (outcome === 'resolve') resolve(); else reject(new Error('obsolete')); });
    expect(cell).toHaveAttribute('data-pending-cut', 'true');
    expect(props.onRestoreGridFocus).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

it.each([
  ['invalid-temporal-value', 'The clipboard contains an invalid date or time'],
  ['invalid-cell-type', 'The value does not match the data model column type'],
] as const)('reports %s on a native paste without moving selection', (reason, message) => {
  const { props, cell } = setup();
  vi.mocked(props.commands.pasteStoredCells).mockReturnValue({ ok: false, reason });
  fireEvent.paste(cell, { clipboardData: clipboardData({ 'text/plain': 'invalid' }) });
  expect(props.commands.pasteStoredCells).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert')).toHaveTextContent(message);
  expect(cell).toHaveAttribute('data-active-cell', 'true');
  expect(props.onSelectCell).not.toHaveBeenCalled();
});

it('does not consume a cut when the destination type rejects it', () => {
  const { props, cell } = setup();
  vi.mocked(props.commands.moveStoredCells).mockReturnValue({ ok: false, reason: 'invalid-cell-type' });
  const data = clipboardData();
  fireEvent.cut(cell, { clipboardData: data });
  fireEvent.paste(cell, { clipboardData: data });
  expect(props.commands.moveStoredCells).toHaveBeenCalledOnce();
  expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('The value does not match the data model column type');
  expect(cell).toHaveAttribute('data-pending-cut', 'true');
});

it.each([
  ['invalid-cell-type', undefined, 'The value does not match the data model column type.'],
  ['invalid-temporal-value', 'Enter a valid date.', undefined],
] as const)('preserves an edit rejected as %s (message: %s)', (reason, message, feedback) => {
  const sheet = smallSheetDocument({ id: 'typed-edit', name: 'Edit', rowCount: 1, columnCount: 1 });
  const target = formattingSelection(sheet, 'cells');
  const props = formattingWorkspaceProps(sheet, target);
  props.editingCell = { target: props.activeCell!, draft: 'invalid', sessionId: 1 };
  vi.mocked(props.onCommitEditAndNavigate).mockReturnValue({ ok: false, reason, ...(message && { message }) });
  render(<Workspace {...props} />);
  const input = screen.getByRole('textbox');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(props.onCommitEditAndNavigate).toHaveBeenCalledOnce();
  if (feedback) expect(screen.getByRole('alert')).toHaveTextContent(feedback);
  else expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(input).toHaveValue('invalid');
  expect(props.onRestoreGridFocus).not.toHaveBeenCalled();
});

it.each([
  ['unrepresentable-range', 'would split a referenced range', true],
  ['invalid-cell-type', 'does not match the data model column type', true],
  ['calculated-cell-write', 'calculated', false],
] as const)('explains a cut destination failure (%s) and keeps only a retriable cut', (reason, message, retainsCut) => {
  const { props, cell } = setup();
  vi.mocked(props.commands.moveStoredCells).mockReturnValue({ ok: false, reason });
  const data = clipboardData();
  fireEvent.cut(cell, { clipboardData: data });
  fireEvent.paste(cell, { clipboardData: data });

  expect(props.commands.moveStoredCells).toHaveBeenCalledOnce();
  expect(props.commands.pasteStoredCells).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(message);
  expect(cell.hasAttribute('data-pending-cut')).toBe(retainsCut);
});

it('restores grid focus only after an explicit formula apply succeeds on retry', () => {
  const sheet = smallSheetDocument({ id: 'apply', name: 'Apply', rowCount: 2, columnCount: 2 });
  const props = formattingWorkspaceProps(sheet, formattingSelection(sheet, 'cells'));
  props.editingCell = { target: props.activeCell!, draft: '=42', sessionId: 1 };
  vi.mocked(props.onCommitEdit).mockReturnValueOnce({ ok: false, reason: 'blocked-persistence-prerequisite' })
    .mockReturnValueOnce({ ok: true, changed: true });
  render(<Workspace {...props} />);
  const formula = screen.getByRole('textbox', { name: /Apply A1 editor/ });
  formula.focus();

  fireEvent.keyDown(formula, { key: 'Enter', ctrlKey: true });
  expect(screen.getByRole('alert')).toHaveTextContent('Retry earlier failed saves, then try again. No cells were changed.');
  expect(formula).toHaveFocus();
  expect(props.onRestoreGridFocus).not.toHaveBeenCalled();
  expect(formula).toHaveValue('=42');

  fireEvent.keyDown(formula, { key: 'Enter', ctrlKey: true });
  expect(props.onCommitEdit).toHaveBeenCalledTimes(2);
  expect(props.onRestoreGridFocus).toHaveBeenCalledOnce();
});
