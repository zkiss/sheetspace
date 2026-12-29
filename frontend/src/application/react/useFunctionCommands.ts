import { useRef, useState } from 'react';
import { persistFunctionCommand, type FunctionCommandOptions, type FunctionIntent } from '@application/core/functionCommandOwner';
import { deleteFunction, setFunction, type FunctionDeclaration } from '@application/core/functionCommands';
import type { Workbook } from '@workbook/core/model';
import type { FunctionSubmission } from './workbookControllerTypes';

export function useFunctionCommands(options: {
  autosaveEnabled: boolean;
  capture: FunctionCommandOptions;
  run: (execute: () => Promise<Workbook>) => Promise<Workbook>;
  blockedByOther: () => boolean;
}) {
  const pending = useRef(false);
  const [state, setState] = useState<{ pending: boolean; error?: string }>({ pending: false });
  const blocked = () => pending.current;

  function submit(intent: FunctionIntent): FunctionSubmission {
    const rejected = { ok: false as const, reason: 'pending-model-transition' as const };
    if (blocked() || options.blockedByOther()) return { result: rejected, completion: Promise.resolve(rejected) };
    const current = options.capture.currentWorkbook();
    const result = intent.kind === 'set' ? setFunction(current, intent.declaration, intent.previousName) : deleteFunction(current, intent.name);
    if (!result.ok) return { result, completion: Promise.resolve(result) };
    if (!options.autosaveEnabled) {
      options.capture.reconcile(result.value);
      return { result, completion: Promise.resolve(result) };
    }
    pending.current = true;
    setState({ pending: true });
    const completion = options.run(() => persistFunctionCommand(intent, options.capture)).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => {
        setState({ pending: false, error: error instanceof Error ? error.message : 'Function save failed.' });
        return { ok: false as const, reason: 'persistence-failed' as const };
      },
    ).finally(() => { pending.current = false; setState((current) => ({ ...current, pending: false })); });
    return { result, completion };
  }
  return {
    state, blocked,
    set: (declaration: FunctionDeclaration, previousName?: string) => submit({ kind: 'set', declaration, previousName }),
    delete: (name: string) => submit({ kind: 'delete', name }),
    dismissError: () => setState((current) => ({ ...current, error: undefined })),
  };
}
