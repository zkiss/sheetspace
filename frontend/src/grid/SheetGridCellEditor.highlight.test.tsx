import { FormulaEditorPanel } from '@application/react/FormulaEditorPanel';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SheetGridCellEditor } from './SheetGridCellEditor';

it('keeps ordinary drafts neutral while still marking an unfinished formula in the same editor', () => {
  const anchor = { current: document.createElement('div') };
  const interaction = { FormulaEditor: FormulaEditorPanel, cancel: vi.fn(), commit: vi.fn(), commitAndNavigate: vi.fn(), updateValue: vi.fn() };
  const component = (value: string) => <SheetGridCellEditor anchor={anchor} cellKey="A1" sheetName="Inputs"
    interaction={interaction}
    editingCell={{ target: { sheetId: 'inputs', cell: { rowId: 'r1', columnId: 'c1' } }, draft: value, sessionId: 1 }} />;
  const whitespaceDraft = '  text\nwith whitespace  ';
  const view = render(component(whitespaceDraft));
  const editor = screen.getByRole('textbox');
  const overlay = document.querySelector('.formula-editor-highlight')!;

  function expectNeutralDraft(draft: string) {
    expect(screen.getByRole('textbox'), draft).toBe(editor);
    expect(editor, draft).toHaveValue(draft);
    expect(overlay.textContent, draft).toBe(`${draft}\u200b`);
    expect(overlay.querySelector('.formula-syntax-token-invalid'), draft).toBeNull();
    expect(editor, draft).toHaveFocus();
  }

  expectNeutralDraft(whitespaceDraft);
  for (const draft of ['Revenue', '123', 'hello world']) {
    view.rerender(component(draft));
    expectNeutralDraft(draft);
  }

  const unfinished = "=SUM(@'Revenue'[";
  view.rerender(component(unfinished));

  expect(screen.getByRole('textbox')).toBe(editor);
  expect(editor).toHaveValue(unfinished);
  expect(overlay.textContent).toBe(`${unfinished}\u200b`);
  expect(overlay.querySelector('.formula-syntax-token-invalid')).not.toBeNull();
  expect(editor).toHaveFocus();
});
