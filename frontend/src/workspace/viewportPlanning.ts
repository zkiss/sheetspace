import type { SheetFrameProjection, SheetFrameSize } from '@workbook/core/model';
import type { WorkspaceViewport } from './workspaceContracts';
import { viewportForAllSheets, viewportForTarget, type WorkspaceTargetRect } from './workspaceGeometry';

export type TargetOptions = { forceOversized?: boolean; minimumScale?: number; naturalScale?: number; preserveVisibleAxes?: boolean };
export type TargetPlan = { target: WorkspaceTargetRect; options?: TargetOptions };
export type ViewportPlan = { key: string; viewport: () => WorkspaceViewport };

export function fitViewportPlan(liveFrames: () => readonly SheetFrameProjection[], measure: () => SheetFrameSize) {
  return (): ViewportPlan | undefined => {
    const latest = liveFrames();
    const target = viewportForAllSheets(latest, measure());
    return { key: JSON.stringify(target), viewport: () => target };
  };
}

export function targetViewportPlan(
  target: WorkspaceTargetRect, options: TargetOptions & { resolveTarget?: () => TargetPlan | undefined },
  measure: () => SheetFrameSize, surfaceAvailable: () => boolean, displayed: () => WorkspaceViewport,
) {
  return (): ViewportPlan | undefined => {
    const latest = options.resolveTarget ? options.resolveTarget() : { target };
    if (!latest || !surfaceAvailable()) return undefined;
    const { height: surfaceHeight, width: surfaceWidth } = measure();
    const { forceOversized, minimumScale, naturalScale, preserveVisibleAxes } = { ...options, ...latest.options };
    const geometry = { surfaceHeight, surfaceWidth, target: latest.target, forceOversized, minimumScale, naturalScale, preserveVisibleAxes };
    return { key: JSON.stringify(geometry), viewport: () => viewportForTarget({
      currentViewport: displayed(), ...geometry,
    }).viewport };
  };
}
