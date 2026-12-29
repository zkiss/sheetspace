import type { Workbook } from '@workbook/core/model';
import type { WorkbookSnapshotContext, WorkbookTransactionCoordinator } from './workbookTransaction';
import { deleteFunction, setFunction, type FunctionDeclaration } from './functionCommands';

export type FunctionIntent = { kind: 'set'; declaration: FunctionDeclaration; previousName?: string } | { kind: 'delete'; name: string };
export type FunctionCommandOptions = WorkbookSnapshotContext & {
  coordinator: WorkbookTransactionCoordinator;
  setFunction: (before: Workbook, declaration: FunctionDeclaration, previousName?: string) => Promise<Workbook>;
  deleteFunction: (before: Workbook, name: string) => Promise<Workbook>;
};

export function persistFunctionCommand(intent: FunctionIntent, options: FunctionCommandOptions): Promise<Workbook> {
  return options.coordinator.transactWorkbook(options, async ({ capture, adopt, dispatch }) => {
    const before = await capture();
    const result = intent.kind === 'set' ? setFunction(before, intent.declaration, intent.previousName) : deleteFunction(before, intent.name);
    if (!result.ok) throw new Error(`Function declaration rejected: ${result.reason}`);
    const workbook = await dispatch(() => intent.kind === 'set'
      ? options.setFunction(before, result.value.functions!.find((fn) => fn.name.toUpperCase() === intent.declaration.name.toUpperCase())!, intent.previousName)
      : options.deleteFunction(before, intent.name));
    adopt(workbook);
    return workbook;
  });
}
