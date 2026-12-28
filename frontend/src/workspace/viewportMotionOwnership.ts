import type { RefObject } from 'react';
import type { ViewportPlan } from './viewportPlanning';

export type PendingMotion = {
  id: number;
  onSettled: () => void;
  onCancelled?: () => void;
  timeout?: number;
  plan?: () => ViewportPlan | undefined;
  planKey?: string;
  userInitiated: boolean;
  retainForRetarget?: boolean;
};

// Retire the logical operation while retaining its displayed trajectory for
// the successor. If admission is abandoned, freeze the orphaned motion.
export function prepareViewportMotionRetarget(
  pendingRef: RefObject<PendingMotion | undefined>,
  motionRef: RefObject<object | undefined>,
  freeze: () => void,
) {
  const pending = pendingRef.current;
  const motion = motionRef.current;
  if (!pending || !motion || pending.retainForRetarget) return () => {};
  pending.retainForRetarget = true;
  return () => {
    pending.retainForRetarget = false;
    if (motionRef.current !== motion || pendingRef.current) return;
    freeze();
  };
}
