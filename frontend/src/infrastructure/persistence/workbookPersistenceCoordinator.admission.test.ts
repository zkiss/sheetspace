import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@test-support/apiClients';
import { sheetDocument, workbookWithSheets } from '@test-support/workbookFactories';
import type { Workbook } from '@workbook/core/model';
import { WorkbookPersistenceCoordinator } from './workbookPersistenceCoordinator';

describe('complete workbook reservations', () => {
  it('waits for every preceding sheet and blocks all successors including new membership', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const predecessor = deferred<void>();
    const admission = deferred<void>();
    const events: string[] = [];
    const first = coordinator.serialize(['other'], async () => { await predecessor.promise; events.push('predecessor'); });
    const atomic = coordinator.serializeWorkbook(async () => { events.push('capture'); await admission.promise; events.push('adopt'); });
    const next = coordinator.serialize(['new-sheet'], async () => { events.push('successor'); });
    expect(events).toEqual([]);
    predecessor.resolve();
    await first;
    await Promise.resolve();
    expect(events).toEqual(['predecessor', 'capture']);
    admission.resolve();
    await Promise.all([atomic, next]);
    expect(events).toEqual(['predecessor', 'capture', 'adopt', 'successor']);
  });

  it('serializes workbook reservations and releases them after failures', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const held = deferred<void>();
    const second = vi.fn();
    const first = coordinator.serializeWorkbook(async () => { await held.promise; throw new Error('failed'); });
    const next = coordinator.serializeWorkbook(async () => { second(); });
    expect(second).not.toHaveBeenCalled();
    held.resolve();
    await expect(first).rejects.toThrow('failed');
    await next;
    await coordinator.serializeWorkbook(async () => { second(); });
    expect(second).toHaveBeenCalledTimes(2);
  });
});

describe('authoritative workbook adoption', () => {
  it('updates revisions and missing-sheet listeners before publishing a snapshot', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const sheet = sheetDocument({ id: 'existing', name: 'Existing', revision: 1 });
    const removed = sheetDocument({ id: 'removed', name: 'Removed', revision: 1 });
    const before = workbookWithSheets([sheet, removed]);
    const incoming = workbookWithSheets([{ ...sheet, revision: 2 }]);
    const events: string[] = [];
    coordinator.recordRevision(removed.id, removed.revision);
    coordinator.subscribeToMissingSheets((id) => {
      expect(id).toBe(removed.id);
      expect(coordinator.revision(sheet.id)).toBe(2);
      expect(coordinator.revision(removed.id)).toBeUndefined();
      events.push('missing');
    });
    const reconcile = vi.fn((workbook: Workbook) => {
      expect(workbook).toBe(incoming);
      expect(coordinator.isSheetMissing(removed.id)).toBe(true);
      events.push('published');
    });
    await coordinator.transactWorkbook({ currentWorkbook: () => before, loadWorkbook: async () => incoming, reconcile },
      async ({ capture }) => capture());
    expect(events).toEqual(['missing', 'published']);
  });

  it.each([undefined, { manifest: {} }])('rejects a malformed snapshot without changing confirmed revision %j', async (incoming) => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const sheet = sheetDocument({ id: 'existing', name: 'Existing', revision: 2 });
    const before = workbookWithSheets([sheet]);
    const reconcile = vi.fn();
    coordinator.recordRevision(sheet.id, 2);
    await expect(coordinator.transactWorkbook({ currentWorkbook: () => before, loadWorkbook: async () => incoming as unknown as Workbook, reconcile },
      async ({ capture }) => capture())).rejects.toThrow('Could not load the latest workbook.');
    expect(reconcile).not.toHaveBeenCalled();
    expect(coordinator.revision(sheet.id)).toBe(2);
  });
});
