import { expect, it } from 'vitest';
import type { Workbook } from '@workbook/core/model';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import { settleScopedLifecycle } from './settleScopedLifecycle';

it('updates only acknowledged revisions while preserving later optimistic sheet edits', () => {
  const before = workbookWithSheets([sheetDocument({ id: 'a', name: 'A' }), sheetDocument({ id: 'b', name: 'B' })]);
  const planned: Workbook = { ...before, documents: { ...before.documents, a: { ...before.documents.a, name: 'Renamed', revision: 1 } } };
  const current = { ...planned, documents: { ...planned.documents, b: { ...planned.documents.b, name: 'Local' } } };
  const result = settleScopedLifecycle(current, before, { workbook: planned, scope: { changedSheets: ['a'], deletedSheets: [], changedModels: [], deletedModels: [], membershipChanged: false, functionsChanged: false } });
  expect(result.documents.a.name).toBe('Renamed');
  expect(result.documents.a.revision).toBe(1);
  expect(result.documents.b.name).toBe('Local');
});
