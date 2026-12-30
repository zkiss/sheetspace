import { useRef } from 'react';
import { App as ProductionApp } from '../app/App';
import { persistedWorkbookClient, seedDefaultLoader } from './apiClients';
import { seedTestWorkbook } from './testWorkbookSeed';
import type { Workbook } from '@workbook/core/model';

type Seed = { workbook?: Workbook; client?: ReturnType<typeof persistedWorkbookClient> };

/** Inject a stateful backend for rendered tests that supply only a seed workbook. */
export function App(props: Parameters<typeof ProductionApp>[0] = {}) {
  const seed = useRef<Seed | undefined>(undefined);
  if (props.initialWorkbook && props.apiClient) seedDefaultLoader(props.apiClient, props.initialWorkbook);
  if (!seed.current) {
    const workbook = props.initialWorkbook && !props.apiClient ? seedTestWorkbook(props.initialWorkbook) : undefined;
    seed.current = { workbook, client: workbook ? persistedWorkbookClient(workbook) : undefined };
  }
  return <ProductionApp {...props} initialWorkbook={props.apiClient ? props.initialWorkbook : seed.current.workbook} apiClient={props.apiClient ?? seed.current.client} />;
}
