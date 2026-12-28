export type CommandNumberField = { label: string; value: number; min?: number; max?: number; integer?: boolean };

export function parseCommandNumber(field: CommandNumberField, raw: string): { ok: true; value: number } | { ok: false; message: string } {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value) || (field.integer && !Number.isInteger(value))
    || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
    return { ok: false, message: `Enter a valid ${field.integer ? 'whole number' : 'number'} for ${field.label}${field.min !== undefined ? `, at least ${field.min}` : ''}${field.max !== undefined ? `, at most ${field.max}` : ''}.` };
  }
  return { ok: true, value };
}
