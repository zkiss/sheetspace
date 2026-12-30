import type { ModelFormulaBindings } from './modelFormula';

export const WORKBOOK_SCHEMA_VERSION = 1;
export const DEFAULT_SHEET_FRAME_SIZE: SheetFrameSize = { width: 240, height: 160 };
export const MIN_SHEET_VISUAL_SCALE = 0.1;
export const MAX_SHEET_VISUAL_SCALE = 8;
export const DEFAULT_SHEET_VISUAL_SCALE = 1;
export function isValidSheetVisualScale(scale: number): boolean { return Number.isFinite(scale) && scale >= MIN_SHEET_VISUAL_SCALE && scale <= MAX_SHEET_VISUAL_SCALE; }
/** Normalizes user and viewport-derived scale values to the persisted sheet-scale range. */
export function clampSheetVisualScale(scale: number): number {
  const finiteScale = Number.isFinite(scale) && scale > 0 ? scale : DEFAULT_SHEET_VISUAL_SCALE;
  return Math.min(MAX_SHEET_VISUAL_SCALE, Math.max(MIN_SHEET_VISUAL_SCALE, finiteScale));
}

export type SheetId = string;
export type RowId = string;
export type ColumnId = string;
export type CellIdentityKey = string;
export type WorkbookManifest = { version: typeof WORKBOOK_SCHEMA_VERSION; revision: number; sheetIds: SheetId[] };
export type ModelColumnType = 'string' | 'int' | 'float' | 'boolean' | 'date' | 'datetime';
export type ModelColumn = { id: string; name: string; kind: 'manual'; type: ModelColumnType; formula?: never } | { id: string; name: string; kind: 'calculated'; type: ModelColumnType; formula: string };
export type DataModel = { id: string; name: string; columns: readonly ModelColumn[] };
export type FunctionRevision = { id: string; revision: number };
export type CustomFunctionParameter = { name: string; type: ModelColumnType };
export type CustomFunction = { name: string; parameters: readonly CustomFunctionParameter[]; body: string };
/** Canonical declaration order; names are validated ASCII identifiers, independent of locale. */
export function canonicalFunctions(functions: readonly CustomFunction[]): CustomFunction[] {
  return [...functions].sort((a, b) => {
    const left = a.name.toUpperCase(), right = b.name.toUpperCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
}
export type Workbook = { manifest: WorkbookManifest; documents: Record<SheetId, SheetDocument>; dataModels?: Readonly<Record<string, DataModel>>; modelRevisions?: Readonly<Record<string, number>>; functionRevisions?: Readonly<Record<string, FunctionRevision>>; functions?: readonly CustomFunction[] };
/** Stable declaration-to-grid association. It is deliberately keyed by model property ID, never name or position. */
export type SortCriterion = { columnId: ColumnId; direction: 'ascending' | 'descending' };
export type SheetDocument = { sorting?: readonly SortCriterion[]; id: SheetId; revision: number; name: string; frame: FrameState; presentation: SheetPresentation; content: TabularContent; columnNames?: Readonly<Record<ColumnId, string>>; modelId?: string; modelColumnBindings?: Readonly<Record<string, ColumnId>>; modelFormulaBindings?: ModelFormulaBindings };
export type FrameState = { position: WorkspacePosition; size: SheetFrameSize; visualScale: number; zIndex: number };
export type TabularContent = { kind: 'tabular'; rows: RowId[]; columns: ColumnId[]; cells: Record<CellIdentityKey, string> };
export type StableCellIdentity = { rowId: RowId; columnId: ColumnId };
export type StableCellRange = { start: StableCellIdentity; end: StableCellIdentity };
export type WorkspacePosition = { x: number; y: number };
export type SheetFrameSize = { width: number; height: number };
export type SheetFrameProjection = Pick<SheetDocument, 'id' | 'name'> & FrameState;
export type SheetTabularProjection = Pick<SheetDocument, 'id' | 'name' | 'revision'> & TabularContent;
export type ValidationResult = { ok: true; name: string } | { ok: false; reason: 'empty' | 'duplicate' };
export type MutationResult<T> = { ok: true; value: T } | { ok: false; reason: 'empty' | 'duplicate' | 'unknown-sheet' };
export type SheetZOrderDirection = 'up' | 'down' | 'top' | 'bottom';

export type SheetPresentation = { rowHeights: Record<RowId, number>; columnWidths: Record<ColumnId, number>; formatOverrides?: SheetFormatOverrides };
export type AxisSizeWrite = { axis: 'row' | 'column'; axisId: string; size: number | null };
/** A write changes only the listed properties; `null` removes that local property. */
export type AppearanceWrite = { scope: 'row' | 'column' | 'cell'; targetId: string; properties: AppearancePatch };
/** Kept as the formatting-write name while persistence is migrated to appearance terminology. */
export type FormatWrite = AppearanceWrite;

export type NumberFormat =
  | { kind: 'general' }
  | { kind: 'number'; precision: number }
  | { kind: 'percent'; precision: number };

/** A missing property inherits; an explicit default-valued property remains an override. */
export type FontWeight = 'normal' | 'bold';
export type HorizontalAlignment = 'general' | 'left' | 'center' | 'right';
/** `automatic` and `none` are stored values, not shorthand for inheritance. */
export type TextColor = 'automatic' | `#${string}`;
export type FillColor = 'none' | `#${string}`;
export type CellAppearance = {
  numberFormat?: NumberFormat;
  fontWeight?: FontWeight;
  horizontalAlignment?: HorizontalAlignment;
  textColor?: TextColor;
  fillColor?: FillColor;
};
export type AppearancePatch = { [Property in keyof CellAppearance]?: CellAppearance[Property] | null };
export type CellFormat = CellAppearance;
export type SheetFormatOverrides = {
  rows: Record<RowId, CellFormat>;
  columns: Record<ColumnId, CellFormat>;
  cells: Record<CellIdentityKey, CellFormat>;
};
