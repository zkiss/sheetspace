import type { Workbook } from '@workbook/core/model';
import { MutationRejected, type WorkbookSnapshotContext, type WorkbookTransactionCoordinator } from './workbookTransaction';
import { deleteFunction, setFunction, type FunctionDeclaration } from './functionCommands';

export type FunctionIntent = { kind: 'set'; declaration: FunctionDeclaration; previousName?: string; stored?: boolean } | { kind: 'delete'; name: string };
export type FunctionCommandOptions = WorkbookSnapshotContext & {
  coordinator: WorkbookTransactionCoordinator;
  setFunction: (before: Workbook, declaration: FunctionDeclaration, previousName?: string) => Promise<Workbook>;
  deleteFunction: (before: Workbook, name: string) => Promise<Workbook>;
};

export function persistFunctionCommand(intent: FunctionIntent, options: FunctionCommandOptions): Promise<Workbook> {
  return options.coordinator.serializeWorkbook(async () => {
    const before = options.currentWorkbook();
    const result = intent.kind === 'set' ? setFunction(before, intent.declaration, intent.previousName) : deleteFunction(before, intent.name);
    if (!result.ok) throw new MutationRejected(`Function declaration rejected: ${result.reason}`);
    const saved = intent.kind === 'set'
      ? await options.setFunction(before, intent.stored ? intent.declaration : result.value.functions!.find((fn) => fn.name.toUpperCase() === intent.declaration.name.toUpperCase())!, intent.previousName)
      : await options.deleteFunction(before, intent.name);
    const latest = options.currentWorkbook();
    const workbook = { ...latest, functions: saved.functions, functionRevisions: saved.functionRevisions };
    options.reconcile(workbook);
    return workbook;
  });
}
