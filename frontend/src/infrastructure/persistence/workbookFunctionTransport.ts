import { canonicalFunctions } from '@workbook/core/model';
import type { Workbook, FunctionRevision } from '@workbook/core/model';
import { validLifecycleFunctions } from '@application/core/lifecycleFunctionValidation';

type Declaration = NonNullable<Workbook['functions']>[number];
type Result = { declaration?: Declaration | null; version: FunctionRevision };
const sameDeclaration = (a: Declaration, b: Declaration) => a.name === b.name && a.body === b.body
  && a.parameters.length === b.parameters.length && a.parameters.every((parameter, index) =>
    parameter.name === b.parameters[index].name && parameter.type === b.parameters[index].type);

export function functionTransport(
  request: <T>(url: string, init?: RequestInit) => Promise<T>,
) {
  function validate(result: Result) {
    if (!result || !result.version || typeof result.version.id !== 'string' || !result.version.id
      || !Number.isSafeInteger(result.version.revision) || result.version.revision < 0
      || (result.declaration != null && !validLifecycleFunctions([result.declaration]))) throw new Error('Invalid function mutation response.');
    return result;
  }
  function previous(before: Workbook, name: string) {
    const declaration = before.functions?.find((fn) => fn.name.toUpperCase() === name.toUpperCase());
    const version = declaration && before.functionRevisions?.[declaration.name];
    if (!declaration || !version) throw new Error('Missing function revision. Reload before continuing.');
    return { declaration, version };
  }
  return {
    async setFunction(before: Workbook, declaration: Declaration, previousName?: string): Promise<Workbook> {
      const old = previousName === undefined ? undefined : previous(before, previousName);
      const result = validate(await request<Result>('/api/workbook/functions', {
        method: 'PUT', body: JSON.stringify({ declaration, ...(old ? { previousName: old.declaration.name, expected: old.version } : {}) }),
      }));
      if (!result.declaration || !sameDeclaration(result.declaration, declaration)
        || (old && (result.version.id !== old.version.id || result.version.revision !== old.version.revision + (sameDeclaration(old.declaration, declaration) ? 0 : 1)))
        || (!old && (result.version.revision !== 0 || Object.values(before.functionRevisions ?? {}).some((version) => version.id === result.version.id)))) throw new Error('Invalid function mutation response.');
      const revisions = { ...before.functionRevisions };
      if (old) delete revisions[old.declaration.name];
      revisions[result.declaration.name] = result.version;
      return { ...before, functions: canonicalFunctions(old ? (before.functions ?? []).map((fn) => fn === old.declaration ? result.declaration! : fn) : [...(before.functions ?? []), result.declaration]), functionRevisions: revisions };
    },
    async deleteFunction(before: Workbook, name: string): Promise<Workbook> {
      const old = previous(before, name);
      const result = validate(await request<Result>('/api/workbook/functions/delete', {
        method: 'POST', body: JSON.stringify({ name: old.declaration.name, expected: old.version }),
      }));
      if (result.declaration != null || result.version.id !== old.version.id || result.version.revision !== old.version.revision) throw new Error('Invalid function mutation response.');
      const revisions = { ...before.functionRevisions }; delete revisions[old.declaration.name];
      return { ...before, functions: before.functions?.filter((fn) => fn !== old.declaration), functionRevisions: revisions };
    },
  };
}
