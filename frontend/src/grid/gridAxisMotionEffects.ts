import type { AxisMotionItem } from './gridAxisMotion';

export type GridAxisMotionPlan = {
  rows: readonly AxisMotionItem[];
  columns: readonly AxisMotionItem[];
  front?: { axis: 'row' | 'column'; ids: readonly string[] };
};

const frontAttribute = 'data-axis-motion-front';

export function animateGridAxes(root: HTMLElement, plan: GridAxisMotionPlan, finish: () => void): () => void {
  const animations: Animation[] = [];
  const raised: HTMLElement[] = [];
  const frontIds = new Set(plan.front?.ids);
  const lowerRaised = () => raised.splice(0).forEach((element) => element.removeAttribute(frontAttribute));
  let active = true;
  const start = (attribute: 'motionRow' | 'motionColumn', items: readonly AxisMotionItem[], direction: 'X' | 'Y') => {
    const offsets = new Map(items.map((item) => [item.id, item.delta]));
    const selector = attribute === 'motionRow' ? '[data-motion-row]' : '[data-motion-column]';
    const axis = attribute === 'motionRow' ? 'row' : 'column';
    for (const element of root.querySelectorAll<HTMLElement>(selector)) {
      const id = element.dataset[attribute]!;
      const delta = offsets.get(id);
      if (!delta || !element.animate) continue;
      if (plan.front?.axis === axis && frontIds.has(id)) {
        element.setAttribute(frontAttribute, '');
        raised.push(element);
      }
      animations.push(element.animate([
        { transform: `translate${direction}(${delta}px)` },
        { transform: `translate${direction}(0px)` },
      ], { duration: 220, easing: 'ease-out' }));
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
  return () => {
    active = false;
    lowerRaised();
    for (const animation of animations) { animation.onfinish = null; animation.cancel(); }
  };
}
