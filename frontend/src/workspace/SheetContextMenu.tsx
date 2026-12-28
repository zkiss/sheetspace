import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  SheetDocument,
  SheetZOrderDirection,
} from '@workbook/core/model';
import type { PendingSheetMenu } from './workspaceContracts';
import { FLOATING_OVERLAY_Z_INDEX } from '@shared/styles/styleTokens';
import '@workspace/SheetContextMenu.css';
import { parseCommandNumber } from '@shared/commandNumberField';
import { sheetScaleField } from './sheetScaleEntry';

export function SheetContextMenu({
  menu,
  modelControls,
  gridActions,
  onSort,
  extraction,
  onAppendColumn,
  onAppendRow,
  onChangeZOrder,
  onDelete,
  onRename,
  onSetScale,
  sheet,
}: {
  menu: PendingSheetMenu;
  modelControls?: ReactNode;
  gridActions?: readonly { id: string; label: string; run: () => void; unavailable?: string }[];
  onSort?: () => void;
  extraction?: { run: () => void; unavailable?: string };
  onAppendColumn: (sheetId: string) => void;
  onAppendRow: (sheetId: string) => void;
  onChangeZOrder: (sheetId: string, direction: SheetZOrderDirection) => void;
  onDelete: (sheetId: string) => void;
  onRename: (sheet: SheetDocument) => void;
  onSetScale: (sheetId: string, visualScale: number) => void;
  sheet: SheetDocument;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = overlay.current;
    if (!element) return;
    const position = () => {
      const bounds = element.getBoundingClientRect();
      element.style.left = `${Math.max(0, Math.min(menu.x, window.innerWidth - bounds.width))}px`;
      element.style.top = `${Math.max(0, Math.min(menu.y, window.innerHeight - bounds.height))}px`;
    };
    position();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(element);
    window.addEventListener('resize', position);
    return () => { observer?.disconnect(); window.removeEventListener('resize', position); };
  }, [menu.x, menu.y]);
  const [scaleError, setScaleError] = useState('');
  const field = sheetScaleField(sheet.frame.visualScale);
  const [scale, setScale] = useState(String(sheet.frame.visualScale * 100));
  useEffect(() => { setScale(String(sheet.frame.visualScale * 100)); setScaleError(''); }, [sheet.id, sheet.frame.visualScale]);
  const commitScale = () => {
    const parsed = parseCommandNumber(field, scale);
    if (!parsed.ok) { setScaleError(parsed.message); return; }
    onSetScale(sheet.id, parsed.value / 100);
  };
  return (
    <div
      ref={overlay}
      aria-label={`${sheet.name} ${menu.target?.kind ?? 'sheet'} menu`}
      className="sheet-context-menu"
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      role="menu"
      style={{
        left: menu.x,
        top: menu.y,
        zIndex: FLOATING_OVERLAY_Z_INDEX,
      }}
    >
      {menu.target ? <>
        {menu.target.kind === 'column' && onSort && <button type="button" role="menuitem" onClick={onSort}>Sort by this column…</button>}
        {gridActions?.map(({ id, label, run, unavailable }) => <button key={id} type="button" role="menuitem" disabled={Boolean(unavailable)} title={unavailable} onClick={run}>{label}</button>)}
      </> : <>
      {!sheet.modelId && <><button type="button" role="menuitem" onClick={() => onAppendRow(sheet.id)}>
        Append row
      </button>
      <button type="button" role="menuitem" onClick={() => onAppendColumn(sheet.id)}>
        Append column
      </button></>}
      {extraction && <button type="button" role="menuitem" disabled={Boolean(extraction.unavailable)} title={extraction.unavailable} onClick={extraction.run}>Extract to new sheet</button>}
      <div aria-label="Display scale" className="sheet-context-menu-scale">
        <span className="sheet-context-menu-scale-label">Display scale</span>
        <label>
          <input aria-label="Display scale percentage" max={field.max} min={field.min} onChange={(event) => { setScale(event.currentTarget.value); setScaleError(''); }} onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            commitScale();
          }} step="any" type="number" value={scale} />
          <span className="sheet-context-menu-scale-unit">%</span>
        </label>
        <button onClick={commitScale} type="button">Set scale</button>
        {scaleError && <p role="alert" className="form-error">{scaleError}</p>}
      </div>
      {onSort && <button type="button" role="menuitem" onClick={onSort}>Sort…</button>}
      {modelControls}
      <button type="button" role="menuitem" onClick={() => onChangeZOrder(sheet.id, 'top')}>
        Bring to front
      </button>
      <button type="button" role="menuitem" onClick={() => onChangeZOrder(sheet.id, 'up')}>
        Bring forward
      </button>
      <button type="button" role="menuitem" onClick={() => onChangeZOrder(sheet.id, 'down')}>
        Send backward
      </button>
      <button type="button" role="menuitem" onClick={() => onChangeZOrder(sheet.id, 'bottom')}>
        Send to back
      </button>
      <button type="button" role="menuitem" onClick={() => onRename(sheet)}>
        Rename
      </button>
      <button
        type="button"
        role="menuitem"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => onDelete(sheet.id)}
      >
        Delete
      </button>
      </>}
    </div>
  );
}
