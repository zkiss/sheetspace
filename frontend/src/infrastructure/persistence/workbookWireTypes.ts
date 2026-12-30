import type { ModelColumnType, SheetFrameSize, SheetPresentation, Workbook, WorkspacePosition, SortCriterion } from '@workbook/core/model';
import type { ModelFormulaBindings } from '@workbook/core/modelFormula';

export type WorkbookManifestResponse = {
  version: number;
  revision: number;
  sheetIds: string[];
};

export type CellContentResponse = {
  rowId: string;
  columnId: string;
  content: string;
};

export type SheetDocumentResponse = {
  id: string;
  revision: number;
  name: string;
  frame: {
    position: Partial<WorkspacePosition>;
    size?: Partial<SheetFrameSize>;
    visualScale: number;
    zIndex: number;
  };
  presentation: Omit<SheetPresentation, 'formatOverrides'> & { formatOverrides?: Partial<NonNullable<SheetPresentation['formatOverrides']>> };
  content: {
    kind: 'tabular';
    rows: string[];
    columns: string[];
    cells: CellContentResponse[];
  };
  modelId?: string;
  modelColumnBindings?: Record<string, string>;
  columnNames?: Record<string, string>;
  modelFormulaBindings?: ModelFormulaBindings;
  sorting?: readonly SortCriterion[];
};

export type WorkbookBundleResponse = {
  manifest: WorkbookManifestResponse;
  documents: SheetDocumentResponse[];
  dataModels: DataModelResponse[];
  functions: NonNullable<Workbook['functions']>;
  functionRevisions?: NonNullable<Workbook['functionRevisions']>;
};

export type DataModelResponse = { id: string; name: string; columns: ModelColumnResponse[]; revision: number };
export type ModelColumnResponse = { id: string; name: string; kind: 'manual' | 'calculated'; type: ModelColumnType; formula?: string };

