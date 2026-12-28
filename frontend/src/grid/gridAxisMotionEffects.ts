import type { AxisMotionFront, AxisMotionItem } from './gridAxisMotion';

export type GridAxisMotionPlan = {
  rows: readonly AxisMotionItem[];
  columns: readonly AxisMotionItem[];
  fronts?: readonly AxisMotionFront[];
};

const frontAttribute = 'data-axis-motion-front';

export type GridAxisMotionEffects = {
  cancel: () => void;
  displayedOffsets: () => { rows: ReadonlyMap<string, number>; columns: ReadonlyMap<string, number> };
};

export function animateGridAxes(root: HTMLElement, plan: GridAxisMotionPlan, finish: () => void): GridAxisMotionEffects {
  const animations: Animation[] = [];
  const raised: HTMLElement[] = [];
  const rowEffects = new Map<string, { animation: Animation; delta: number }>();
  const columnEffects = new Map<string, { animation: Animation; delta: number }>();
  const lowerRaised = () => raised.splice(0).forEach((element) => element.removeAttribute(frontAttribute));
  let active = true;
  const start = (attribute: 'motionRow' | 'motionColumn', items: readonly AxisMotionItem[], direction: 'X' | 'Y') => {
    const offsets = new Map(items.map((item) => [item.id, item.delta]));
    const selector = attribute === 'motionRow' ? '[data-motion-row]' : '[data-motion-column]';
    const axis = attribute === 'motionRow' ? 'row' : 'column';
    const effects = axis === 'row' ? rowEffects : columnEffects;
    const frontIds = new Set(plan.fronts?.find((front) => front.axis === axis)?.ids);
    for (const element of root.querySelectorAll<HTMLElement>(selector)) {
      const id = element.dataset[attribute]!;
      const delta = offsets.get(id);
      if (!delta || !element.animate) continue;
      if (frontIds.has(id)) {
        element.setAttribute(frontAttribute, '');
        raised.push(element);
      }
      const animation = element.animate([
        { transform: `translate${direction}(${delta}px)` },
        { transform: `translate${direction}(0px)` },
      ], { duration: 220, easing: 'ease-out' });
      animations.push(animation);
      if (!effects.has(id)) effects.set(id, { animation, delta });
    }
  };
  start('motionRow', plan.rows, 'Y');
  start('motionColumn', plan.columns, 'X');
  let remaining = animations.length;
  for (const animation of animations) {
    animation.onfinish = () => {
      if (active && --remaining === 0) { active = false; lowerRaised(); finish(); }
    };
  }
  if (!remaining) { active = false; finish(); }
  // WAAPI progress includes easing and is independent of the canvas zoom and the
  // new logical layout already committed by React. Sample once per identity.
  const offsets = (effects: typeof rowEffects) => {
    const result = new Map<string, number>();
    if (!active) return result;
    for (const [id, { animation, delta }] of effects) {
      const progress = animation.effect?.getComputedTiming().progress;
      // A null progress means the effect is not contributing a transform.
      const offset = delta * (1 - (progress ?? 1));
      if (offset) result.set(id, offset);
    }
    return result;
  };
  return {
    displayedOffsets: () => ({ rows: offsets(rowEffects), columns: offsets(columnEffects) }),
    cancel: () => {
      active = false;
      lowerRaised();
      for (const animation of animations) { animation.onfinish = null; animation.cancel(); }
    },
  };
}
