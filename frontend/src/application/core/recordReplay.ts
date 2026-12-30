import type { Workbook } from '@workbook/core/model';

export type ScopedRecordResponse = { rowId: string; cells: { rowId: string; columnId: string; content: string }[]; sheets: { sheetId: string; revision: number }[] };

export type RecordDeletionRequest = {
  before: Workbook;
  rowOrders: readonly { sheetId: string; order: readonly string[] }[];
};

export type RecordDeletionResult = { rowId: string; receipt: ScopedRecordResponse };
