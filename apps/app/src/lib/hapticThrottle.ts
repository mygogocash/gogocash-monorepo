/**
 * The closest two `valueChanged` ticks may play. A fast picker spin or slider
 * drag fires far more changes than a motor can separate; past this rate the
 * ticks blur into one long buzz. Every other kind is a single deliberate
 * moment and always plays.
 */
export const VALUE_CHANGED_MIN_GAP_MS = 60;

let lastValueChangedAt = new WeakMap<object, number>();

/** Whether a `valueChanged` tick on `engine` may play at `at`; records it when it may. */
export function admitValueChanged(engine: object, at: number): boolean {
  const last = lastValueChangedAt.get(engine);
  if (last !== undefined && at - last < VALUE_CHANGED_MIN_GAP_MS) return false;
  lastValueChangedAt.set(engine, at);
  return true;
}

/** Render tests share one engine; each test starts with no tick behind it. */
export function resetHapticThrottleForTests(): void {
  lastValueChangedAt = new WeakMap();
}
