import type { SheetDocument } from '@workbook/core/model';

export type SheetCreationReceipt = { sheet: SheetDocument; membershipRevision: number };
export type SheetCreationWireReceipt<Document> = { sheet: Document; membershipRevision: number };

export function decodeSheetCreationReceipt<Document>(result: SheetCreationWireReceipt<Document>, decodeSheet: (document: Document) => SheetDocument): SheetCreationReceipt {
  if (!result || !result.sheet || !Number.isSafeInteger(result.membershipRevision) || result.membershipRevision < 0) throw new Error('Invalid sheet creation receipt.');
  const sheet = decodeSheet(result.sheet);
  if (!sheet.id || !Number.isSafeInteger(sheet.revision) || sheet.revision < 0) throw new Error('Invalid sheet creation receipt.');
  return { sheet, membershipRevision: result.membershipRevision };
}
