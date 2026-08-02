// Pure logic for the native app lifecycle producer (PH-2.4). Kept dependency-free
// from react-native's AppState type so it stays a plain, fast, fully-deterministic
// unit under test — AppLifecycleTracker.tsx is the thin React/AppState wiring
// around these functions (verified separately via a source-scan wiring test).

export type AppLifecycleState = {
  installedAt?: number;
  lastOpenAt?: number;
};

export type AppLifecycleStatus = "active" | "background" | "inactive" | "unknown" | "extension";

export type AppStateTransition = "backgrounded" | "foregrounded" | "none";

const MS_PER_HOUR = 3_600_000;

/** True the very first time we've ever recorded a lifecycle state for this device. */
export function isFirstInstall(state: AppLifecycleState): boolean {
  return state.installedAt === undefined;
}

/**
 * Hours since the last recorded open, rounded to 2 decimal places.
 * Undefined on the very first open, or if the clock moved backwards (skew).
 */
export function computeTimeSinceLastOpenH(
  nowMs: number,
  lastOpenAtMs: number | undefined,
): number | undefined {
  if (lastOpenAtMs === undefined || nowMs < lastOpenAtMs) {
    return undefined;
  }
  return Math.round(((nowMs - lastOpenAtMs) / MS_PER_HOUR) * 100) / 100;
}

/** Merges a fresh open into persisted lifecycle state without losing the original install timestamp. */
export function nextLifecycleState(state: AppLifecycleState, nowMs: number): AppLifecycleState {
  return {
    installedAt: state.installedAt ?? nowMs,
    lastOpenAt: nowMs,
  };
}

/**
 * Classifies an AppState transition into the one typed lifecycle signal it
 * should produce. Only crossing the active <-> non-active boundary counts —
 * e.g. background -> inactive (both non-active) yields "none".
 */
export function classifyAppStateTransition(
  previous: AppLifecycleStatus,
  next: AppLifecycleStatus,
): AppStateTransition {
  const wasActive = previous === "active";
  const isActive = next === "active";
  if (wasActive && !isActive) return "backgrounded";
  if (!wasActive && isActive) return "foregrounded";
  return "none";
}

/** Whole seconds elapsed since `sinceMs`, clamped to 0 to absorb clock skew. */
export function computeSessionDurationS(nowMs: number, sinceMs: number): number {
  return Math.max(0, Math.round((nowMs - sinceMs) / 1000));
}
