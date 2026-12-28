import { motionAxis } from './motionTrajectory';
import type { WorkspaceViewport } from './workspaceContracts';
import { clampWorkspaceZoom, WORKSPACE_NAVIGATION_TRANSITION_MS } from './workspaceGeometry';

type ViewportVelocity = { x: number; y: number; scale: number };

/** Preserve velocity and acceleration when steering, then settle at rest. */
export function navigationViewportMotion(start: WorkspaceViewport, target: WorkspaceViewport, velocity: ViewportVelocity = { x: 0, y: 0, scale: 0 }, acceleration: ViewportVelocity = { x: 0, y: 0, scale: 0 }, duration = WORKSPACE_NAVIGATION_TRANSITION_MS) {
  function sample(time: number) {
    const axis = motionAxis(time, duration);
    const x = axis(start.x, target.x, velocity.x, acceleration.x);
    const y = axis(start.y, target.y, velocity.y, acceleration.y);
    const zoom = axis(start.scale, target.scale, velocity.scale, acceleration.scale);
    const scale = clampWorkspaceZoom(zoom.position);
    return {
      viewport: { x: x.position, y: y.position, scale },
      velocity: { x: x.speed, y: y.speed, scale: scale === zoom.position ? zoom.speed : 0 },
      acceleration: { x: x.acceleration, y: y.acceleration, scale: scale === zoom.position ? zoom.acceleration : 0 },
    };
  }
  const keyframes = Array.from({ length: 81 }, (_, index) => {
    const offset = index / 80;
    const { viewport } = sample(offset * duration);
    return { offset, transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})` };
  });
  return { duration, keyframes, sample };
}
