/** Shared quintic trajectory: steer continuously and arrive at rest. */
export function motionAxis(time: number, duration: number) {
  const progress = Math.max(0, Math.min(1, time / duration));
  const remaining = 1 - progress;
  const t2 = progress * progress, t3 = t2 * progress, t4 = t3 * progress, t5 = t4 * progress;
  const blend = 10 * t3 - 15 * t4 + 6 * t5;
  const tangent = progress - 6 * t3 + 8 * t4 - 3 * t5;
  const curvature = .5 * t2 * remaining ** 3;
  return (from: number, to: number, speed = 0, rate = 0) => ({
      position: from + (to - from) * blend + speed * duration * tangent + rate * duration ** 2 * curvature,
      speed: (to - from) * 30 * t2 * remaining ** 2 / duration
        + speed * (1 - 18 * t2 + 32 * t3 - 15 * t4)
        + rate * duration * .5 * (2 * progress - 9 * t2 + 12 * t3 - 5 * t4),
      acceleration: (to - from) * 60 * progress * remaining * (1 - 2 * progress) / duration ** 2
        + speed * (-36 * progress + 96 * t2 - 60 * t3) / duration
        + rate * (1 - 9 * progress + 18 * t2 - 10 * t3),
  });
}
