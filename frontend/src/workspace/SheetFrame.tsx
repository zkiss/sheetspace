import { useEffect, useRef, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { SheetFrameProjection } from '@workbook/core/model';
import type { SheetFrameResizeDirection } from './workspaceContracts';
import type { WorkspaceViewport } from './workspaceContracts';
import type { SheetPresentation } from './maximiseGeometry';
import { clampSheetFrameSize, effectiveSheetScreenScale, SHEET_HEADER_HEIGHT } from '@workspace/workspaceGeometry';
import { resolveSheetRenderingMode } from '@workspace/sheetRenderingMode';
import { isSheetContextTarget } from './workspaceEventPolicy';
import '@workspace/SheetFrame.css';

const SHEET_FRAME_RESIZE_HANDLES: [string, SheetFrameResizeDirection][] = [
  ['top', { horizontal: 0, vertical: -1 }],
  ['right', { horizontal: 1, vertical: 0 }],
  ['bottom', { horizontal: 0, vertical: 1 }],
  ['left', { horizontal: -1, vertical: 0 }],
  ['top-left', { horizontal: -1, vertical: -1 }],
  ['top-right', { horizontal: 1, vertical: -1 }],
  ['bottom-right', { horizontal: 1, vertical: 1 }],
  ['bottom-left', { horizontal: -1, vertical: 1 }],
];

export function SheetFrame({
  children,
  columnCount,
  frame,
  modelName,
  isActiveSheet,
  isNavigationReveal,
  retainDetailedBody,
  extractionHandoff,
  extractionSource,
  extractionReady,
  extractionWaitingZIndex,
  presentationZIndex,
  presentation,
  overview,
  onDetailedFocusDisplaced,
  onDetailedBodyAvailable,
  onDetailedNativeFocusReleased,
  onRenderingModeChange,
  onOpenSheetMenu,
  onMaximise,
  onResizeCancel,
  onResizeMove,
  onResizeStart,
  onResizeStop,
  onSheetFrameDragCancel,
  onSheetFrameInteraction,
  onSheetFrameDragMove,
  onSheetFrameDragStart,
  onSheetFrameDragStop,
  onSelectSheet,
  rowCount,
  viewportScale,
}: {
  children: (scrollContainerRef: RefObject<HTMLDivElement | null>) => ReactNode;
  columnCount: number;
  frame: SheetFrameProjection;
  modelName?: string;
  isActiveSheet: boolean;
  isNavigationReveal: boolean;
  /** Retain an existing detailed body during editing or a gesture; never reveal one solely for a culling pin. */
  retainDetailedBody?: boolean;
  extractionHandoff?: boolean;
  extractionSource?: boolean;
  extractionReady?: boolean;
  extractionWaitingZIndex?: number;
  presentationZIndex?: number;
  presentation?: { sample: SheetPresentation; viewport: WorkspaceViewport };
  overview?: ReactNode;
  /** Reports that replacing this detailed body displaced native grid focus. */
  onDetailedFocusDisplaced?: () => void;
  /** Reports that this frame has a detailed body that can accept grid focus. */
  onDetailedBodyAvailable?: () => void;
  /** Reports native grid focus leaving the detailed body. */
  onDetailedNativeFocusReleased?: () => void;
  onRenderingModeChange?: (sheetId: string, mode: 'detailed' | 'overview') => void;
  onOpenSheetMenu: (sheetId: string, event: MouseEvent<HTMLElement>) => void;
  onMaximise?: (keyboard: boolean) => void;
  onResizeCancel: (event: PointerEvent<HTMLElement>) => void;
  onResizeMove: (event: PointerEvent<HTMLElement>) => void;
  onResizeStart: (sheetId: string, direction: SheetFrameResizeDirection, event: PointerEvent<HTMLElement>) => void;
  onResizeStop: (event: PointerEvent<HTMLElement>) => void;
  onSheetFrameDragCancel: (event: PointerEvent<HTMLElement>) => void;
  onSheetFrameInteraction: () => void;
  onSheetFrameDragMove: (event: PointerEvent<HTMLElement>) => void;
  onSheetFrameDragStart: (sheetId: string, event: PointerEvent<HTMLElement>) => void;
  onSheetFrameDragStop: (event: PointerEvent<HTMLElement>) => void;
  onSelectSheet: () => void;
  rowCount: number;
  viewportScale: number;
}) {
  const frameSize = clampSheetFrameSize(frame.size);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const screenScale = effectiveSheetScreenScale(viewportScale, frame.visualScale);
  const renderingModeRef = useRef(resolveSheetRenderingMode(screenScale));
  const requestedRenderingMode = resolveSheetRenderingMode(screenScale, renderingModeRef.current);
  renderingModeRef.current = requestedRenderingMode;
  const previousRenderingMode = useRef(requestedRenderingMode);
  const renderingMode = presentation || extractionHandoff || extractionSource || (retainDetailedBody && previousRenderingMode.current === 'detailed')
    ? 'detailed'
    : requestedRenderingMode;
  const bodyHadFocus = useRef(false);

  useEffect(() => {
    const previousMode = previousRenderingMode.current;
    if (previousMode === 'detailed' && renderingMode === 'overview' && bodyHadFocus.current) {
      // The detailed grid is about to disappear. Keep focus in the frame rather
      // than allowing the browser to strand it on document.body. The workspace
      // owns the eventual destination because overview selection may change it.
      onDetailedFocusDisplaced?.();
      bodyRef.current?.focus({ preventScroll: true });
    }
    if (renderingMode === 'detailed') onDetailedBodyAvailable?.();
    onRenderingModeChange?.(frame.id, renderingMode);
    previousRenderingMode.current = renderingMode;
  }, [frame.id, onDetailedBodyAvailable, onDetailedFocusDisplaced, onRenderingModeChange, renderingMode]);

  return (
    <article
      aria-label={`Sheet ${frame.name}`}
      className={`sheet-frame${presentation ? ' sheet-frame-presented' : ''}${extractionHandoff ? ' sheet-frame-extraction-handoff' : ''}${extractionHandoff && extractionReady ? ' sheet-frame-extraction-ready' : ''}${isActiveSheet ? ' sheet-frame-active' : ''}${
        isNavigationReveal ? ' sheet-frame-navigation-reveal' : ''
      }`}
      data-active-sheet={isActiveSheet ? 'true' : undefined}
      data-presented={presentation ? 'true' : undefined}
      data-navigation-reveal={isNavigationReveal ? 'true' : undefined}
      data-column-count={columnCount}
      data-frame-height={frameSize.height}
      data-frame-width={frameSize.width}
      data-visual-scale={frame.visualScale}
      data-position-x={frame.position.x}
      data-position-y={frame.position.y}
      data-row-count={rowCount}
      data-rendering-mode={renderingMode}
      data-sheet-id={frame.id}
      data-workspace-sheet-frame
      data-testid="sheet-frame"
      data-z-index={frame.zIndex}
      onContextMenu={(event) => {
        if (!event.defaultPrevented && isSheetContextTarget(event.target, event.currentTarget)) onOpenSheetMenu(frame.id, event);
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        onSheetFrameInteraction();
      }}
      onWheel={(event) => event.stopPropagation()}
      style={{
        '--sheet-header-height': `${SHEET_HEADER_HEIGHT}px`,
        left: presentation ? (presentation.sample.frame.left - presentation.viewport.x) / presentation.viewport.scale : frame.position.x,
        top: presentation ? (presentation.sample.frame.top - presentation.viewport.y) / presentation.viewport.scale : frame.position.y,
        zIndex: extractionHandoff && !extractionReady ? extractionWaitingZIndex ?? frame.zIndex : presentationZIndex ?? frame.zIndex,
        width: presentation?.sample.frame.width ?? frameSize.width,
        height: presentation?.sample.frame.height ?? frameSize.height,
        transform: `scale(${presentation ? 1 / presentation.viewport.scale : frame.visualScale})`,
        transformOrigin: 'top left',
        '--presentation-chrome': presentation?.sample.chrome,
      } as CSSProperties}
    >
      {!presentation && SHEET_FRAME_RESIZE_HANDLES.map(([handle, direction]) => (
        <div
          aria-label={`Resize sheet ${frame.name} from ${handle}`}
          className={`sheet-frame-resize-handle sheet-frame-resize-handle-${handle}`}
          data-resize-handle={handle}
          data-testid="sheet-frame-resize-handle"
          key={handle}
          onPointerCancel={onResizeCancel}
          onLostPointerCapture={onResizeCancel}
          onPointerDown={(event) => {
            onSheetFrameInteraction();
            onResizeStart(frame.id, direction, event);
          }}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeStop}
          role="separator"
          style={{ transform: resizeHandleTransform(handle, screenScale) }}
        />
      ))}
      <header
        className="sheet-frame-header"
        data-testid="sheet-frame-header"
        style={presentation ? { height: Math.max(0, presentation.sample.body.top - presentation.sample.frame.top), opacity: extractionHandoff ? undefined : presentation.sample.chrome } : undefined}
        onPointerCancel={onSheetFrameDragCancel}
        onLostPointerCapture={onSheetFrameDragCancel}
        onPointerDown={(event) => {
          if (presentation) return;
          if (event.button === 0) onSelectSheet();
          onSheetFrameDragStart(frame.id, event);
        }}
        onPointerMove={onSheetFrameDragMove}
        onPointerUp={onSheetFrameDragStop}
      >
        <h2>{frame.name}{modelName && <>: <code>{modelName}</code></>}</h2>
        {!presentation && onMaximise && <button
          aria-label={`Maximise ${frame.name}`}
          className="sheet-frame-maximise"
          data-workspace-presentation-action
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => { event.stopPropagation(); onMaximise(event.detail === 0); }}
          title="Maximise sheet"
          type="button"
        ><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" /></svg></button>}
      </header>
      <div
        className="sheet-frame-body"
        data-rendering-mode={renderingMode}
        data-testid="sheet-frame-body"
        style={presentation ? {
          left: presentation.sample.body.left - presentation.sample.frame.left,
          top: presentation.sample.body.top - presentation.sample.frame.top,
          width: presentation.sample.body.width / presentation.sample.tableScale,
          height: presentation.sample.body.height / presentation.sample.tableScale,
          transform: `scale(${presentation.sample.tableScale})`,
        } : undefined}
        onBlurCapture={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          bodyHadFocus.current = false;
          if (renderingMode === 'detailed') onDetailedNativeFocusReleased?.();
        }}
        onFocusCapture={() => {
          bodyHadFocus.current = true;
        }}
        ref={bodyRef}
        tabIndex={-1}
      >
        {renderingMode === 'overview' ? overview : children(bodyRef)}
      </div>
    </article>
  );
}

function resizeHandleTransform(handle: string, screenScale: number) {
  const inverseScreenScale = 1 / screenScale;
  if (handle === 'top' || handle === 'bottom') return `scaleY(${inverseScreenScale})`;
  if (handle === 'left' || handle === 'right') return `scaleX(${inverseScreenScale})`;
  return `scale(${inverseScreenScale})`;
}
