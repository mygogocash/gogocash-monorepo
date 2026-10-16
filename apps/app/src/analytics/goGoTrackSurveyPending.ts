/**
 * Pending record for the deferred GoGoTrack post-activation survey.
 *
 * PostHog's popover used to arm the instant `gototrack_activation_completed`
 * fired, which put the survey in front of people mid-flow (78% dismissal). We
 * now persist an on-device record at activation and only emit
 * `gototrack_post_activation_survey_ready` — the event the survey arms on — on
 * a later session that starts at least 12h afterwards.
 *
 * The record holds a merchant id, an activation event id and a timestamp: no
 * account identifier, nothing that leaves the device except through the ready
 * event. Storage is web `localStorage` or native `AsyncStorage` behind the same
 * injectable seam `spendIntro.ts` and `pendingReferral.ts` use, imported lazily
 * so the node test suite never stubs a native module.
 */

export const GOTOTRACK_SURVEY_PENDING_KEY = "gototrack_survey_pending_v1";
export const GOTOTRACK_SURVEY_MIN_DELAY_MS = 12 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

export type GoGoTrackSurveyPending = {
  merchantId: string;
  activationEventId: string;
  completedAt: number;
};

export type GoGoTrackSurveyReady = {
  merchantId: string;
  activationEventId: string;
  delayHours: number;
};

export function shouldArmSurvey(
  pending: GoGoTrackSurveyPending | null,
  now: number,
): boolean {
  return (
    pending !== null && now - pending.completedAt >= GOTOTRACK_SURVEY_MIN_DELAY_MS
  );
}

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type GoGoTrackSurveyStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
  removeItem(key: string): Promise<unknown> | unknown;
};

let storeOverride: GoGoTrackSurveyStore | null = null;

/** The suite runs on node with no `localStorage`, so the store is injectable. */
export function setGoGoTrackSurveyStoreForTests(
  store: GoGoTrackSurveyStore | null,
): void {
  storeOverride = store;
}

function webStore(): GoGoTrackSurveyStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<GoGoTrackSurveyStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

function parsePending(raw: string | null): GoGoTrackSurveyPending | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<GoGoTrackSurveyPending> | null;
    if (
      value &&
      typeof value.merchantId === "string" &&
      value.merchantId !== "" &&
      typeof value.activationEventId === "string" &&
      value.activationEventId !== "" &&
      typeof value.completedAt === "number" &&
      Number.isFinite(value.completedAt)
    ) {
      return {
        merchantId: value.merchantId,
        activationEventId: value.activationEventId,
        completedAt: value.completedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** An unreadable or corrupt record reads as "nothing pending". */
export async function readPending(): Promise<GoGoTrackSurveyPending | null> {
  try {
    const store = await resolveStore();
    return parsePending((await store?.getItem(GOTOTRACK_SURVEY_PENDING_KEY)) ?? null);
  } catch {
    return null;
  }
}

/** The latest activation wins; a fresh activation restarts the 12h clock. */
export async function writePending(
  pending: GoGoTrackSurveyPending,
): Promise<void> {
  try {
    const store = await resolveStore();
    await store?.setItem(GOTOTRACK_SURVEY_PENDING_KEY, JSON.stringify(pending));
  } catch {
    // Non-fatal: the member simply is not asked about this activation.
  }
}

export async function clearPending(): Promise<void> {
  try {
    const store = await resolveStore();
    await store?.removeItem(GOTOTRACK_SURVEY_PENDING_KEY);
  } catch {
    // Non-fatal.
  }
}

/**
 * When a pending activation is due, return its ready payload and clear the
 * record before the caller emits — at-most-once per activation beats a retry
 * that could arm the survey twice.
 */
export async function consumeDueSurvey(
  now: number,
): Promise<GoGoTrackSurveyReady | null> {
  const pending = await readPending();
  if (!pending || !shouldArmSurvey(pending, now)) return null;
  await clearPending();
  return {
    merchantId: pending.merchantId,
    activationEventId: pending.activationEventId,
    delayHours: Math.floor((now - pending.completedAt) / HOUR_MS),
  };
}
