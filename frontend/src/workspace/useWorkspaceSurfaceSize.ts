import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { SheetFrameSize } from '@workbook/core/model';
import { surfaceSize as measureSurfaceSize } from './workspaceGeometry';

export function useWorkspaceSurfaceSize(workspaceSurfaceRef: RefObject<HTMLElement | null>) {
  const [workspaceSurfaceSize, setWorkspaceSurfaceSize] = useState<SheetFrameSize | null>(null);
  const surfaceSizeRef = useRef(workspaceSurfaceSize);
  surfaceSizeRef.current = workspaceSurfaceSize;
  useLayoutEffect(() => {
    const workspace = workspaceSurfaceRef.current;
    if (!workspace) return;
    const updateSurfaceSize = (observedSize?: SheetFrameSize) => {
      const nextSize = observedSize ?? measureSurfaceSize(workspace);
      setWorkspaceSurfaceSize((currentSize) => currentSize
        && currentSize.width === nextSize.width
        && currentSize.height === nextSize.height
        ? currentSize : nextSize);
    };
    updateSurfaceSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => updateSurfaceSize({
      height: entry.contentRect.height,
      width: entry.contentRect.width,
    }));
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [workspaceSurfaceRef]);

  function liveSurfaceSize() {
    // Read geometry on admission and when ResizeObserver publishes a new
    // surface size, not on unrelated React commits during a flyover.
    let observed = surfaceSizeRef.current;
    let size = workspaceSurfaceRef.current ? measureSurfaceSize(workspaceSurfaceRef.current) : { width: 0, height: 0 };
    return () => {
      if (observed !== surfaceSizeRef.current) {
        observed = surfaceSizeRef.current;
        size = workspaceSurfaceRef.current ? measureSurfaceSize(workspaceSurfaceRef.current) : { width: 0, height: 0 };
      }
      return size;
    };
  }
  return { workspaceSurfaceSize, liveSurfaceSize };
}
