/**
 * Hold the `referral_id` from an invite link until the friend actually signs up.
 *
 * `buildReferralInviteUrl` emits `https://host/?referral_id=<userId>`, and the
 * backend has always accepted `referral_id` on `/auth/register` — but nothing
 * in the app ever read the parameter, so every Firebase-path referral silently
 * credited nobody (found 2026-08-11).
 *
 * Founder decisions 2026-08-11: most-recent link wins, and the referral must
 * survive a full app restart on phones — invite links get shared in LINE and
 * opened on mobile, so that is where the real referrals live. The attribution
 * window started at 30 days and became 90 on 2026-09-14 (#2608).
 *
 * Storage is web `localStorage` or native `AsyncStorage`, whichever exists,
 * behind one async seam. Reads are async because every React Native store is;
 * writes fire-and-forget because the in-memory copy already answers any signup
 * in the same session. `expo-linking` and `AsyncStorage` are both imported
 * lazily so the auth screen and its 25 test files never have to stub a native
 * module to read a string.
 */

const STORAGE_KEY = "gogocash.pendingReferral.v1";

/**
 * Owner decision 2026-09-14 on #2608 — an opened link holds its claim for 90
 * days, matching the server's 90-day retention of link-open records. Links
 * only: the friend's typed "who invited you" code keeps its own 30 days.
 */
const ATTRIBUTION_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Referral codes are the referrer's Mongo ObjectId — `buildReferralInviteUrl`
 * puts the raw user id in the link, and `registerVerified` rejects anything
 * that is not a valid ObjectId. Validating here keeps junk out of the store
 * instead of discovering it one network round-trip later.
 */
const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;

/**
 * The second accepted form: a six-character Crockford Base32 code minted by the
 * API (`common/referral-code.ts`). `resolveEligibleReferral` takes either an
 * ObjectId or a code on the same `referral_id` field — six characters can never
 * collide with the 24-hex id form — so the app carries whichever the link had.
 */
const REFERRAL_CODE_PATTERN = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{6}$/;

/** Crockford's documented decoding rule, mirroring the API's normalizeReferralCode. */
const LOOKALIKE_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/O/g, "0"],
  [/[IL]/g, "1"],
];

/**
 * Fold a typed or link-carried code into the canonical stored form: uppercase,
 * separators dropped, look-alikes mapped. Someone reading a code off a
 * screenshot must land on the same string the API stored.
 */
function normalizeReferralCode(value: string): string {
  const compact = value.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return LOOKALIKE_REPLACEMENTS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    compact,
  );
}

const REFERRAL_PARAM_PATTERN = /[?&]referral_id=([^&#]+)/i;

/**
 * The short-link form, `?ref=K7M2QX`. Distinct from the pattern above because
 * `[?&]ref=` requires the literal `=`, so it cannot also swallow `referral_id=`.
 */
const REFERRAL_CODE_PARAM_PATTERN = /[?&]ref=([^&#]+)/i;

/**
 * LINE's launch wrapper. Opening `https://liff.line.me/<liffId>?ref=CODE` hands
 * our Endpoint URL the original query percent-encoded inside `liff.state`, so
 * the patterns above never fire on it. Invite links are shared in LINE chats,
 * so this is the main route into the app, not an edge case.
 */
const LIFF_STATE_PARAM_PATTERN = /[?&]liff\.state=([^&#]+)/i;

/** The referral value carried directly on a URL, in either accepted form. */
function readReferralParam(url: string): string | null {
  return (
    REFERRAL_PARAM_PATTERN.exec(url)?.[1] ??
    REFERRAL_CODE_PARAM_PATTERN.exec(url)?.[1] ??
    null
  );
}

/** The `ref=` code on one URL, bare or inside LINE's `liff.state` wrapper. */
function readInviteCodeParam(url: string): string | null {
  const direct = REFERRAL_CODE_PARAM_PATTERN.exec(url)?.[1];
  if (direct) return direct;
  const state = LIFF_STATE_PARAM_PATTERN.exec(url)?.[1];
  if (!state) return null;
  let unwrapped = state;
  try {
    unwrapped = decodeURIComponent(state);
  } catch {
    // Malformed percent-encoding: read the wrapper's raw text.
  }
  return REFERRAL_CODE_PARAM_PATTERN.exec(unwrapped)?.[1] ?? null;
}

/**
 * The invite code in text a member pasted: the first `ref=` short link in it,
 * bare or wrapped by LINE. `referral_id=` links carry an account id, not a
 * code a friend can type, so they are not read here. `null` when there is no
 * link code; the caller keeps the text as typed.
 */
export function readInviteCodeFromText(text: string): string | null {
  for (const word of text.split(/\s+/)) {
    const code = readInviteCodeParam(word);
    if (code) return code;
  }
  return null;
}

type PendingReferral = { capturedAt: number; id: string };

/** How the invite arrived. Never the code or the referrer id (#2248). */
export type ReferralInviteLinkShape = "referral_id" | "ref" | "liff_state";

type ReferralLandAnalytics = (input: {
  linkShape: ReferralInviteLinkShape;
}) => void;

let landAnalytics: ReferralLandAnalytics | undefined;

/** App shell wires this so capture stays free of the analytics module. */
export function setReferralLandAnalytics(
  fn: ReferralLandAnalytics | undefined,
): void {
  landAnalytics = fn;
}

/**
 * Reports a real open to our OWN database (#2739), unlike the analytics hook
 * above which reports to a third party.
 *
 * Deliberately a second hook rather than a wider first one. The analytics
 * payload carries neither the code nor the referrer id (#2248); the durable row
 * needs the code, because joining an open to a later signup is the entire point
 * of keeping it. One callback carrying both would quietly put the code into a
 * consent-gated third-party event.
 *
 * This is also the only place the shape is knowable: by the time a value
 * reaches the server, a LINE arrival unwrapped from `liff.state` looks exactly
 * like an ordinary `ref`.
 */
type ReferralLandRecorder = (input: {
  linkShape: ReferralInviteLinkShape;
  value: string;
}) => void;

let landRecorder: ReferralLandRecorder | undefined;

/** App shell wires this so capture stays free of the network module. */
export function setReferralLandRecorder(
  fn: ReferralLandRecorder | undefined,
): void {
  landRecorder = fn;
}

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type ReferralStore = {
  getItem(key: string): Promise<string | null> | string | null;
  removeItem(key: string): Promise<unknown> | unknown;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let pending: PendingReferral | null = null;
let captureStarted = false;
/**
 * Whether a signup in this app session spent an invite link's referral. Memory
 * only, like the You're in latch it is read beside: it answers "did this
 * brand-new account arrive by a link?" for the screen straight after sign-up,
 * and a cold start forgets it.
 */
let consumedThisSession = false;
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
    // Both accepted shapes, because `captureReferralId` writes both. Validating
    // the id form alone silently discarded every stored `?ref=` code on the next
    // cold start — the pretty link is the one members share, so that lost the
    // majority of real referrals to a restart (found 2026-08-31). Stored values
    // are already canonical, so shape checks are all that is needed here.
    if (
      typeof parsed?.id !== "string" ||
      (!REFERRAL_ID_PATTERN.test(parsed.id) &&
        !REFERRAL_CODE_PATTERN.test(parsed.id)) ||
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
  const trimmed = rawId?.trim();
  if (!trimmed) {
    return false;
  }

  // ObjectIds are stored exactly as they arrived — folding look-alikes over hex
  // would be a no-op, but leaving this path untouched keeps the original
  // behaviour byte-identical. Anything else gets one chance as a short code.
  let id = "";
  if (REFERRAL_ID_PATTERN.test(trimmed)) {
    id = trimmed;
  } else {
    const code = normalizeReferralCode(trimmed);
    if (REFERRAL_CODE_PATTERN.test(code)) {
      id = code;
    }
  }

  if (!id) {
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
 * Pull the referral out of an invite URL — `referral_id=<ObjectId>` from the
 * original link, or `ref=<CODE>` from the short one. Handles both the web link
 * and the `gogocash://` deep link via regex rather than `new URL()`, whose React
 * Native polyfill does not parse custom schemes reliably.
 *
 * `referral_id` is tried first so a link carrying both is unambiguous: the raw
 * id needs no resolution step, so it is the stronger of the two.
 */
export function captureReferralFromUrl(url: string | null | undefined): boolean {
  if (!url) {
    return false;
  }

  let raw = readReferralParam(url);
  let linkShape: ReferralInviteLinkShape | null = raw
    ? REFERRAL_PARAM_PATTERN.exec(url)
      ? "referral_id"
      : "ref"
    : null;

  // Nothing on the URL itself — look inside LINE's wrapper before giving up.
  // One decode level is all LINE applies; a nested wrapper is not a shape it
  // produces, so this deliberately does not loop.
  if (!raw) {
    const state = LIFF_STATE_PARAM_PATTERN.exec(url)?.[1];
    if (state) {
      try {
        raw = readReferralParam(decodeURIComponent(state));
      } catch {
        // Malformed percent-encoding — try the wrapper's raw text.
        raw = readReferralParam(state);
      }
      if (raw) linkShape = "liff_state";
    }
  }

  if (!raw || !linkShape) {
    return false;
  }

  let accepted = false;
  let captured = raw;
  try {
    captured = decodeURIComponent(raw);
    accepted = captureReferralId(captured);
  } catch {
    // Malformed percent-encoding — fall back to the raw value.
    captured = raw;
    accepted = captureReferralId(raw);
  }
  if (accepted) {
    try {
      landAnalytics?.({ linkShape });
    } catch {
      // Analytics must never block invite capture.
    }
    try {
      landRecorder?.({ linkShape, value: captured });
    } catch {
      // Same guarantee as analytics: the funnel row is never worth costing a
      // member the invite they actually came here for.
    }
  }
  return accepted;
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
  if (id) {
    consumedThisSession = true;
  }
  return id;
}

/**
 * True once a signup in this app session consumed an invite link's referral.
 * You're in reads it to decide whether to ask "Did a friend invite you?": a
 * friend who arrived by a link already sent their inviter at /auth/register.
 */
export function wasPendingReferralConsumed(): boolean {
  return consumedThisSession;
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
  consumedThisSession = false;
  landAnalytics = undefined;
  await clearStored();
  storeOverride = null;
}
