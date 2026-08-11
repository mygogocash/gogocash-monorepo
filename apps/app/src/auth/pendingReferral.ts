/**
 * Hold the `referral_id` from an invite link until the friend actually signs up.
 *
 * `buildReferralInviteUrl` emits `https://host/?referral_id=<userId>`, and the
 * backend has always accepted `referral_id` on `/auth/register` — but nothing
 * in the app ever read the parameter, so every Firebase-path referral silently
 * credited nobody (found 2026-08-11).
 *
 * Founder decisions 2026-08-11: 30-day attribution window, most-recent link
 * wins, and the referral must survive a full app restart on phones — invite
 * links get shared in LINE and opened on mobile, so that is where the real
 * referrals live.
 *
 * Storage is web `localStorage` or native `AsyncStorage`, whichever exists,
 * behind one async seam. Reads are async because every React Native store is;
 * writes fire-and-forget because the in-memory copy already answers any signup
 * in the same session. `expo-linking` and `AsyncStorage` are both imported
 * lazily so the auth screen and its 25 test files never have to stub a native
 * module to read a string.
 */

const STORAGE_KEY = "gogocash.pendingReferral.v1";

/** Founder decision 2026-08-11 — credit the referrer for 30 days after the click. */
const ATTRIBUTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Referral codes are the referrer's Mongo ObjectId — `buildReferralInviteUrl`
 * puts the raw user id in the link, and `registerVerified` rejects anything
 * that is not a valid ObjectId. Validating here keeps junk out of the store
 * instead of discovering it one network round-trip later.
 */
const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;

const REFERRAL_PARAM_PATTERN = /[?&]referral_id=([^&#]+)/i;

type PendingReferral = { capturedAt: number; id: string };

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type ReferralStore = {
  getItem(key: string): Promise<string | null> | string | null;
  removeItem(key: string): Promise<unknown> | unknown;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let pending: PendingReferral | null = null;
let captureStarted = false;
let storeOverride: ReferralStore | null = null;

function webStore(): ReferralStore | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return window.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<ReferralStore | null> {
  if (storeOverride) {
    return storeOverride;
  }

  const web = webStore();
  if (web) {
    return web;
  }

  try {
    const module = await import("@react-native-async-storage/async-storage");
    return module.default ?? null;
  } catch {
    // Native storage unavailable — the in-memory copy still covers this session.
    return null;
  }
}

function parseEntry(raw: string | null): PendingReferral | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PendingReferral>;
    if (
      typeof parsed?.id !== "string" ||
      !REFERRAL_ID_PATTERN.test(parsed.id) ||
      typeof parsed?.capturedAt !== "number" ||
      !Number.isFinite(parsed.capturedAt)
    ) {
      return null;
    }

    return { capturedAt: parsed.capturedAt, id: parsed.id };
  } catch {
    // Corrupt entry — treat as no referral rather than throwing in the auth path.
    return null;
  }
}

async function clearStored(): Promise<void> {
  pending = null;

  const store = await resolveStore();
  try {
    await store?.removeItem(STORAGE_KEY);
  } catch {
    // In-memory clear above is authoritative for this app session.
  }
}

/**
 * Remember a referral code. The newest link wins: clicking Ann's link and then
 * Bob's credits Bob, matching how affiliate attribution normally behaves.
 *
 * Returns whether the code was accepted. The in-memory copy is set
 * synchronously so a signup in this same session never races the write.
 */
export function captureReferralId(rawId: string | null | undefined): boolean {
  const id = rawId?.trim();
  if (!id || !REFERRAL_ID_PATTERN.test(id)) {
    return false;
  }

  const entry: PendingReferral = { capturedAt: Date.now(), id };
  pending = entry;

  void (async () => {
    const store = await resolveStore();
    try {
      await store?.setItem(STORAGE_KEY, JSON.stringify(entry));
    } catch {
      // Quota or private mode — in-memory copy still covers this session.
    }
  })();

  return true;
}

/**
 * Pull `referral_id` out of an invite URL. Handles both the web link and the
 * `gogocash://` deep link via regex rather than `new URL()`, whose React Native
 * polyfill does not parse custom schemes reliably.
 */
export function captureReferralFromUrl(url: string | null | undefined): boolean {
  if (!url) {
    return false;
  }

  const match = REFERRAL_PARAM_PATTERN.exec(url);
  if (!match?.[1]) {
    return false;
  }

  try {
    return captureReferralId(decodeURIComponent(match[1]));
  } catch {
    // Malformed percent-encoding — fall back to the raw value.
    return captureReferralId(match[1]);
  }
}

/**
 * Read the pending referral without consuming it, dropping entries older than
 * the attribution window. Returns null when there is nothing live to credit.
 */
export async function peekPendingReferralId(): Promise<string | null> {
  let entry = pending;

  if (!entry) {
    const store = await resolveStore();
    try {
      entry = parseEntry((await store?.getItem(STORAGE_KEY)) ?? null);
    } catch {
      entry = null;
    }
  }

  if (!entry) {
    return null;
  }

  if (Date.now() - entry.capturedAt > ATTRIBUTION_WINDOW_MS) {
    await clearStored();
    return null;
  }

  pending = entry;
  return entry.id;
}

/**
 * Consume after the backend confirms a NEW account was created. Callers must
 * gate on `session.is_new_user`: an existing user logging in through
 * `/auth/register` (which phone and social always do) must not burn a referral
 * that a genuine signup on the same device should still get.
 */
export async function consumePendingReferralId(): Promise<string | null> {
  const id = await peekPendingReferralId();
  await clearStored();
  return id;
}

/**
 * Capture the referral code at app start. Fire-and-forget from module scope in
 * `app/_layout.tsx`, alongside the other launch handoffs — it must run before
 * any auth surface mounts, and must never throw or block the shell.
 */
export function startReferralCapture(): void {
  if (captureStarted) {
    return;
  }
  captureStarted = true;

  if (typeof window !== "undefined" && window.location?.search) {
    captureReferralFromUrl(window.location.search);
  }

  // Native: the invite link arrives as a deep link, either at cold start
  // (getInitialURL) or as an event when the app is already running.
  void import("expo-linking")
    .then(async (ExpoLinking) => {
      ExpoLinking.addEventListener("url", ({ url }) => {
        captureReferralFromUrl(url);
      });
      captureReferralFromUrl(await ExpoLinking.getInitialURL());
    })
    .catch(() => {
      // Linking unavailable (test env, some webviews) — web capture above stands.
    });
}

/** @internal Test seam: swap the persistent store (web/native parity coverage). */
export function setReferralStoreForTests(store: ReferralStore | null): void {
  storeOverride = store;
}

/** @internal Test helper */
export async function resetPendingReferralForTests(): Promise<void> {
  pending = null;
  captureStarted = false;
  await clearStored();
  storeOverride = null;
}
