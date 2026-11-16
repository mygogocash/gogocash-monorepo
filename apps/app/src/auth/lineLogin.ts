import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { Platform } from "react-native";

import { readClientBuildHeaders } from "@mobile/api/clientBuildHeader";
import {
  runAuthProviderLifecycle,
  type AuthProviderLifecycleLease,
} from "@mobile/auth/authProviderLifecycle";
import { resolveLineLoginOrigin } from "@mobile/auth/canonicalWebOrigin";
import type { BackendLoginResponse } from "@mobile/auth/firebaseLogin";
import { mapLoginResponseToMobileSession } from "@mobile/auth/firebaseLogin";
import {
  dropHeldLineProof,
  LINE_PROOF_MARKER_KEY,
} from "@mobile/auth/lineWebProof";
import {
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import type { MobileSession } from "@mobile/auth/session";

export type LineProfilePayload = {
  userId: string;
  displayName?: string;
  pictureUrl?: string;
};

type LiffInitConfig = {
  liffId: string;
  withLoginOnExternalBrowser?: boolean;
};

type LiffSdk = {
  init: (config: LiffInitConfig) => Promise<void>;
  isLoggedIn: () => boolean;
  login: (config?: { redirectUri?: string }) => void;
  logout?: () => void;
  getAccessToken: () => string | null;
  /** The ID token of the last login; only a LIFF app with `openid` has one. */
  getIDToken?: () => string | null;
  getProfile: () => Promise<LineProfilePayload>;
  /** Opens a full URL in LINE's IAB (`external: false`) or Safari/Chrome. */
  openWindow?: (params: { url: string; external?: boolean }) => void;
};

declare global {
  interface Window {
    liff?: LiffSdk;
  }
}

const LIFF_SDK_SCRIPT = "https://static.line-scdn.net/liff/edge/2/sdk.js";
export const LINE_AUTH_CALLBACK_PATH = "/auth/line-callback";
/** After LINE handoff, land on Profile so the logged-in account is visible. */
export const LINE_AUTH_DEFAULT_POST_LOGIN_PATH = "/profile";
/**
 * `?intent=link` on the callback route means "attach this LINE identity to the
 * account already signed in", not "sign in with LINE". Without it the callback
 * would exchange the credential for a NEW session and silently replace whoever
 * started the link.
 */
export const LINE_AUTH_LINK_INTENT = "link";
/** Where a Profile-initiated link returns to. */
export const LINE_AUTH_DEFAULT_POST_LINK_PATH = "/profile/info";
/** sessionStorage key for the Safari←LINE OAuth/LIFF return URL. */
export const LINE_AUTH_RETURN_HREF_KEY = "gogocash.line.auth.returnHref.v1";
/** Non-secret account namespace that initiated a Profile LINE-link redirect. */
export const LINE_LINK_OWNER_SCOPE_KEY = "gogocash.line.link.owner.v1";
const MAX_LINE_LINK_OWNER_SCOPE_LENGTH = 256;

const LINE_AUTH_RETURN_QUERY_KEYS = [
  "code",
  "liffClientId",
  "liffRedirectUri",
  "liff.state",
  "error",
  "error_description",
] as const;

export type LineAuthExchangeErrorKind =
  | "account-disabled"
  | "account-link-failed"
  | "provider-unavailable"
  | "session-expired"
  | "unknown";

const lineAuthExchangeErrorMessages: Record<LineAuthExchangeErrorKind, string> =
  {
    "account-disabled": "This GoGoCash account is disabled. Contact support.",
    "account-link-failed":
      "We couldn't link your LINE account. Please try again or contact support.",
    "provider-unavailable":
      "LINE sign-in is temporarily unavailable. Please try again.",
    "session-expired": "Your LINE sign-in expired. Start LINE sign-in again.",
    unknown: "We couldn't finish LINE sign-in. Please try again.",
  };

export class LineLoginNotConfiguredError extends Error {
  constructor(message = "LINE login is not configured") {
    super(message);
    this.name = "LineLoginNotConfiguredError";
  }
}

export class LineLoginRedirectStartedError extends Error {
  readonly code = "auth/popup-closed-by-user";

  constructor() {
    super("Redirecting to LINE login");
    this.name = "LineLoginRedirectStartedError";
  }
}

export class LineLoginSessionMissingError extends Error {
  constructor() {
    super("LINE login session missing after callback");
    this.name = "LineLoginSessionMissingError";
  }
}

export class LineAuthExchangeError extends Error {
  constructor(
    public readonly kind: LineAuthExchangeErrorKind,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(lineAuthExchangeErrorMessages[kind]);
    this.name = "LineAuthExchangeError";
  }
}

export function getLineAuthUserMessage(error: unknown): string | null {
  return error instanceof LineAuthExchangeError ? error.message : null;
}

export function getLiffId(): string {
  return process.env.EXPO_PUBLIC_LIFF_ID?.trim() || "";
}

export function isLineLoginConfigured(): boolean {
  return getLiffId().length > 0;
}

/**
 * #3670 s3c-1: the id of the dedicated proof LIFF app, the one that carries the
 * `openid` scope "confirm it's you with LINE" needs, so the sign-in LIFF app
 * never has to. A public value, not a secret. There is deliberately no
 * fallback to `EXPO_PUBLIC_LIFF_ID`: with this unset the way stays off.
 */
export function getLiffProofId(): string {
  return process.env.EXPO_PUBLIC_LIFF_PROOF_ID?.trim() || "";
}

export function isLineProofConfigured(): boolean {
  return getLiffProofId().length > 0;
}

/** `?intent=proof` on the callback route: "confirm it's you", not sign-in or link. */
export const LINE_AUTH_PROOF_INTENT = "proof";

/**
 * Where LINE sends the member back after a proof login: the registered origin,
 * the callback route and the intent, nothing else. The return path lives in
 * the marker, never in the URL.
 */
export function buildLineProofCallbackUrl(currentHref: string): string {
  const callbackUrl = new URL(
    LINE_AUTH_CALLBACK_PATH,
    resolveLineLoginOrigin(currentHref),
  );
  callbackUrl.searchParams.set("intent", LINE_AUTH_PROOF_INTENT);

  return callbackUrl.toString();
}

/**
 * Builds the browser handoff URL without forwarding LIFF/OAuth parameters from
 * the login page. Only a known relative in-app destination survives.
 */
export function buildLineLoginCallbackUrl(currentHref: string): string {
  const currentUrl = new URL(currentHref);
  if (currentUrl.protocol !== "http:" && currentUrl.protocol !== "https:") {
    throw new Error("LINE login requires an HTTP origin.");
  }

  const postLoginPath = sanitizeCallbackPath(
    currentUrl.searchParams.get("callbackUrl"),
    LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
  );
  // Resolve to the registered LIFF Endpoint origin. This canonicalizes known
  // staging aliases and production apex/www auth routes to their app host.
  const callbackUrl = new URL(
    LINE_AUTH_CALLBACK_PATH,
    resolveLineLoginOrigin(currentHref),
  );
  callbackUrl.searchParams.set("callbackUrl", postLoginPath);

  return callbackUrl.toString();
}

/**
 * Callback URL for a Profile-initiated LINK. Same route as login, plus the
 * intent marker the callback screen branches on; the post-link destination is
 * sanitized exactly like the login one.
 */
export function buildLineLinkCallbackUrl(
  currentHref: string,
  postLinkPath = LINE_AUTH_DEFAULT_POST_LINK_PATH,
): string {
  const callbackUrl = new URL(
    LINE_AUTH_CALLBACK_PATH,
    resolveLineLoginOrigin(currentHref),
  );
  callbackUrl.searchParams.set(
    "callbackUrl",
    sanitizeCallbackPath(postLinkPath, LINE_AUTH_DEFAULT_POST_LINK_PATH),
  );
  callbackUrl.searchParams.set("intent", LINE_AUTH_LINK_INTENT);

  return callbackUrl.toString();
}

/** True when a callback-route `intent` param asks for linking, not sign-in. */
export function isLineLinkIntent(
  value: string | string[] | undefined,
): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.trim() === LINE_AUTH_LINK_INTENT;
}

function normalizeLineLinkOwnerScope(
  scope: string | null | undefined,
): string | null {
  const normalized = scope?.trim() ?? "";
  return normalized && normalized.length <= MAX_LINE_LINK_OWNER_SCOPE_LENGTH
    ? normalized
    : null;
}

/** Persist only a non-secret account namespace across the external LINE handoff. */
export function setPendingLineLinkOwnerScope(scope: string): boolean {
  const normalized = normalizeLineLinkOwnerScope(scope);
  if (!normalized || typeof window === "undefined") {
    return false;
  }
  try {
    window.sessionStorage?.setItem(LINE_LINK_OWNER_SCOPE_KEY, normalized);
    return true;
  } catch {
    return false;
  }
}

export function peekPendingLineLinkOwnerScope(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return normalizeLineLinkOwnerScope(
      window.sessionStorage?.getItem(LINE_LINK_OWNER_SCOPE_KEY),
    );
  } catch {
    return null;
  }
}

export function clearPendingLineLinkOwnerScope(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage?.removeItem(LINE_LINK_OWNER_SCOPE_KEY);
  } catch {
    // Best-effort cleanup; a blocked store already cannot resume the challenge.
  }
}

/**
 * True when the URL still carries LIFF/OAuth return markers that `liff.init()`
 * needs. Expo Router can strip unknown search params before the callback
 * effect runs, so we snapshot these early on the callback route.
 */
export function hasLineAuthReturnParams(href: string): boolean {
  try {
    const url = new URL(href);
    if (LINE_AUTH_RETURN_QUERY_KEYS.some((key) => url.searchParams.has(key))) {
      return true;
    }
    const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
    if (!hash) {
      return false;
    }
    const hashParams = new URLSearchParams(hash);
    return LINE_AUTH_RETURN_QUERY_KEYS.some((key) => hashParams.has(key));
  } catch {
    return false;
  }
}

/**
 * Persist the provider return URL as soon as the callback bundle loads —
 * before async LIFF SDK load / React effects can race Expo Router's URL cleanup.
 */
export function captureLineAuthReturnHref(
  href = typeof window !== "undefined" ? window.location.href : "",
): string | null {
  if (!href || !hasLineAuthReturnParams(href)) {
    return null;
  }

  if (typeof window !== "undefined") {
    try {
      window.sessionStorage?.setItem(LINE_AUTH_RETURN_HREF_KEY, href);
    } catch {
      // Private mode / blocked storage — restore will no-op; init may still work
      // if the live URL still has the params.
    }
  }

  return href;
}

/**
 * When LINE/LIFF returns to the Endpoint URL (or any non-callback path) with
 * OAuth params, build a same-origin handoff onto `/auth/line-callback` so
 * `resumeLineLogin()` can finish the exchange.
 *
 * Copies return params via URLSearchParams so nested `?` is `%3F`. LIFF
 * v2.31.1 (7 Oct 2026) stopped rewriting raw `?` in values to `&` in the LIFF
 * browser; encoding is still required.
 */
export function buildLineAuthCallbackHandoffUrl(
  currentHref: string,
): string | null {
  if (!hasLineAuthReturnParams(currentHref)) {
    return null;
  }

  let current: URL;
  try {
    current = new URL(currentHref);
  } catch {
    return null;
  }

  const normalizedPath = current.pathname.replace(/\/+$/, "") || "/";
  if (normalizedPath === LINE_AUTH_CALLBACK_PATH) {
    return null;
  }

  const handoff = new URL(LINE_AUTH_CALLBACK_PATH, current.origin);
  current.searchParams.forEach((value, key) => {
    handoff.searchParams.set(key, value);
  });
  handoff.hash = current.hash;
  if (!handoff.searchParams.get("callbackUrl")) {
    handoff.searchParams.set("callbackUrl", LINE_AUTH_DEFAULT_POST_LOGIN_PATH);
  }

  return handoff.toString();
}

/**
 * Top-level web redirect: capture LIFF return params, then bounce Endpoint
 * URL (or other non-callback) OAuth landings onto `/auth/line-callback`.
 */
export function redirectLineAuthReturnToCallbackRoute(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return false;
  }

  const href = window.location.href;
  captureLineAuthReturnHref(href);

  const handoff = buildLineAuthCallbackHandoffUrl(href);
  if (!handoff) {
    return false;
  }

  window.location.replace(handoff);
  return true;
}

/**
 * If the SPA already cleaned OAuth/LIFF params from the address bar, put them
 * back so `liff.init()` can finish the external-browser login.
 */
export function restoreLineAuthReturnHrefIfNeeded(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  if (hasLineAuthReturnParams(window.location.href)) {
    return false;
  }

  let stored: string | null = null;
  try {
    stored = window.sessionStorage?.getItem(LINE_AUTH_RETURN_HREF_KEY) ?? null;
  } catch {
    return false;
  }

  if (!stored || !hasLineAuthReturnParams(stored)) {
    return false;
  }

  try {
    const storedUrl = new URL(stored);
    const currentOrigin =
      window.location.origin || new URL(window.location.href).origin;
    if (storedUrl.origin !== currentOrigin) {
      return false;
    }
    window.history.replaceState(null, "", stored);
    return true;
  } catch {
    return false;
  }
}

function clearLineAuthReturnHref(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage?.removeItem(LINE_AUTH_RETURN_HREF_KEY);
  } catch {
    // ignore
  }
}

/** localStorage namespace the LIFF v2 SDK keeps its own token/session under. */
const LIFF_STORE_KEY_PREFIX = "LIFF_STORE";

/**
 * Tears down LINE/LIFF client state on logout.
 *
 * Without this, `liff.isLoggedIn()` stays true after a GoGoCash logout, so the next
 * LINE tap silently re-authenticates the SAME account with no consent screen — the
 * user can never switch LINE accounts. This deliberately does NOT load the LIFF
 * SDK (logout must not fetch it), but it reports incomplete cleanup so the shared
 * teardown can surface a partial-logout failure instead of silently reauthing.
 */
export function clearLineAuthState(
  providerLease?: AuthProviderLifecycleLease,
): Promise<void> {
  return runAuthProviderLifecycle(clearLineAuthStateOnce, providerLease);
}

async function clearLineAuthStateOnce(): Promise<void> {
  // #3670 s3c-1: a held proof never outlives a clear. Logout, a new attempt and
  // "Start again" all pass through here.
  dropHeldLineProof();
  // `typeof window` is NOT a platform check: React Native's setUpGlobals aliases
  // `global.window = global`, so the web branch below ran on device and threw on
  // the absent sessionStorage/localStorage, failing every native logout (#1307).
  // Android and iOS revoke the native LINE session, so the next tap cannot
  // silently reuse the previous LINE account and no LINE token stays on the
  // device. iOS has the LINE SDK since 1.0.11, probed at run time (#4737).
  if (Platform.OS === "ios") {
    const { isNativeLineModuleLinked, logoutNativeLineSdk } =
      await import("@mobile/auth/nativeLineSdkClient");
    // An iOS binary without LINE's module never made a LINE session.
    if (isNativeLineModuleLinked()) {
      await logoutNativeLineSdk();
    }
    return;
  }
  if (Platform.OS === "android") {
    const { logoutNativeLineSdk } =
      await import("@mobile/auth/nativeLineSdkClient");
    await logoutNativeLineSdk();
    return;
  }
  if (typeof window === "undefined") {
    return;
  }

  const errors: unknown[] = [];

  try {
    const storage = window.sessionStorage;
    if (!storage) {
      throw new Error("LINE session storage is unavailable.");
    }
    storage.removeItem(LINE_AUTH_RETURN_HREF_KEY);
    storage.removeItem(LINE_LINK_OWNER_SCOPE_KEY);
    storage.removeItem(LINE_PROOF_MARKER_KEY);
  } catch (error) {
    errors.push(error);
  }

  try {
    if (window.liff?.isLoggedIn?.()) {
      await window.liff.logout?.();
    }
  } catch (error) {
    errors.push(error);
  }

  // liff.logout() only runs when the SDK already happens to be on the page. Sweep
  // the LIFF_STORE:* entries directly so a logout from a cold page still forgets
  // the LINE identity.
  try {
    const storage = window.localStorage;
    if (!storage) {
      throw new Error("LINE local storage is unavailable.");
    }
    const doomed: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(LIFF_STORE_KEY_PREFIX)) {
        doomed.push(key);
      }
    }
    doomed.forEach((key) => storage.removeItem(key));
  } catch (error) {
    errors.push(error);
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, "Could not fully clear LINE auth state.");
  }
}

/**
 * Injects (or reuses) the LIFF v2 SDK. Exported as `loadLineSdk` so the Mini App
 * auto-login can share the same single-instance loader instead of adding a second
 * script tag.
 */
export async function loadLineSdk(): Promise<LiffSdk> {
  return loadLiffSdk();
}

async function loadLiffSdk(): Promise<LiffSdk> {
  if (typeof window === "undefined") {
    throw new Error("LINE login currently supports Expo web only.");
  }

  if (window.liff) {
    return window.liff;
  }

  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${LIFF_SDK_SCRIPT}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("LINE SDK failed to load")),
        {
          once: true,
        },
      );
      if (window.liff) {
        resolve();
      }
      return;
    }

    const script = document.createElement("script");
    script.src = LIFF_SDK_SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("LINE SDK failed to load"));
    document.head.appendChild(script);
  });

  if (!window.liff) {
    throw new Error("LINE SDK unavailable after load");
  }
  return window.liff;
}

/**
 * Opens LIFF login (web). When already logged in inside LINE Mini App / LIFF,
 * returns the access token + profile without a redirect.
 */
export function requestLineLogin(
  liffId = getLiffId(),
  // A Profile-initiated link passes its own callback URL (carrying
  // `intent=link`) so the return trip attaches the identity instead of minting a
  // fresh session.
  options: { redirectUri?: string } = {},
): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  return runAuthProviderLifecycle(() => requestLineLoginOnce(liffId, options));
}

async function requestLineLoginOnce(
  liffId: string,
  options: { redirectUri?: string },
): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  if (Platform.OS !== "web") {
    return Promise.reject(
      new Error("LINE login currently supports Expo web only."),
    );
  }
  if (!liffId) {
    throw new LineLoginNotConfiguredError();
  }

  const liff = await loadLiffSdk();
  // Keep withLoginOnExternalBrowser off: automatic login uses the LIFF Endpoint
  // URL and skips our `/auth/line-callback` handoff + sanitized callbackUrl.
  await liff.init({ liffId });

  if (!liff.isLoggedIn()) {
    liff.login({
      redirectUri:
        options.redirectUri ?? buildLineLoginCallbackUrl(window.location.href),
    });
    // Redirect in progress — reject so the caller does not keep a busy spinner forever.
    throw new LineLoginRedirectStartedError();
  }

  return readLineCredentials(liff);
}

/**
 * Completes the external-browser return path. Unlike requestLineLogin(), this
 * never calls liff.login(): a missing LIFF session is terminal so the callback
 * route cannot bounce between GoGoCash and LINE forever.
 */
export function resumeLineLogin(liffId = getLiffId()): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  return runAuthProviderLifecycle(() => resumeLineLoginOnce(liffId));
}

async function resumeLineLoginOnce(liffId: string): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  if (Platform.OS !== "web") {
    return Promise.reject(
      new Error("LINE login currently supports Expo web only."),
    );
  }
  if (!liffId) {
    throw new LineLoginNotConfiguredError();
  }

  // Snapshot again in case the module-load capture ran before the provider
  // return params were present (BFCache / delayed redirect).
  captureLineAuthReturnHref();
  restoreLineAuthReturnHrefIfNeeded();

  const liff = await loadLiffSdk();
  // The snapshot is SINGLE-USE and is spent here, before init.
  //
  // liff.init() redeems the one-time `code` and then navigates to liffRedirectUri,
  // which unloads the page — so anything sequenced after it may never run. Clearing
  // afterwards left the spent code in sessionStorage, and the next load
  // history.replaceState'd it back into the address bar, so init tried to redeem an
  // already-used code and failed. That is what made users log in twice: the second
  // attempt only worked because LIFF's own storage was warm by then.
  clearLineAuthReturnHref();
  // Do NOT set withLoginOnExternalBrowser here — a missing session must fail
  // closed instead of starting another login redirect loop.
  await liff.init({ liffId });

  if (!liff.isLoggedIn()) {
    throw new LineLoginSessionMissingError();
  }

  return readLineCredentials(liff);
}

/**
 * #3670 s3c-1: sends the member to LINE to confirm it is them, through the
 * dedicated proof LIFF app. It always ends in `LineLoginRedirectStartedError`
 * (the page unloads) or another error; it never resolves. The caller has already
 * cleared the old proof session and written the marker (`beginLineProofConfirm`).
 *
 * Like the other proof calls it does not run through the auth provider queue: a
 * code load's `init()` may never settle, and everything queued behind it,
 * including "Start again", would wait with it.
 */
export async function startLineProofLogin(): Promise<never> {
  if (Platform.OS !== "web") {
    throw new Error("LINE confirmation on the web needs Expo web.");
  }
  const liffId = getLiffProofId();
  if (!liffId) {
    throw new LineLoginNotConfiguredError();
  }

  const liff = await loadLiffSdk();
  // Keep withLoginOnExternalBrowser off, as for sign-in: LIFF must never log in
  // on its own and skip the callback route's marker check.
  await liff.init({ liffId });
  if (liff.isLoggedIn()) {
    // A proof always starts from a cleared proof session. Reusing a warm one
    // would hand over an older, or another person's, ID token.
    throw new Error("The LINE proof session was not clear.");
  }
  liff.login({ redirectUri: buildLineProofCallbackUrl(window.location.href) });
  // Redirect in progress: reject so the caller does not wait on a spinner.
  throw new LineLoginRedirectStartedError();
}

/**
 * #3670 s3c-1: the proof return load, classified once. The caller says whether
 * the document ARRIVED with LIFF return parameters (the route reads that when
 * its module is evaluated, from what `captureLineAuthReturnHref` returns). A
 * load that did is a code load: `liff.init()` will redeem the code and may unload
 * the page. A load that did not is final: init only reads LIFF's stored session.
 * The fact is never recomputed from the address bar or from storage, so a
 * leftover snapshot, Expo Router cleaning the address bar or an effect that runs
 * twice cannot change it. For a code load it gives LIFF its URL back when the
 * router already stripped it, exactly as the sign-in return does. For a final
 * load it touches nothing: a leftover snapshot is never put back in the bar.
 */
export function prepareLineProofReturn(arrivedWithReturnParams: boolean): {
  codeLoad: boolean;
} {
  if (arrivedWithReturnParams) {
    restoreLineAuthReturnHrefIfNeeded();
  }
  return { codeLoad: arrivedWithReturnParams };
}

export type LineProofInitResult =
  { kind: "code-load" } | { idToken: string | null; kind: "final" };

/**
 * #3670 s3c-1: `liff.init()` for the proof app on the return trip.
 *
 * A code load only redeems the code: if init resolves, the redeem is done and
 * the caller replaces the location; the token is not even read. A final load
 * reads the one ID token the proof needs and nothing else of LINE's: not the
 * access token, not the profile. It never calls `liff.login()`, so a missing
 * session ends the attempt and cannot loop. Not queued behind the auth provider
 * queue, for the reason given at `startLineProofLogin`.
 */
export async function runLineProofInit(
  liffId: string,
  codeLoad: boolean,
): Promise<LineProofInitResult> {
  if (Platform.OS !== "web") {
    throw new Error("LINE confirmation on the web needs Expo web.");
  }
  if (!liffId) {
    throw new LineLoginNotConfiguredError();
  }

  const liff = await loadLiffSdk();
  // The snapshot is single use and is spent before init, which may redeem the
  // code and unload the page (see resumeLineLoginOnce).
  clearLineAuthReturnHref();
  // Do NOT set withLoginOnExternalBrowser: a missing session must fail closed.
  await liff.init({ liffId });

  if (!liff.isLoggedIn()) {
    throw new LineLoginSessionMissingError();
  }
  if (codeLoad) {
    return { kind: "code-load" };
  }
  const idToken =
    typeof liff.getIDToken === "function" ? liff.getIDToken() : null;
  return {
    idToken: typeof idToken === "string" && idToken.trim() ? idToken : null,
    kind: "final",
  };
}

/**
 * After a GoGoCash session is persisted, force a same-origin document load so
 * Safari re-reads localStorage synchronously (header + auth guard). Soft
 * expo-router replaces can leave the shell painted as signed-out.
 */
export function navigateAfterLineAuthSuccess(
  path: string,
  replaceFn: (href: string) => void,
): void {
  const safePath = sanitizeCallbackPath(
    path,
    LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
  );

  if (Platform.OS === "web" && typeof window !== "undefined") {
    const target = new URL(safePath, window.location.origin);
    window.location.replace(`${target.pathname}${target.search}${target.hash}`);
    return;
  }

  replaceFn(safePath);
}

async function readLineCredentials(liff: LiffSdk): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  const accessToken = liff.getAccessToken();
  if (!accessToken) {
    throw new LineLoginSessionMissingError();
  }

  const profile = await liff.getProfile();
  if (!profile?.userId) {
    throw new Error("LINE profile missing userId");
  }

  return { accessToken, profile };
}

export async function exchangeLineAuth({
  accessToken,
  ageAttested,
  apiUrl,
  country,
  fetchImpl = fetch,
  getConsentId,
  market,
  profile,
  referralId,
  termsEvidence,
}: {
  accessToken: string;
  /** Thai majority attestation — required by the API for new registrations. */
  ageAttested?: boolean;
  apiUrl: string;
  country?: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  /**
   * Launch market from the region picker. `/auth/line-login` creates when
   * new, so this is always sent; the server reads it only when minting a
   * new account.
   */
  market?: string;
  profile: LineProfilePayload;
  /**
   * Pending invite code, when this device arrived from a referral link.
   * `/auth/line-login` creates when new, and passes this straight into
   * `registerVerified` — so omitting it credited nobody on every LINE signup,
   * the same fault the Firebase paths had until 2026-08-11. Read it out with
   * `peekPendingReferralId()` and only consume it once the response confirms
   * `is_new_user`, so an existing member logging in cannot burn a code that a
   * genuine signup on the same device should still get.
   */
  referralId?: string;
  termsEvidence?: import("@mobile/legal/registrationTermsEvidence").RegistrationTermsEvidence;
}): Promise<MobileSession> {
  const baseUrl = apiUrl.replace(/\/+$/, "");
  const consentHeaders = await readPdpaConsentHeaders(getConsentId);
  const registrationMarket = market?.trim();
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/auth/line-login`, {
      body: JSON.stringify({
        id_line: profile.userId,
        ...(profile.displayName ? { username: profile.displayName } : {}),
        ...(profile.pictureUrl ? { picture_url: profile.pictureUrl } : {}),
        ...(country ? { country } : {}),
        ...(registrationMarket ? { market: registrationMarket } : {}),
        ...(referralId?.trim() ? { referral_id: referralId.trim() } : {}),
        ...(ageAttested === true ? { age_attested: true } : {}),
        ...(ageAttested === true && termsEvidence ? termsEvidence : {}),
      }),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...consentHeaders,
        // #5364 — the API logs the build's platform and version per sign-in.
        ...readClientBuildHeaders(),
      },
      method: "POST",
    });
  } catch {
    throw new LineAuthExchangeError("provider-unavailable", 0);
  }

  reportMaintenancePauseFromResponse(response);
  const body = (await response
    .json()
    .catch(() => ({}))) as BackendLoginResponse & {
    code?: unknown;
  };
  if (!response.ok) {
    throw createLineAuthExchangeError(response.status, body.code);
  }

  try {
    return mapLoginResponseToMobileSession(body);
  } catch {
    throw new LineAuthExchangeError("account-link-failed", response.status);
  }
}

function createLineAuthExchangeError(
  status: number,
  responseCode: unknown,
): LineAuthExchangeError {
  const code = typeof responseCode === "string" ? responseCode : undefined;

  if (
    code === "LINE_TOKEN_MISSING" ||
    code === "LINE_TOKEN_INVALID" ||
    code === "LINE_IDENTITY_MISMATCH" ||
    code === "LINE_CHANNEL_MISMATCH"
  ) {
    return new LineAuthExchangeError("session-expired", status, code);
  }
  if (code === "ACCOUNT_DISABLED" || code === "LINE_ACCOUNT_DISABLED") {
    return new LineAuthExchangeError("account-disabled", status, code);
  }
  if (
    code === "LINE_PROVIDER_UNAVAILABLE" ||
    code === "LINE_CHANNEL_NOT_CONFIGURED"
  ) {
    return new LineAuthExchangeError("provider-unavailable", status, code);
  }
  if (code === "LINE_ACCOUNT_LINK_FAILED" || code === "LINE_ACCOUNT_CONFLICT") {
    return new LineAuthExchangeError("account-link-failed", status, code);
  }

  if (status === 400 || status === 401) {
    return new LineAuthExchangeError("session-expired", status);
  }
  if (status === 403) {
    return new LineAuthExchangeError("account-disabled", status);
  }
  if (status === 409 || status === 422 || status === 500) {
    return new LineAuthExchangeError("account-link-failed", status);
  }
  if (status === 502 || status === 503 || status === 504) {
    return new LineAuthExchangeError("provider-unavailable", status);
  }

  return new LineAuthExchangeError("unknown", status);
}
