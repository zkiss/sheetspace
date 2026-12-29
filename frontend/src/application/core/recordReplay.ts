import type { Workbook } from '@workbook/core/model';

export type RecordDeletionRequest = {
  before: Workbook;
  rowOrders: readonly { sheetId: string; order: readonly string[] }[];
};

export type RecordDeletionResult = { rowId: string; workbook: Workbook };
