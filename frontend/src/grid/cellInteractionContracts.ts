import type { StableCellIdentity, StableCellRange } from '@workbook/core/model';
import type { CellKey } from '@workbook/core/address';
import type { CellWriteResult } from '@application/core/userActions';

export type CellContentCommands = {
  updateCellContent: (sheetId: string, cellKey: CellKey, raw: string) => CellWriteResult;
  writeCells: (writes: readonly { sheetId: string; rowId: string; columnId: string; raw: string }[]) => CellWriteResult;
};

export type CellTarget = {
  sheetId: string;
  cell: StableCellIdentity;
};

export type CellSelectionMode = 'cells' | 'rows' | 'columns';

// The selected rectangle is deliberately expressed in stable identities, rather
// than A1 addresses or mounted DOM nodes.  Axis projection can consequently
// change while a selection remains meaningful.
export type CellSelection = {
  mode: CellSelectionMode;
  anchor: CellTarget;
  extent: CellTarget;
  members?: readonly string[];
};

export type ReferenceNavigationTarget =
  | { kind: 'cell'; target: CellTarget }
  | { kind: 'range'; sheetId: string; range: StableCellRange };

// Each edit session carries a fresh identity so callbacks from a closed
// editor cannot affect a later session on the same cell.
export type CellEditSession = {
  target: CellTarget;
  sessionId: number;
  draft: string;
  selection?: { start: number; end: number };
  scrollTop?: number;
  readOnly?: boolean;
  validationMessage?: string;
};

export type CellNavigationDirection = 'left' | 'right' | 'up' | 'down';

/** A normalized keyboard movement request, kept independent of DOM events. */
export type CellNavigationKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'
  | 'Home' | 'End' | 'Tab' | 'Enter';

export type CellNavigationRequest = {
  key: CellNavigationKey;
  shift?: boolean;
  command?: boolean;
  alt?: boolean;
};

// A start establishes a fresh pointer owner; continuations must match it.
export type SelectionGesture = { owner: symbol; start?: boolean };
