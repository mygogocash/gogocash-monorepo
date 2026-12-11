import { Platform } from "react-native";

import {
  proveForSignInAdd,
  StepUpError,
  type AddSignInPurpose,
} from "@mobile/auth/addSignInProof";
import {
  getConfiguredFrontendOrigin,
  shouldRedirectToCanonicalWebOrigin,
} from "@mobile/auth/canonicalWebOrigin";
import {
  clearLineAuthState,
  getLiffProofId,
  isLineProofConfigured,
  LINE_AUTH_CALLBACK_PATH,
  LINE_AUTH_PROOF_INTENT,
  LineLoginRedirectStartedError,
  prepareLineProofReturn,
  runLineProofInit,
  startLineProofLogin,
  type LineProofInitResult,
} from "@mobile/auth/lineLogin";
import {
  clearLineProofMarker,
  holdLineProof,
  isLineWebProofPurpose,
  LINE_PROOF_DEFAULT_RETURN_PATH,
  peekLineProofMarker,
  setLineProofPhase,
  spendLineProofMarker,
  startLineProofMarker,
  type LineHeldProofKey,
  type LineProofMarker,
  type LineProofMarkerInput,
  type LineProofPhase,
  type LineWebProofPurpose,
} from "@mobile/auth/lineWebProof";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";

/**
 * #3670 s3c-1: confirm it's you with LINE on the web, as one flow.
 *
 * Start: clear the old proof LIFF session, write the marker, leave for LINE.
 * Return: the load that carries LIFF's return parameters only redeems the code;
 * the final load spends the marker, posts the LINE ID token once, clears
 * everything and holds the proof in memory for the add that started the trip.
 * No timer clears state anywhere in it: a slow link only makes the member wait.
 *
 * The design is `docs/superpowers/plans/2026-11-13-s3c-line-confirm-on-the-web-design.md`.
 * Nothing starts this flow yet: the sheet that does is the next slice, and the
 * server lists the way only while a step-up switch is on.
 */

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * True when the callback route was reached by a proof trip: `intent=proof` at
 * the top level, or inside a same-origin `liffRedirectUri` for the callback
 * path (an Endpoint landing carries `intent` only there). This is one of the two
 * signals; the other is a live marker, checked by the flow.
 */
export function isLineProofIntent(
  params: {
    intent?: string | string[];
    liffRedirectUri?: string | string[];
  },
  origin: string,
): boolean {
  if (firstParam(params.intent)?.trim() === LINE_AUTH_PROOF_INTENT) {
    return true;
  }
  const nested = firstParam(params.liffRedirectUri);
  if (!nested || !origin) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(nested, origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) {
    return false;
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return (
    path === LINE_AUTH_CALLBACK_PATH &&
    url.searchParams.get("intent")?.trim() === LINE_AUTH_PROOF_INTENT
  );
}

/**
 * Whether the callback route shows the proof page. Three things must all hold:
 * the web (LINE's phone apps confirm in process and never come back through the
 * route), the proof LIFF id set (this way's off switch: with it unset the route
 * is exactly what it was, so a crafted `?intent=proof` link does nothing new),
 * and a proof intent. This is one of the two signals; the other is a live
 * marker, checked by the flow.
 */
export function isLineProofReturn(
  params: Parameters<typeof isLineProofIntent>[0],
  origin: string,
): boolean {
  return (
    Platform.OS === "web" &&
    isLineProofConfigured() &&
    isLineProofIntent(params, origin)
  );
}

const KNOWN_WEB_ALIAS_HOSTS = new Set([
  "gogocash.co",
  "www.gogocash.co",
  "beta.gogocash.co",
  "staging.gogocash.co",
]);
const RAILWAY_ALIAS_SUFFIX = ".up.railway.app";

export function isWebLineProofOrigin(
  currentHref: string,
  frontendUrl = process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ?? "",
): boolean {
  if (!currentHref) {
    return false;
  }
  const configuredOrigin = getConfiguredFrontendOrigin(frontendUrl);
  if (!configuredOrigin) {
    return false;
  }
  let currentUrl: URL;
  try {
    currentUrl = new URL(currentHref);
  } catch {
    return false;
  }
  if (currentUrl.protocol !== "http:" && currentUrl.protocol !== "https:") {
    return false;
  }
  const host = currentUrl.hostname.toLowerCase();
  if (
    KNOWN_WEB_ALIAS_HOSTS.has(host) ||
    host.endsWith(RAILWAY_ALIAS_SUFFIX)
  ) {
    return false;
  }
  // Compute the expected LIFF return origin from the configured frontend
  // origin by probing the callback route (so apex gogocash.co resolves to
  // app.gogocash.co). Any mismatch fails closed (T6).
  const configuredProbe = new URL(
    LINE_AUTH_CALLBACK_PATH,
    configuredOrigin,
  ).toString();
  const canonicalTarget = shouldRedirectToCanonicalWebOrigin(
    configuredProbe,
    frontendUrl,
  );
  const expectedReturnOrigin = canonicalTarget
    ? new URL(canonicalTarget).origin
    : configuredOrigin;
  return currentUrl.origin === expectedReturnOrigin;
}

export class LineProofStartError extends Error {
  readonly reason: "clear" | "not-configured" | "purpose" | "storage";

  constructor(
    reason: "clear" | "not-configured" | "purpose" | "storage",
    options?: { cause?: unknown },
  ) {
    super(`LINE confirmation did not start: ${reason}`);
    this.name = "LineProofStartError";
    this.reason = reason;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export type BeginLineProofDeps = {
  clearMarker: () => void;
  clearState: () => Promise<void>;
  isConfigured: () => boolean;
  startLogin: () => Promise<never>;
  startMarker: (input: LineProofMarkerInput) => boolean;
};

function createBeginDeps(): BeginLineProofDeps {
  return {
    clearMarker: clearLineProofMarker,
    clearState: () => clearLineAuthState(),
    isConfigured: isLineProofConfigured,
    startLogin: () => startLineProofLogin(),
    startMarker: (input) => startLineProofMarker(input),
  };
}

/**
 * The tap: clear first, write the marker second, leave for LINE third. The
 * order matters twice: the clear also removes the marker key, so a marker
 * written before it would be gone, and a proof must always start from a clear
 * proof session. It never resolves: leaving for LINE ends in
 * `LineLoginRedirectStartedError`, which is not a failure, so the marker stays.
 * Any other failure removes the marker. Blocked storage means nothing starts.
 */
export async function beginLineProofConfirm(
  args: LineProofMarkerInput,
  deps: BeginLineProofDeps = createBeginDeps(),
): Promise<never> {
  if (!deps.isConfigured()) {
    throw new LineProofStartError("not-configured");
  }
  if (!isLineWebProofPurpose(args.purpose)) {
    throw new LineProofStartError("purpose");
  }
  try {
    await deps.clearState();
  } catch (error) {
    throw new LineProofStartError("clear", { cause: error });
  }
  if (!deps.startMarker(args)) {
    throw new LineProofStartError("storage");
  }
  try {
    return await deps.startLogin();
  } catch (error) {
    if (!(error instanceof LineLoginRedirectStartedError)) {
      deps.clearMarker();
    }
    throw error;
  }
}

export type LineProofFailure =
  | "cannot-confirm"
  | "expired"
  | "mismatch"
  | "session"
  | "terms"
  | "unavailable";

export type LineProofReturnResult =
  | { kind: "navigating" }
  | { kind: "proof"; returnPath: string }
  | {
      kind: "failed";
      purpose: LineWebProofPurpose | null;
      reason: LineProofFailure;
      returnPath: string;
    };

/**
 * What the route knew when its module was evaluated: whether the URL the
 * document arrived with carried LIFF return parameters (a code load) or not (a
 * final load). It is read once, held in memory, and never recomputed or read
 * back from storage, so a leftover snapshot, Expo Router cleaning the address
 * bar or an effect that runs twice cannot change it.
 */
export type LineProofReturnInput = { arrivedWithReturnParams: boolean };

export type LineProofSession = {
  backendAccessToken: string;
  ownerScope: string;
};

export type LineProofReturnDeps = {
  clearAll: () => Promise<void>;
  hold: (key: LineHeldProofKey, proof: string) => boolean;
  now: () => number;
  origin: () => string;
  peekMarker: (now: number) => LineProofMarker | null;
  prepareReturn: (arrivedWithReturnParams: boolean) => { codeLoad: boolean };
  prove: (args: {
    backendAccessToken: string;
    lineIdToken: string;
    purpose: LineWebProofPurpose;
  }) => Promise<{ reauthProof: string }>;
  proofLiffId: () => string;
  readSession: () => Promise<LineProofSession | null>;
  replaceLocation: (href: string) => void;
  runInit: (liffId: string, codeLoad: boolean) => Promise<LineProofInitResult>;
  setAddressBar: (pathAndSearch: string) => void;
  setPhase: (phase: LineProofPhase, now: number) => boolean;
  spendMarker: (now: number) => LineProofMarker | null;
};

async function readCurrentSession(): Promise<LineProofSession | null> {
  const store = await getSharedSessionStore();
  const session = await store?.getSession();
  const identity = resolveMobileSessionIdentity(session);
  const ownerScope = resolveMobileSessionAccountScope(identity);
  if (
    !store ||
    !session ||
    !identity ||
    !ownerScope ||
    !hasUsableMobileSessionToken(session, getMobileEnv().accountDataSource)
  ) {
    return null;
  }
  return { backendAccessToken: identity.accessToken, ownerScope };
}

function createLineProofReturnDeps(): LineProofReturnDeps {
  return {
    clearAll: () => clearLineAuthState(),
    hold: holdLineProof,
    now: () => Date.now(),
    origin: () => window.location.origin,
    peekMarker: peekLineProofMarker,
    prepareReturn: prepareLineProofReturn,
    prove: ({ backendAccessToken, lineIdToken, purpose }) =>
      proveForSignInAdd({
        apiUrl: getMobileEnv().apiUrl,
        backendAccessToken,
        lineIdToken,
        purpose: purpose satisfies AddSignInPurpose,
      }),
    proofLiffId: getLiffProofId,
    readSession: readCurrentSession,
    replaceLocation: (href) => window.location.replace(href),
    runInit: runLineProofInit,
    setAddressBar: (pathAndSearch) =>
      window.history.replaceState(window.history.state, "", pathAndSearch),
    setPhase: setLineProofPhase,
    spendMarker: spendLineProofMarker,
  };
}

// The return flow runs once per document. A remount, or an effect that runs
// twice, gets the same promise back, so the code load can never start a second
// init() on top of the first while its redeem is still in flight. "Start again"
// ends that run for good (see abandonLineProof): this document never starts
// another, because a new trip leaves for LINE and comes back as a new document.
let documentRun: Promise<LineProofReturnResult> | null = null;

// "Start again" bumps it. A run that is still in flight compares it after each
// step that can outlive the tap (the LIFF init, the session read, the POST, the
// clear) and stops there, so a late answer cannot navigate, post or hold a proof
// the member threw away.
let abandonGeneration = 0;

export function runLineProofReturnOnce(
  input: LineProofReturnInput,
  deps: LineProofReturnDeps = createLineProofReturnDeps(),
): Promise<LineProofReturnResult> {
  documentRun ??= completeLineProofReturn(input, deps);
  return documentRun;
}

export function resetLineProofReturnForTests(): void {
  documentRun = null;
}

/**
 * "Start again": forget the marker, the LIFF session and any held proof, stop a
 * run that is still in flight, and end this document's run: anything that asks
 * for it again is told "expired" at once and nothing touches LIFF a second time.
 */
export async function abandonLineProof(): Promise<void> {
  abandonGeneration += 1;
  documentRun = Promise.resolve<LineProofReturnResult>({
    kind: "failed",
    purpose: null,
    reason: "expired",
    returnPath: LINE_PROOF_DEFAULT_RETURN_PATH,
  });
  await clearLineAuthState();
}

function finalTarget(origin: string): { href: string; pathAndSearch: string } {
  const url = new URL(LINE_AUTH_CALLBACK_PATH, origin);
  url.searchParams.set("intent", LINE_AUTH_PROOF_INTENT);
  return {
    href: url.toString(),
    pathAndSearch: `${url.pathname}${url.search}`,
  };
}

function failureFor(error: unknown): LineProofFailure {
  if (!(error instanceof StepUpError)) {
    return "unavailable";
  }
  switch (error.code) {
    case "FRESH_SIGN_IN_REQUIRED":
      return "expired";
    case "SESSION_REAUTH_REQUIRED":
      return "session";
    case "SIGN_IN_MISMATCH":
      return "mismatch";
    case "TERMS_REACCEPTANCE_REQUIRED":
      return "terms";
    case "PROOF_METHOD_NOT_AVAILABLE":
    case "PROOF_METHOD_REQUIRED":
    case "SUPPORT_REQUIRED":
      return "cannot-confirm";
    default:
      return "unavailable";
  }
}

async function failed(
  deps: LineProofReturnDeps,
  reason: LineProofFailure,
  marker: Pick<LineProofMarker, "purpose" | "returnPath"> | null,
): Promise<LineProofReturnResult> {
  // Every failure clears the marker and the proof LIFF session. A clear that
  // itself fails changes nothing here: the member is already being told.
  try {
    await deps.clearAll();
  } catch {
    // The next start clears again, and refuses to start if it cannot.
  }
  return {
    kind: "failed",
    purpose: marker?.purpose ?? null,
    reason,
    returnPath: marker?.returnPath ?? LINE_PROOF_DEFAULT_RETURN_PATH,
  };
}

/**
 * The return from LINE, on `/auth/line-callback?intent=proof`.
 *
 * - No live marker: sweep and stop. A marker alone, or the intent alone, does
 *   nothing; the route only gets here with the intent.
 * - Code load (the document arrived with LIFF return parameters, see
 *   {@link LineProofReturnInput}): set phase `redeeming` and spend the return
 *   snapshot BEFORE `liff.init()`, which redeems the code and may then unload the
 *   page, so its promise may never settle. Nothing after it is guaranteed to run,
 *   and nothing here waits on a timer. If init resolves, the redeem is done: set
 *   the address bar, replace the location with the final URL and stop. Never
 *   spend, post or clear here.
 * - Final load (arrived without return parameters, phase `redeeming`): init resolves with a
 *   session, only then spend the marker, check the account, post the LINE ID
 *   token once, clear everything, then hold the proof for that add.
 * - "Start again" (see {@link abandonLineProof}) while any step is pending: the
 *   run stops at its next check, clears once more, and navigates, spends, posts
 *   and holds nothing.
 */
export async function completeLineProofReturn(
  input: LineProofReturnInput,
  deps: LineProofReturnDeps = createLineProofReturnDeps(),
): Promise<LineProofReturnResult> {
  const known: { marker: KnownMarker | null } = { marker: null };
  const generation = abandonGeneration;
  const abandoned = () => generation !== abandonGeneration;
  try {
    return await returnFlow(input, deps, known, abandoned);
  } catch {
    // Anything unexpected (a session store that throws, say) is still a
    // failure: clear everything and tell the member, never leave tokens at rest
    // behind a page that waits for ever.
    return failed(deps, "unavailable", known.marker);
  }
}

type KnownMarker = Pick<LineProofMarker, "purpose" | "returnPath">;

async function returnFlow(
  input: LineProofReturnInput,
  deps: LineProofReturnDeps,
  known: { marker: KnownMarker | null },
  abandoned: () => boolean,
): Promise<LineProofReturnResult> {
  const marker = deps.peekMarker(deps.now());
  if (!marker) {
    return failed(deps, "expired", null);
  }
  known.marker = marker;
  const liffId = deps.proofLiffId();
  if (!liffId) {
    return failed(deps, "expired", marker);
  }

  const { codeLoad } = deps.prepareReturn(input.arrivedWithReturnParams);
  if (codeLoad) {
    if (!deps.setPhase("redeeming", deps.now())) {
      return failed(deps, "expired", marker);
    }
    try {
      await deps.runInit(liffId, true);
    } catch {
      return failed(deps, "expired", marker);
    }
    // "Start again" while init was pending: the member left this page, and LIFF
    // may have written its tokens after the tap cleared them. Navigate nowhere
    // and clear once more.
    if (abandoned()) {
      return failed(deps, "expired", marker);
    }
    // The final load's referrer is this page's URL when it leaves. LIFF's
    // Android step reads it, and a referrer that still holds `liffClientId` can
    // make the final load's init() wait behind a LINE alert that never settles.
    // So the address bar is set to the clean path first.
    const target = finalTarget(deps.origin());
    try {
      deps.setAddressBar(target.pathAndSearch);
    } catch {
      // Not fatal: the replace still goes, only the referrer stays unclean.
    }
    deps.replaceLocation(target.href);
    return { kind: "navigating" };
  }

  if (marker.phase !== "redeeming") {
    return failed(deps, "expired", marker);
  }
  let init: LineProofInitResult;
  try {
    init = await deps.runInit(liffId, false);
  } catch {
    return failed(deps, "expired", marker);
  }
  // An abandoned run must not spend a marker: a trip started after "Start again"
  // owns the marker now.
  if (init.kind !== "final" || abandoned()) {
    return failed(deps, "expired", marker);
  }

  // Single flight: the marker is deleted before the exchange, so a reload finds
  // nothing and calls nothing. A tab that LIFF's Android alert opens with
  // window.open copies the session storage, marker included, so a copy can post
  // once more; the server's burn answers that (design note, return handling).
  const spent = deps.spendMarker(deps.now());
  if (!spent) {
    return failed(deps, "expired", marker);
  }
  known.marker = spent;
  const session = await deps.readSession();
  if (abandoned()) {
    return failed(deps, "expired", spent);
  }
  if (!session || session.ownerScope !== spent.ownerScope) {
    return failed(deps, "session", spent);
  }
  if (init.idToken === null) {
    // openid is missing on the proof app: this way cannot confirm anyone.
    return failed(deps, "cannot-confirm", spent);
  }

  let proof: string;
  try {
    ({ reauthProof: proof } = await deps.prove({
      backendAccessToken: session.backendAccessToken,
      lineIdToken: init.idToken,
      purpose: spent.purpose,
    }));
  } catch (error) {
    return failed(deps, failureFor(error), spent);
  }

  const after = await deps.readSession();
  if (!after || after.ownerScope !== spent.ownerScope) {
    return failed(deps, "session", spent);
  }
  try {
    await deps.clearAll();
  } catch {
    // Tokens may be left at rest: the proof is not held.
    return {
      kind: "failed",
      purpose: spent.purpose,
      reason: "unavailable",
      returnPath: spent.returnPath,
    };
  }
  // "Start again" during the POST or the clear: the member threw this proof
  // away, so it is never held.
  if (abandoned()) {
    return failed(deps, "expired", spent);
  }
  // The clear also drops a held proof, so this one is held after it.
  if (
    !deps.hold(
      {
        addId: spent.addId,
        ownerScope: spent.ownerScope,
        purpose: spent.purpose,
      },
      proof,
    )
  ) {
    return {
      kind: "failed",
      purpose: spent.purpose,
      reason: "unavailable",
      returnPath: spent.returnPath,
    };
  }
  return { kind: "proof", returnPath: spent.returnPath };
}
