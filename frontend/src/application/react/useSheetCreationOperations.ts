import { useCallback, useRef, useState } from 'react';
import type { SaveStatus } from '@application/core/state';
import type { CreatingSheetFrame } from '@application/core/sheetCreationState';
import { clampSheetVisualScale, DEFAULT_SHEET_FRAME_SIZE, type SheetDocument, type Workbook, type WorkspacePosition } from '@workbook/core/model';
import { sheetsInOrder } from '@workbook/read/queries';
import { validateSheetName } from '@workbook/mutations/operations';
import { workbookApi, type WorkbookApi } from '@infrastructure/persistence/workbookApi';
import type { SheetCreationReceipt } from '@infrastructure/persistence/sheetCreationReceipt';

export function useSheetCreationOperations({
  schedule,
  currentWorkbook,
  resolvedApiClient,
  settleCreation,
  reserveHistory,
}: {
  schedule: <T>(request: () => Promise<T>) => Promise<T>;
  currentWorkbook: () => Workbook;
  resolvedApiClient: Partial<WorkbookApi>;
  reserveHistory?: () => { identity: number; generation: number };
  settleCreation: (baseline: Workbook, request: CreatingSheetFrame, receipt: SheetCreationReceipt, reservation?: { identity: number; generation: number }) => SheetDocument | undefined;
}) {
  const [creatingFrames, setCreatingFrames] = useState<CreatingSheetFrame[]>([]);
  const [failures, setFailures] = useState<Set<string>>(() => new Set());
  const reservedNames = useRef(new Set<string>());
  const latestCreation = useRef<string | null>(null);
  const creatingFramesRef = useRef(creatingFrames);
  creatingFramesRef.current = creatingFrames;

  const createSheet = useCallback((name: string, position: WorkspacePosition, viewportScale = 1, onCreated?: (sheet: SheetDocument) => void) => {
    const workbook = currentWorkbook();
    const validation = validateSheetName(name, sheetsInOrder(workbook));
    if (!validation.ok) return validation;
    if (reservedNames.current.has(validation.name)) return { ok: false as const, reason: 'duplicate' as const };

    const reservation = reserveHistory?.();
    const operationKey = crypto.randomUUID();
    latestCreation.current = operationKey;
    reservedNames.current.add(validation.name);
    const zIndex = Math.max(0, ...sheetsInOrder(workbook).map((sheet) => sheet.frame.zIndex), ...creatingFramesRef.current.map((frame) => frame.zIndex)) + 1;
    const visualScale = clampSheetVisualScale(1 / viewportScale);
    const creatingFrame: CreatingSheetFrame = {
      kind: 'creating', operationKey, name: validation.name, position,
      size: DEFAULT_SHEET_FRAME_SIZE, visualScale, zIndex,
    };
    creatingFramesRef.current = [...creatingFramesRef.current, creatingFrame];
    setCreatingFrames((frames) => [...frames, creatingFrame]);
    setFailures((previous) => { const next = new Set(previous); next.delete(validation.name); return next; });

    {
      const request = resolvedApiClient.createSheet ?? workbookApi.createSheet;
      const run = async () => {
        const baseline = currentWorkbook();
        const receipt = await request({ name: validation.name, position, visualScale, zIndex, expectedMembershipRevision: baseline.manifest.revision });
        const sheet = settleCreation(baseline, creatingFrame, receipt, reservation);
        if (!sheet) throw new Error('Unresolved sheet creation.');
        const removeFrame = (frames: CreatingSheetFrame[]) => frames.filter((frame) => frame.operationKey !== operationKey);
        creatingFramesRef.current = removeFrame(creatingFramesRef.current);
        setCreatingFrames(removeFrame);
        reservedNames.current.delete(validation.name);
        if (latestCreation.current === operationKey) onCreated?.(sheet);
      };
      const pending = schedule(run);
      void pending.catch(() => {
        creatingFramesRef.current = creatingFramesRef.current.filter((frame) => frame.operationKey !== operationKey);
        setCreatingFrames((frames) => frames.filter((frame) => frame.operationKey !== operationKey));
        reservedNames.current.delete(validation.name);
        setFailures((previous) => new Set(previous).add(validation.name));
      });
    }
    return validation;
  }, [schedule, currentWorkbook, resolvedApiClient, settleCreation, reserveHistory]);

  const saveStatus: SaveStatus = failures.size > 0 ? 'failed' : creatingFrames.length > 0 ? 'saving' : 'saved';
  return { createSheet, creatingFrames, hasPendingCreations: () => creatingFramesRef.current.length > 0, clearFailures: () => setFailures(new Set()), saveStatus };
}
