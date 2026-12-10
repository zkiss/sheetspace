import type { CSSProperties, RefObject } from 'react';
import type { GridAxisEntry } from '@grid/gridAxisProjection';
import type { VirtualItem } from '@tanstack/react-virtual';
import { columnIndexToLabel } from '@workbook/core/address';
import { type ColumnId, type SortCriterion } from '@workbook/core/model';
import './SheetGrid.css';
import { AxisResizeHandle } from './AxisResizeHandle';
import type { useAxisResize } from './useAxisResize';

export function SheetGridHeaders({
  columnHeaderRef,
  columns,
  columnLabels,
  sorting,
  selectedColumnIndices,
  virtualColumns,
  resize,
}: {
  resize?: ReturnType<typeof useAxisResize>;
  columnHeaderRef: RefObject<HTMLDivElement | null>;
  columns: readonly GridAxisEntry<ColumnId>[];
  columnLabels?: ReadonlyMap<ColumnId, string>;
  sorting?: readonly SortCriterion[];
  selectedColumnIndices?: ReadonlySet<number>;
  virtualColumns: readonly VirtualItem[];
}) {
  return (
    <div
      aria-rowindex={1}
      className="sheet-grid-header-row"
      data-testid="sheet-grid-header-row"
      role="row"
      style={{ position: 'sticky', top: 0 }}
    >
      <div
        aria-colindex={1}
        aria-label="Grid corner"
        className="sheet-grid-corner"
        role="columnheader"
        style={{ left: 0, position: 'sticky', top: 0 }}
      />
      {virtualColumns.map((virtualColumn) => {
        const column = columns[virtualColumn.index];
        if (!column) return null;
        const sort = column.kind === 'saved' ? sorting?.find((criterion) => criterion.columnId === column.id) : undefined;
        return (
          <div
            aria-hidden={column.kind === 'creating' ? true : undefined}
            aria-label={column.kind === 'creating' ? 'Creating column' : undefined}
            className={`sheet-grid-column-header${column.kind === 'creating' ? ' sheet-grid-axis-creating' : ''}${
              column.kind === 'saved' && selectedColumnIndices?.has(column.durableIndex) ? ' sheet-grid-axis-selected' : ''
            }`}
            data-axis-selection-mode={column.kind === 'saved' ? 'columns' : undefined}
            data-axis-id={column.kind === 'saved' ? column.id : undefined}
            data-motion-column={column.kind === 'saved' ? column.id : undefined}
            data-axis-durable-index={column.kind === 'saved' ? column.durableIndex : undefined}
            key={column.kind === 'creating' ? column.operationId : column.id}
            ref={column.kind === 'saved' && column.durableIndex === 0 ? columnHeaderRef : undefined}
            aria-colindex={column.kind === 'saved' ? column.durableIndex + 2 : undefined}
            aria-sort={sort?.direction}
            role="columnheader"
            style={{
              // The horizontal virtualizer's padding starts after the row header.
              // Its item coordinates therefore already share the data-cell origin.
              left: virtualColumn.start,
              minWidth: virtualColumn.size,
              position: 'absolute',
              top: 0,
              width: virtualColumn.size,
            } as CSSProperties}
          >
            {column.kind === 'creating' ? 'Creating…' : columnLabels?.get(column.id) ?? columnIndexToLabel(column.durableIndex)}
            {sort && <span className="sheet-grid-sort-arrow" aria-hidden="true">{sort.direction === 'ascending' ? '↓' : '↑'}</span>}
            {column.kind === 'saved' && resize && <AxisResizeHandle axis="column" id={column.id}
              label={columnIndexToLabel(column.durableIndex)} size={virtualColumn.size} resize={resize} />}
          </div>
        );
      })}
    </div>
  );
}
