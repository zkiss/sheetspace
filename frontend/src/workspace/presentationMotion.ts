import type { Bounds, SheetPresentation } from './maximiseGeometry';
import { motionAxis } from './motionTrajectory';

type Sample = { presentation: SheetPresentation; velocity: SheetPresentation; acceleration: SheetPresentation };

export function presentationMotion(from: SheetPresentation, to: SheetPresentation, start: number, duration: number, incoming?: Sample) {
  function sample(now: number): Sample {
    const axis = motionAxis(now - start, duration);
    const channel = (a: number, b: number, speed?: number, rate?: number, minimum = -Infinity, maximum = Infinity) => {
      const current = axis(a, b, speed, rate);
      const position = Math.max(minimum, Math.min(maximum, current.position));
      return position === current.position ? current : { position, speed: 0, acceleration: 0 };
    };
    const bounds = (key: 'frame' | 'body') => {
      const part = (field: keyof Bounds) => channel(from[key][field], to[key][field], incoming?.velocity[key][field], incoming?.acceleration[key][field],
        field === 'width' || field === 'height' ? 0 : -Infinity);
      return { left: part('left'), top: part('top'), width: part('width'), height: part('height') };
    };
    const frame = bounds('frame'), body = bounds('body');
    const scale = channel(from.tableScale, to.tableScale, incoming?.velocity.tableScale, incoming?.acceleration.tableScale, .01);
    const chrome = channel(from.chrome, to.chrome, incoming?.velocity.chrome, incoming?.acceleration.chrome, 0, 1);
    const readBounds = (value: typeof frame, key: 'position' | 'speed' | 'acceleration'): Bounds => ({
      left: value.left[key], top: value.top[key], width: value.width[key], height: value.height[key],
    });
    const read = (key: 'position' | 'speed' | 'acceleration'): SheetPresentation => ({
      frame: readBounds(frame, key), body: readBounds(body, key), tableScale: scale[key], chrome: chrome[key],
    });
    return { presentation: read('position'), velocity: read('speed'), acceleration: read('acceleration') };
  }
  return { from, to, start, duration, sample };
}
