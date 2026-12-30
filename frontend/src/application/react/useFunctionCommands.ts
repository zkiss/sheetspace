import { useRef, useState } from 'react';
import { persistFunctionCommand, type FunctionCommandOptions, type FunctionIntent } from '@application/core/functionCommandOwner';
import { deleteFunction, setFunction, type FunctionDeclaration } from '@application/core/functionCommands';
import { equal } from '@application/core/structuralEquality';
import type { ContentTransaction } from '@application/core/contentHistory';
import type { Workbook } from '@workbook/core/model';
import type { FunctionSubmission } from './workbookControllerTypes';

export function useFunctionCommands(options: {
  capture: FunctionCommandOptions;
  run: (execute: () => Promise<Workbook>) => Promise<Workbook>;
  blockedByOther: () => boolean;
  confirmed?: (change: NonNullable<ContentTransaction['functionChange']>) => void;
}) {
  const pending = useRef(false);
  const [state, setState] = useState<{ pending: boolean; error?: string }>({ pending: false });
  const blocked = () => pending.current;

  function submit(intent: FunctionIntent, record = true): FunctionSubmission {
    const rejected = { ok: false as const, reason: 'pending-model-transition' as const };
    if (blocked() || options.blockedByOther()) return { result: rejected, completion: Promise.resolve(rejected) };
    const current = options.capture.currentWorkbook();
    const result = intent.kind === 'set' ? setFunction(current, intent.declaration, intent.previousName) : deleteFunction(current, intent.name);
    if (!result.ok) return { result, completion: Promise.resolve(result) };
    pending.current = true;
    setState({ pending: true });
    const completion = options.run(() => persistFunctionCommand(intent, options.capture)).then(
      (value) => {
        const previousName = intent.kind === 'set' ? intent.previousName : intent.name;
        const before = current.functions?.find((item) => item.name.toUpperCase() === previousName?.toUpperCase());
        const after = intent.kind === 'set' ? value.functions?.find((item) => item.name.toUpperCase() === intent.declaration.name.toUpperCase()) : undefined;
        if (record) options.confirmed?.({ before, after });
        return { ok: true as const, value };
      },
      (error: unknown) => {
        setState({ pending: false, error: error instanceof Error ? error.message : 'Function save failed.' });
        return { ok: false as const, reason: 'persistence-failed' as const };
      },
    ).finally(() => { pending.current = false; setState((current) => ({ ...current, pending: false })); });
    return { result, completion };
  }
  return {
    state, blocked,
    replay(change: NonNullable<ContentTransaction['functionChange']>, direction: 'undo' | 'redo') {
      const expected = direction === 'undo' ? change.after : change.before;
      const target = direction === 'undo' ? change.before : change.after;
      const current = options.capture.currentWorkbook();
      const live = current.functions?.find((item) => item.name.toUpperCase() === (expected ?? target)?.name.toUpperCase());
      if (!equal(live, expected) || (!expected && !target)) return undefined;
      return target ? submit({ kind: 'set', declaration: target, previousName: expected?.name, stored: true }, false)
        : submit({ kind: 'delete', name: expected!.name }, false);
    },
    set: (declaration: FunctionDeclaration, previousName?: string) => submit({ kind: 'set', declaration, previousName }),
    delete: (name: string) => submit({ kind: 'delete', name }),
    dismissError: () => setState((current) => ({ ...current, error: undefined })),
  };
}
