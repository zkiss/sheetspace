import { activateCellEditor } from '@test-support/appScreen';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '@test-support/testApp';
import { systemClipboard } from './systemClipboard';
import { autosaveClient } from '@test-support/apiClients';
import { positionedSheet, workbookWithLegacyFormulaFixtures } from '@test-support/workbookFactories';
import type { DataModel, Workbook } from '@workbook/core/model';
import { cellIdentityAt, cellIdentityKey } from '@workbook/core/cellIdentity';
import { prepareUserFormula } from '@workbook/formula/formulaPreparation';

function clipboardData(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getData: (type: string) => values.get(type) ?? '',
    setData: (type: string, value: string) => { values.set(type, value); },
    get types() { return [...values.keys()]; },
  };
}

describe('App grid clipboard integration', () => {
  it('reports malformed tabular paste without changing existing cells', () => {
    const sheet = { ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }), cells: { A1: 'original' } };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const cell = screen.getByRole('article', { name: 'Sheet Inputs' }).querySelector<HTMLElement>('[data-cell-key="A1"]')!;
    fireEvent.click(cell);
    fireEvent.paste(cell, { clipboardData: clipboardData({ 'text/plain': '"unterminated' }) });
    expect(screen.getByRole('alert')).toHaveTextContent('malformed tabular text');
    expect(cell).toHaveTextContent('original');
    expect(apiClient.writeCells).not.toHaveBeenCalled();
  });
  it('explains an unrepresentable range move without changing cells or clearing the cut', () => {
    const sheet = { ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }), columnCount: 3, rowCount: 4,
      cells: { A1: '10', B1: '20' } };
    const apiClient = autosaveClient();
    const workbook = workbookWithLegacyFormulaFixtures([sheet]);
    const document = workbook.documents.inputs!;
    document.content.cells[cellIdentityKey(cellIdentityAt(document.content, 'C1')!)] = prepareUserFormula('=SUM(@A[1]:B[1])', workbook, document.id);
    render(<App initialWorkbook={workbook} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    const cut = clipboardData();

    fireEvent.click(cell('A1'));
    fireEvent.cut(cell('A1'), { clipboardData: cut });
    fireEvent.click(cell('A4'));
    fireEvent.paste(cell('A4'), { clipboardData: cut });

    expect(screen.getByRole('alert')).toHaveTextContent('move did not happen');
    expect(screen.getByRole('alert')).toHaveTextContent('referenced range');
    expect(cell('A1')).toHaveTextContent('10');
    expect(cell('A4')).toBeEmptyDOMElement();
    expect(cell('A1')).toHaveAttribute('data-pending-cut', 'true');
    expect(apiClient.writeCells).not.toHaveBeenCalled();
  });

  it('rejects calculated cut, paste, and move with feedback and cancels a rejected pending cut', () => {
    render(<App initialWorkbook={calculatedWorkbook()} apiClient={autosaveClient()} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    const cut = clipboardData();

    fireEvent.click(cell('B1'));
    fireEvent.cut(cell('B1'), { clipboardData: cut });
    expect(cell('B1')).not.toHaveAttribute('data-pending-cut');
    expect(screen.getByRole('alert')).toHaveTextContent('calculated in the data model');

    fireEvent.click(cell('B2'));
    fireEvent.paste(cell('B2'), { clipboardData: clipboardData({ 'text/plain': 'replacement' }) });
    expect(screen.getByRole('alert')).toHaveTextContent('calculated in the data model');
    expect(cell('B2')).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(cell('A1'));
    fireEvent.cut(cell('A1'), { clipboardData: cut });
    expect(cell('A1')).toHaveAttribute('data-pending-cut', 'true');
    fireEvent.click(cell('B2'));
    fireEvent.paste(cell('B2'), { clipboardData: cut });
    expect(cell('A1')).not.toHaveAttribute('data-pending-cut');
    expect(cell('B2')).toHaveAttribute('aria-selected', 'true');
  });

  it('protects calculated cells through actual palette cut and paste', async () => {
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    vi.spyOn(systemClipboard, 'canRead').mockReturnValue(true);
    const write = vi.spyOn(systemClipboard, 'write').mockResolvedValue();
    const read = vi.spyOn(systemClipboard, 'read').mockResolvedValue({ text: 'replacement' });
    const apiClient = autosaveClient();
    render(<App initialWorkbook={calculatedWorkbook()} apiClient={apiClient} />);
    const cell = screen.getByRole('article', { name: 'Sheet Inputs' }).querySelector<HTMLElement>('[data-cell-key="B1"]')!;
    fireEvent.click(cell);
    const original = cell.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    const search = screen.getByLabelText('Command search');
    fireEvent.change(search, { target: { value: 'Cut selection' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(write).not.toHaveBeenCalled();
    expect(cell).not.toHaveAttribute('data-pending-cut');
    expect(screen.getByRole('alert')).toHaveTextContent('calculated in the data model');
    fireEvent.change(search, { target: { value: 'Paste' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('calculated in the data model'));
    expect(cell.textContent).toBe(original);
    expect(apiClient.writeCells).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('cancels an earlier pending cut when a calculated selection rejects a new cut', () => {
    render(<App initialWorkbook={calculatedWorkbook()} apiClient={autosaveClient()} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;

    fireEvent.click(cell('A1'));
    fireEvent.cut(cell('A1'), { clipboardData: clipboardData() });
    expect(cell('A1')).toHaveAttribute('data-pending-cut', 'true');

    fireEvent.click(cell('B1'));
    fireEvent.cut(cell('B1'), { clipboardData: clipboardData() });

    expect(cell('A1')).not.toHaveAttribute('data-pending-cut');
    expect(cell('B1')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('calculated in the data model');
  });

  it('copies a grid formula as TSV with provenance and pastes it atomically from the active cell', async () => {
    const sheet = {
      ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }),
      columnCount: 3,
      rowCount: 2,
      cells: { A1: '2', B1: '=@A[1] * 3' },
    };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    const copied = clipboardData();

    fireEvent.click(cell('B1'));
    expect(fireEvent.copy(cell('B1'), { clipboardData: copied })).toBe(false);
    expect(copied.getData('text/plain')).toBe('=@A[1] * 3');
    expect(copied.getData('application/x-sheetspace-clipboard')).toMatch(/^sheetspace:/);

    fireEvent.click(cell('C1'));
    expect(fireEvent.paste(cell('C1'), { clipboardData: copied })).toBe(false);
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledTimes(1));
    expect(cell('C1')).toHaveTextContent('18');
    expect(vi.mocked(apiClient.writeCells).mock.calls[0]?.[1]).toHaveLength(1);
  });

  it('pastes an internal rectangle at the top-left rather than the active corner of a selection, rebasing formulas and clearing blanks', async () => {
    const sheet = { ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }), columnCount: 5, rowCount: 4,
      cells: { A1: '2', B1: '=@A[1]', C1: 'text', B2: '', C2: 'last', C3: '7', D4: 'replace me' } };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    const copied = clipboardData();
    fireEvent.click(cell('B1'));
    fireEvent.click(cell('C2'), { shiftKey: true });
    fireEvent.copy(cell('C2'), { clipboardData: copied });
    expect(copied.getData('text/plain')).toBe('=@A[1]\ttext\n\tlast');
    fireEvent.click(cell('D3'));
    fireEvent.click(cell('E4'), { shiftKey: true });
    fireEvent.paste(cell('E4'), { clipboardData: copied });
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledTimes(1));
    expect(cell('D3')).toHaveTextContent('7');
    expect(cell('E3')).toHaveTextContent('text');
    expect(cell('D4')).toBeEmptyDOMElement();
    expect(cell('E4')).toHaveTextContent('last');
  });

  it('rejects out-of-bounds formula and range pastes without changing cells', () => {
    const sheet = { ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }), columnCount: 3, rowCount: 1,
      cells: { A1: '2', B1: '=@A[1]', C1: 'keep' } };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    const copied = clipboardData();
    fireEvent.click(cell('B1'));
    fireEvent.copy(cell('B1'), { clipboardData: copied });
    fireEvent.click(cell('A1'));
    fireEvent.paste(cell('A1'), { clipboardData: copied });
    expect(screen.getByRole('alert')).toHaveTextContent('relative reference');
    expect(cell('A1')).toHaveTextContent('2');
    fireEvent.click(cell('C1'));
    fireEvent.paste(cell('C1'), { clipboardData: clipboardData({ 'text/plain': 'one\ttwo' }) });
    expect(screen.getByRole('alert')).toHaveTextContent('does not fit');
    expect(cell('C1')).toHaveTextContent('keep');
    expect(apiClient.writeCells).not.toHaveBeenCalled();
  });

  it('cuts and pastes through cell context menus using the shared clipboard path', async () => {
    const sheet = { ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }), columnCount: 2, rowCount: 1,
      cells: { A1: 'move', B1: 'replace' } };
    const apiClient = autosaveClient();
    let content: Parameters<typeof systemClipboard.write>[0] | undefined;
    vi.spyOn(systemClipboard, 'canWrite').mockReturnValue(true);
    vi.spyOn(systemClipboard, 'canRead').mockReturnValue(true);
    vi.spyOn(systemClipboard, 'write').mockImplementation(async (value) => { content = value; });
    vi.spyOn(systemClipboard, 'read').mockImplementation(async () => content!);
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    fireEvent.contextMenu(cell('A1'));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Cut selection' }));
    await waitFor(() => expect(content?.text).toBe('move'));
    fireEvent.contextMenu(cell('B1'));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Paste' }));
    await waitFor(() => expect(cell('B1')).toHaveTextContent('move'));
    expect(cell('A1')).toBeEmptyDOMElement();
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledTimes(1));
    vi.restoreAllMocks();
  });

  it('keeps copy and paste inside a live editor browser-native', () => {
    const sheet = {
      ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }),
      cells: { A1: 'Retained' },
    };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const cell = within(screen.getByRole('article', { name: 'Sheet Inputs' })).getByRole('cell', { name: 'Inputs A1 cell' });
    activateCellEditor(cell);
    const editor = screen.getByRole('textbox');
    const copied = clipboardData();

    expect(fireEvent.copy(editor, { clipboardData: copied })).toBe(true);
    expect(fireEvent.paste(editor, { clipboardData: clipboardData({ 'text/plain': 'replacement' }) })).toBe(true);
    expect(apiClient.writeCells).not.toHaveBeenCalled();
  });

  it('shows, cancels, and completes a pending cut without changing content until paste', async () => {
    const sheet = {
      ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }),
      columnCount: 3,
      rowCount: 2,
      cells: { A1: 'move me' },
    };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;
    const cut = clipboardData();

    fireEvent.click(cell('A1'));
    expect(fireEvent.cut(cell('A1'), { clipboardData: cut })).toBe(false);
    expect(cell('A1')).toHaveAttribute('data-pending-cut', 'true');
    expect(apiClient.writeCells).not.toHaveBeenCalled();
    fireEvent.keyDown(cell('A1'), { key: 'Escape' });
    expect(cell('A1')).not.toHaveAttribute('data-pending-cut');

    expect(fireEvent.cut(cell('A1'), { clipboardData: cut })).toBe(false);
    fireEvent.click(cell('C1'));
    expect(fireEvent.paste(cell('C1'), { clipboardData: cut })).toBe(false);
    await waitFor(() => expect(apiClient.writeCells).toHaveBeenCalledOnce());
    expect(cell('A1')).toHaveTextContent('');
    expect(cell('C1')).toHaveTextContent('move me');
    expect(cell('A1')).not.toHaveAttribute('data-pending-cut');
  });

  it('removes pending-cut styling when an external no-op paste replaces the clipboard', () => {
    const sheet = {
      ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }),
      columnCount: 2,
      cells: { A1: 'move me', B1: 'outside' },
    };
    const apiClient = autosaveClient();
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={apiClient} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;

    fireEvent.click(cell('A1'));
    fireEvent.cut(cell('A1'), { clipboardData: clipboardData() });
    expect(cell('A1')).toHaveAttribute('data-pending-cut', 'true');

    fireEvent.click(cell('B1'));
    fireEvent.paste(cell('B1'), { clipboardData: clipboardData({ 'text/plain': 'outside' }) });

    expect(cell('A1')).not.toHaveAttribute('data-pending-cut');
    expect(apiClient.writeCells).not.toHaveBeenCalled();
  });

  it('removes pending-cut styling immediately when a grid copy replaces the cut', () => {
    const sheet = {
      ...positionedSheet('inputs', 'Inputs', { x: 48, y: 96 }),
      columnCount: 2,
      cells: { A1: 'move me', B1: 'copy me' },
    };
    render(<App initialWorkbook={workbookWithLegacyFormulaFixtures([sheet])} apiClient={autosaveClient()} />);
    const frame = screen.getByRole('article', { name: 'Sheet Inputs' });
    const cell = (key: string) => frame.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)!;

    fireEvent.click(cell('A1'));
    fireEvent.cut(cell('A1'), { clipboardData: clipboardData() });
    expect(cell('A1')).toHaveAttribute('data-pending-cut', 'true');

    fireEvent.click(cell('B1'));
    fireEvent.copy(cell('B1'), { clipboardData: clipboardData() });

    expect(cell('A1')).not.toHaveAttribute('data-pending-cut');
  });
});

function calculatedWorkbook(): Workbook {
  const sheet = positionedSheet('inputs', 'Inputs', { x: 48, y: 96 });
  const model: DataModel = {
    id: 'model', name: 'Model', columns: [
      { id: 'input', name: 'Input', kind: 'manual', type: 'float' },
      { id: 'result', name: 'Result', kind: 'calculated', type: 'float', formula: '=1' },
    ],
  };
  return {
    ...workbookWithLegacyFormulaFixtures([{
      ...sheet,
      modelId: model.id,
      modelColumnBindings: { input: sheet.content.columns[0]!, result: sheet.content.columns[1]! },
    }]),
    dataModels: { [model.id]: model },
  };
}
