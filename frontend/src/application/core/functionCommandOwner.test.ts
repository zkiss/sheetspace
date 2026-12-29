import { expect, it, vi } from 'vitest';
import { persistFunctionCommand } from './functionCommandOwner';
import { WorkbookPersistenceCoordinator } from '@infrastructure/persistence/workbookPersistenceCoordinator';
import { workbookWithSheets } from '@test-support/workbookFactories';

const declaration = { name: 'Fibonacci', parameters: [], body: '=1' };
function setup() {
  let current = workbookWithSheets([]);
  const options = {
    coordinator: new WorkbookPersistenceCoordinator(),
    currentWorkbook: () => current, loadWorkbook: vi.fn(async () => current),
    setFunction: vi.fn(async (before, prepared) => ({ ...before, functions: [prepared] })),
    deleteFunction: vi.fn(async (before) => ({ ...before, functions: [] })),
    reconcile: vi.fn((next: typeof current) => { current = next; }),
  };
  return options;
}

it('persists the prepared declaration using a current workbook guard', async () => {
  const options = setup();
  const before = options.currentWorkbook();
  const saved = await persistFunctionCommand({ kind: 'set', declaration }, options);
  expect(options.setFunction).toHaveBeenCalledWith(before, declaration, undefined);
  expect(options.currentWorkbook()).toEqual(saved);
});

it('reloads authority after a failed mutation without dispatching it twice', async () => {
  const options = setup();
  const authority = { ...options.currentWorkbook(), functions: [declaration] };
  options.setFunction.mockRejectedValueOnce(new Error('save failed'));
  options.loadWorkbook.mockResolvedValueOnce(options.currentWorkbook()).mockResolvedValueOnce(authority);
  await expect(persistFunctionCommand({ kind: 'set', declaration }, options)).rejects.toThrow('save failed');
  expect(options.setFunction).toHaveBeenCalledOnce();
  expect(options.currentWorkbook()).toEqual(authority);
});

it('revalidates against authority before dispatch', async () => {
  const options = setup();
  await expect(persistFunctionCommand({ kind: 'delete', name: 'missing' }, options)).rejects.toThrow('unknown-function');
  expect(options.deleteFunction).not.toHaveBeenCalled();
});

it('deletes the current name once and adopts the committed workbook', async () => {
  const options = setup();
  const before = { ...options.currentWorkbook(), functions: [declaration] };
  options.loadWorkbook.mockResolvedValueOnce(before);
  const saved = await persistFunctionCommand({ kind: 'delete', name: declaration.name }, options);
  expect(options.deleteFunction).toHaveBeenCalledExactlyOnceWith(before, declaration.name);
  expect(options.currentWorkbook()).toEqual(saved);
  expect(saved.functions).toEqual([]);
});
