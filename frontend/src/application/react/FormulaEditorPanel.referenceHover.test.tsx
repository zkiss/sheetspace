import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FormulaEditorPanel } from './FormulaEditorPanel';
import { testRect } from '@test-support/domGeometry';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { workbookFormulaReferenceResolver } from '@workbook/formula/reference';
import { inspectFormula } from '@reference-navigation/formulaInspection';
import type { ComponentProps } from 'react';

const sheet = sheetDocument({ id: 'source', name: 'Source', rowCount: 2, columnCount: 2 });
const workbook = workbookWithSheets([sheet]);
const resolver = workbookFormulaReferenceResolver(workbook, sheet.id);

function setup(raw: string, options: Partial<ComponentProps<typeof FormulaEditorPanel>> = {}) {
  const { container } = render(<FormulaEditorPanel ariaLabel="Formula" raw={raw} resolver={resolver}
    sheetNames={[]} onApply={vi.fn()} onCancel={vi.fn()} onRawChange={vi.fn()} {...options} />);
  const input = screen.getByRole('textbox', { name: 'Formula' });
  const token = container.querySelector<HTMLElement>('[data-reference-index]')!;
  const rect = testRect({ left: 20, top: 20, width: 50, height: 20 });
  vi.spyOn(token, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(token, 'getBoundingClientRect').mockReturnValue(rect);
  return { input, hit: { clientX: 40, clientY: 30 } };
}

it.each([
  ['model template', '=@A[1]', { modelOnly: true }, 'Value requires a bound-row context.'],
  ['removed coordinate', '=@A[3]', {}, 'Reference error: #REF!'],
  ['resolved cell', '=@A[1]', { referenceValues: () => ({ kind: 'number', value: 42 } as const) }, '42'],
  ['resolved blank', '=@A[1]', { referenceValues: () => ({ kind: 'blank' } as const) }, '(blank)'],
  ['range values', '=SUM(@A[1]:B[2])', { referenceValues: () => [{ kind: 'number', value: 1 }, { kind: 'error', error: '#REF!' }] as const }, '1, #REF!'],
] as const)('renders %s on hover and clears it when the pointer leaves', (_label, raw, options, text) => {
  const { input, hit } = setup(raw, options);
  fireEvent.mouseMove(input, hit);
  expect(screen.getByText(text, { exact: false })).toBeVisible();
  fireEvent.mouseLeave(input);
  expect(document.querySelector('.formula-editor-hover-popover')).not.toBeInTheDocument();
});

it('shows broken navigation feedback for both keyboard and modifier click instead of moving focus', () => {
  const raw = '=@A[3]';
  const inspection = inspectFormula(raw, workbook, sheet)!;
  const onReferenceNavigate = vi.fn();
  const onReferenceElementHover = vi.fn();
  const { input, hit } = setup(raw, { inspectionReferences: inspection.references, onReferenceNavigate, onReferenceElementHover });
  input.focus();
  (input as HTMLTextAreaElement).setSelectionRange(3, 3);
  fireEvent.keyDown(input, { key: 'F4' });
  expect(screen.getByText(/Cannot navigate: .* has a broken target/)).toBeVisible();
  fireEvent.mouseMove(input, hit);
  expect(onReferenceElementHover).toHaveBeenCalledWith(inspection.references[0], expect.any(HTMLElement));
  expect(fireEvent.mouseDown(input, { ...hit, ctrlKey: true })).toBe(false);
  expect(onReferenceNavigate).not.toHaveBeenCalled();
  expect(input).toHaveFocus();
});

it('rejects native mutations in an inspect-only formula while leaving text selectable', () => {
  const onRawChange = vi.fn();
  const onCancel = vi.fn();
  const { input } = setup('=@A[1]', { readOnly: true, onRawChange, onCancel });
  const textarea = input as HTMLTextAreaElement;
  textarea.focus();
  textarea.setSelectionRange(1, 4);
  expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe('@A[');
  expect(fireEvent.cut(input)).toBe(false);
  expect(fireEvent.drop(input)).toBe(false);
  expect(fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true })).toBe(false);
  fireEvent.input(input, { target: { value: 'changed' } });
  expect(input).toHaveValue('=@A[1]');
  expect(input).toHaveFocus();
  expect(onRawChange).not.toHaveBeenCalled();
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(onCancel).not.toHaveBeenCalled();
});
