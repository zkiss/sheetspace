import { useRef } from 'react';
import { useWorkbookController as useProductionWorkbookController } from '@application/react/useWorkbookController';
import type { Workbook } from '@workbook/core/model';
import { persistedWorkbookClient, seedDefaultLoader } from './apiClients';

import { seedTestWorkbook } from './testWorkbookSeed';

/** Tests may seed a workbook without selecting a separate application implementation. */
export function useWorkbookController(options: Parameters<typeof useProductionWorkbookController>[0]) {
  const seed = useRef<{ workbook?: Workbook; client?: ReturnType<typeof persistedWorkbookClient> } | undefined>(undefined);
  if (options.initialWorkbook && options.apiClient) seedDefaultLoader(options.apiClient, options.initialWorkbook);
  if (!seed.current) {
    const workbook = options.initialWorkbook && !options.apiClient ? seedTestWorkbook(options.initialWorkbook) : undefined;
    seed.current = { workbook, client: workbook ? persistedWorkbookClient(workbook) : undefined };
  }
  return useProductionWorkbookController({ ...options, initialWorkbook: options.apiClient ? options.initialWorkbook : seed.current.workbook, apiClient: options.apiClient ?? seed.current.client });
}
