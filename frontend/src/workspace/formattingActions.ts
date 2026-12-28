import type { CellAppearance, FormatWrite, HorizontalAlignment, NumberFormat } from '@workbook/core/model';
import { DEFAULT_NUMBER_FORMAT, DEFAULT_PERCENT_FORMAT, GENERAL_NUMBER_FORMAT, isValidNumberFormatPrecision } from '@workbook/core/numberFormat';
import type { FormattingSelectionValidation } from '@workbook/read/formattingSelection';
import type { FormattingSummary } from '@workbook/read/formattingSummary';
import { materializeFormattingWrites } from '@workbook/read/formattingWrites';
import { formatControlState } from './formattingControlState';

export type FormattingAction =
  | { type: 'numberFormat'; kind: NumberFormat['kind'] }
  | { type: 'bold' }
  | { type: 'alignment'; value: HorizontalAlignment }
  | { type: 'precision'; value: number }
  | { type: 'reset'; property: keyof CellAppearance }
  | { type: 'colour'; property: 'textColor' | 'fillColor'; value: `#${string}` | 'default' };

export const NO_FORMAT_SELECTION = 'Select cells, rows, or columns first';
export const NO_FORMAT_OVERRIDE = 'No local formatting to reset';

export function formattingResetUnavailable(valid: boolean, hasLocalOverrides: boolean | undefined) {
  return !valid ? NO_FORMAT_SELECTION : !hasLocalOverrides ? NO_FORMAT_OVERRIDE : undefined;
}

export const FORMAT_RESET_LABELS = {
  numberFormat: 'Reset number format',
  fontWeight: 'Reset bold',
  horizontalAlignment: 'Reset horizontal alignment',
  textColor: 'Reset text colour',
  fillColor: 'Reset fill colour',
} satisfies Record<keyof CellAppearance, string>;

export const FORMAT_RESET_PROPERTIES = Object.keys(FORMAT_RESET_LABELS) as (keyof typeof FORMAT_RESET_LABELS)[];

type FormattingActionProjection = {
  descriptor: FormattingSelectionValidation;
  summary: FormattingSummary | undefined;
};

/** Shared formatting control policy; summaries contain data, never dispatch callbacks. */
export function formattingActionWrites(
  projection: FormattingActionProjection,
  action: FormattingAction,
  guards: { editing: boolean; modal: boolean } = { editing: false, modal: false },
): readonly FormatWrite[] {
  const { descriptor, summary } = projection;
  if (!descriptor.valid || guards.editing || guards.modal) return [];
  if (action.type === 'bold') {
    return materializeFormattingWrites(descriptor, 'fontWeight', summary?.fontWeight.effectiveValue === 'bold' ? 'normal' : 'bold');
  }
  if (action.type === 'reset') return summary?.[action.property].hasLocalOverrides ? materializeFormattingWrites(descriptor, action.property, null) : [];
  if (action.type === 'colour') {
    return action.property === 'textColor'
      ? materializeFormattingWrites(descriptor, action.property, action.value === 'default' ? 'automatic' : action.value)
      : materializeFormattingWrites(descriptor, action.property, action.value === 'default' ? 'none' : action.value);
  }
  if (action.type === 'alignment') return materializeFormattingWrites(descriptor, 'horizontalAlignment', action.value);
  const current = summary ? formatControlState(summary).format : null;
  if (action.type === 'precision') {
    const format = numberFormatWithPrecision(current, action.value);
    return format ? materializeFormattingWrites(descriptor, 'numberFormat', format) : [];
  }
  return materializeFormattingWrites(descriptor, 'numberFormat', numberFormatForKind(current, action.kind));
}

export function numberFormatForKind(current: NumberFormat | null, kind: NumberFormat['kind']): NumberFormat {
  if (kind === 'general') return GENERAL_NUMBER_FORMAT;
  if (current?.kind === kind) return { kind, precision: current.precision };
  return kind === 'number' ? DEFAULT_NUMBER_FORMAT : DEFAULT_PERCENT_FORMAT;
}

export function numberFormatWithPrecision(current: NumberFormat | null, precision: number): NumberFormat | null {
  return current && current.kind !== 'general' && isValidNumberFormatPrecision(precision)
    ? { ...current, precision } : null;
}
