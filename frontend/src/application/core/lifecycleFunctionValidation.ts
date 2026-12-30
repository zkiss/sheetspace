import type { Workbook } from '@workbook/core/model';

export function validLifecycleFunctions(functions: Workbook['functions']): boolean {
  if (!Array.isArray(functions)) return false;
  if (!functions.every((fn) => fn && typeof fn === 'object' && !Array.isArray(fn) && typeof fn.name === 'string' && typeof fn.body === 'string'
    && Array.isArray(fn.parameters) && fn.parameters.every((parameter: { name: string; type: string }) => parameter && typeof parameter === 'object' && !Array.isArray(parameter) && typeof parameter.name === 'string'
      && ['int', 'float', 'string', 'boolean'].includes(parameter.type)))) return false;
  return new Set(functions.map((fn) => fn.name.toUpperCase())).size === functions.length;
}

export function validLifecycleBundle(bundle: { manifest: { revision: number }; documents: { revision: number }[]; dataModels: unknown[]; functions?: Workbook['functions'] }): boolean {
  const revision = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
  return Boolean(bundle.manifest && revision(bundle.manifest.revision) && Array.isArray(bundle.documents)
    && bundle.documents.every((document) => document && revision(document.revision))
    && Array.isArray(bundle.dataModels) && validLifecycleFunctions(bundle.functions));
}

export function validFunctionRevisions(functions: NonNullable<Workbook['functions']>, revisions: Workbook['functionRevisions']): boolean {
  if (!revisions || typeof revisions !== 'object' || Array.isArray(revisions)) return functions.length === 0 && revisions === undefined;
  const names = functions.map(({ name }) => name), versions = Object.values(revisions);
  return Object.keys(revisions).length === names.length && names.every((name) => revisions[name])
    && versions.every((version) => version && typeof version.id === 'string' && !!version.id && Number.isSafeInteger(version.revision) && version.revision >= 0)
    && new Set(versions.map((version) => version.id)).size === versions.length;
}
