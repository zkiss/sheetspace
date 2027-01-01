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
    const first = coordinator.serialize(async () => { await predecessor.promise; events.push('predecessor'); });
    const atomic = coordinator.serialize(async () => { events.push('capture'); await admission.promise; events.push('adopt'); });
    const next = coordinator.serialize(async () => { events.push('successor'); });
    expect(events).toEqual([]);
    predecessor.resolve();
    await first;
    await Promise.resolve();
    expect(events).toEqual(['predecessor', 'capture']);
    admission.resolve();
    await Promise.all([atomic, next]);
    expect(events).toEqual(['predecessor', 'capture', 'adopt', 'successor']);
  });

  it('reloads once after an uncertain failure and discards queued work without retrying', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const workbook = workbookWithSheets([]);
    const pending = deferred<void>();
    const loadWorkbook = vi.fn().mockResolvedValue(workbook);
    const reconcile = vi.fn();
    coordinator.setRecovery({ currentWorkbook: () => workbook, loadWorkbook, reconcile });
    const send = vi.fn(async () => { await pending.promise; });
    const stale = vi.fn();
    const first = coordinator.serialize(send);
    const queued = coordinator.serialize(async () => { stale(); });
    pending.reject(new Error('connection lost'));
    await expect(first).rejects.toThrow('connection lost');
    await expect(queued).rejects.toThrow('previous save failed');
    expect(send).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
    expect(loadWorkbook).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledOnce();
    expect(coordinator.beforeRecovery()).toBeUndefined();
    await coordinator.serialize(async () => { stale(); });
    expect(stale).toHaveBeenCalledOnce();
  });

  it('releases a requested pre-reload snapshot after its consumer takes it', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const workbook = workbookWithSheets([sheetDocument({ id: 'one', name: 'One' })]);
    coordinator.setRecovery({ currentWorkbook: () => workbook, loadWorkbook: async () => workbook, reconcile: () => {} });
    await expect(coordinator.serialize(async () => { throw new Error('offline'); }, true)).rejects.toThrow('offline');
    expect(coordinator.beforeRecovery()).toBe(workbook);
    expect(coordinator.beforeRecovery()).toBeUndefined();
  });

  it('blocks queued mutations after failure until authoritative reload', async () => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const held = deferred<void>();
    const second = vi.fn();
    const first = coordinator.serialize(async () => { await held.promise; throw new Error('failed'); });
    const next = coordinator.serialize(async () => { second(); });
    expect(second).not.toHaveBeenCalled();
    held.resolve();
    await expect(first).rejects.toThrow('failed');
    await expect(next).rejects.toThrow('previous save failed');
    expect(second).not.toHaveBeenCalled();
    const workbook = workbookWithSheets([]);
    await coordinator.reloadWorkbook({ currentWorkbook: () => workbook, loadWorkbook: async () => workbook, reconcile: () => {} });
    await coordinator.serialize(async () => { second(); });
    expect(second).toHaveBeenCalledOnce();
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
    await coordinator.reloadWorkbook({ currentWorkbook: () => before, loadWorkbook: async () => incoming, reconcile });
    expect(events).toEqual(['missing', 'published']);
  });

  it.each([undefined, { manifest: {} }])('rejects a malformed snapshot without changing confirmed revision %j', async (incoming) => {
    const coordinator = new WorkbookPersistenceCoordinator();
    const sheet = sheetDocument({ id: 'existing', name: 'Existing', revision: 2 });
    const before = workbookWithSheets([sheet]);
    const reconcile = vi.fn();
    coordinator.recordRevision(sheet.id, 2);
    await expect(coordinator.reloadWorkbook({ currentWorkbook: () => before, loadWorkbook: async () => incoming as unknown as Workbook, reconcile })).rejects.toThrow('Could not load the latest workbook.');
    expect(reconcile).not.toHaveBeenCalled();
    expect(coordinator.revision(sheet.id)).toBe(2);
  });
});

it('does not reload again when a request already adopted an authoritative snapshot before failing', async () => {
  const coordinator = new WorkbookPersistenceCoordinator();
  const workbook = workbookWithSheets([]);
  const loadWorkbook = vi.fn(async () => workbook);
  const reconcile = vi.fn();
  const context = { currentWorkbook: () => workbook, loadWorkbook, reconcile };
  coordinator.setRecovery(context);
  const stale = vi.fn();
  const inFlight = coordinator.serialize(async () => {
    coordinator.adoptWorkbookSnapshot(await loadWorkbook(), context);
    throw new Error('request failed after reload');
  });
  const queued = coordinator.serialize(async () => { stale(); });
  await expect(inFlight).rejects.toThrow('request failed after reload');
  await expect(queued).rejects.toThrow('previous save failed');
  expect(loadWorkbook).toHaveBeenCalledOnce();
  expect(reconcile).toHaveBeenCalledOnce();
  expect(stale).not.toHaveBeenCalled();
  expect(coordinator.recoveryFailed()).toBe(false);
  await coordinator.serialize(async () => { stale(); });
  expect(stale).toHaveBeenCalledOnce();
});
