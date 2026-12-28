import { columnIndexToLabel } from '../core/address';
import { formatPropertyReferenceToken } from './syntax';

export function formatPublicColumnReference(columnIndex: number, name: string | undefined, hasNamedColumn: (name: string) => boolean, anchored = false): string {
  const anchor = anchored ? '$' : '';
  if (name !== undefined) return anchor + formatPropertyReferenceToken(name);
  const label = columnIndexToLabel(columnIndex);
  return `${hasNamedColumn(label) ? '%' : ''}${anchor}${label}`;
}

export function formatPublicRowReference(column: string, rowIndex: number, anchored = false, positional = false): string {
  return `${column}[${positional ? '#' : ''}${anchored ? '$' : ''}${rowIndex + 1}]`;
}

export function formatPublicReference(endpoint: string, qualifier?: string): string {
  return `@${qualifier ? `${qualifier}!` : ''}${endpoint}`;
}
