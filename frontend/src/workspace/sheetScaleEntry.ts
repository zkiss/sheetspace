import { MAX_SHEET_VISUAL_SCALE, MIN_SHEET_VISUAL_SCALE } from '@workbook/core/model';
import type { CommandNumberField } from '@shared/commandNumberField';

export function sheetScaleField(scale: number): CommandNumberField {
  return { label: 'Display scale (%)', value: scale * 100, min: MIN_SHEET_VISUAL_SCALE * 100, max: MAX_SHEET_VISUAL_SCALE * 100 };
}
