import type { Workbook } from '@workbook/core/model';

export type WorkbookSnapshotContext = {
  currentWorkbook: () => Workbook;
  loadWorkbook: () => Promise<Workbook>;
  reconcile: (workbook: Workbook) => void;
};

export type WorkbookTransactionContext = WorkbookSnapshotContext & {
  waitForPredecessors?: () => Promise<void>;
};

export type WorkbookTransaction = {
  capture: () => Promise<Workbook>;
  adopt: (workbook: Workbook) => void;
  dispatch<T>(request: () => Promise<T>): Promise<T>;
};

export type WorkbookTransactionCoordinator = {
  transactWorkbook<T>(context: WorkbookTransactionContext, request: (transaction: WorkbookTransaction) => Promise<T>): Promise<T>;
};
