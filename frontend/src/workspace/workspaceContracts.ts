import type { WorkbookOperationResult } from '@application/core/userActions';
import type { SheetFrameSize, WorkspacePosition } from '@workbook/core/model';

export type GridAxisMenuTarget = { kind: 'row' | 'column'; axisId: string; deleteIds?: readonly string[] };

export type GridMenuTarget =
  | { kind: 'cell'; rowId: string; columnId: string; selected: boolean }
  | GridAxisMenuTarget;

export type PendingSheetMenu = {
  target?: GridMenuTarget;
  sheetId: string;
  x: number;
  y: number;
};

export type SheetFrameLayoutCommands = {
  moveSheetFrame: (sheetId: string, position: WorkspacePosition) => WorkbookOperationResult | void;
  resizeSheetFrame: (sheetId: string, position: WorkspacePosition, frameSize: SheetFrameSize) => WorkbookOperationResult | void;
  setSheetVisualScale: (sheetId: string, visualScale: number, position?: WorkspacePosition) => void;
};

export type WorkspaceViewport = {
  x: number;
  y: number;
  scale: number;
};

export type SheetFrameDrag = {
  pointerId: number;
  sheetId: string;
  startClientX: number;
  startClientY: number;
  startPosition: WorkspacePosition;
};

export type SheetFrameResizeDirection = {
  horizontal: -1 | 0 | 1;
  vertical: -1 | 0 | 1;
};

export type SheetFrameResize = {
  pointerId: number;
  sheetId: string;
  startClientX: number;
  startClientY: number;
  startPosition: WorkspacePosition;
  startFrameSize: SheetFrameSize;
  startVisualScale: number;
  direction: SheetFrameResizeDirection;
};

export type SheetFrameScale = {
  pointerId: number;
  sheetId: string;
  startClientX: number;
  startClientY: number;
  startVisualScale: number;
  startPosition: WorkspacePosition;
  startFrameSize: SheetFrameSize;
  direction: SheetFrameResizeDirection;
};
