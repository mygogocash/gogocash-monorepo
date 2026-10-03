import { Platform } from "react-native";

import { ApiError } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import {
  isDappStoreUpdateChannel,
  readNativeUpdateChannel,
} from "@mobile/config/distributionChannel";
import { playIntegrityErrorMessages } from "@mobile/i18n/toastMessages";
import { captureHandledException } from "@mobile/observability/client";
import type { WithdrawBaseClient } from "@mobile/withdraw/api";
import type { PlayIntegrityModule } from "../../modules/play-integrity";

/**
 * Play Integrity for money-moving requests (PI-SPEC §7).
 *
 * The API's PLAY_INTEGRITY_MODE is the only switch: with it off the challenge
 * answers `{ enabled: false }` and nothing below touches the native bridge.
 * Everything here is best effort. A failure never blocks the member on the
 * client; it sends fewer headers and lets the server's mode decide.
 *
 * Money-path rule: the token and nonce leave this module only as request
 * headers. Diagnostics carry numeric codes and a fixed stage name, never
 * either value.
 */

/** Mirrors the API's PLAY_INTEGRITY_ACTIONS; one per guarded money route. */
export type PlayIntegrityAction =
  | "withdraw.create"
  | "withdraw.signature"
  | "withdraw.manual"
  | "withdraw.bank_transfer"
  | "withdraw.method_create"
  | "withdraw.method_update"
  | "withdraw.payout_details"
  | "withdraw.solana_submit";

export type PlayIntegrityChallengeRequest = {
  action: PlayIntegrityAction;
  idempotency_key?: string;
};

export type PlayIntegrityChallengePost = (
  path: string,
  body: PlayIntegrityChallengeRequest,
  options: { signal: AbortSignal },
) => Promise<unknown>;

export type PlayIntegrityHeaders = {
  headers: Record<string, string>;
  /** Native handle for one later remediation dialog, when the bridge kept one. */
  handle?: string;
  /** Set when the native request failed; true if Play says a dialog can fix it. */
  remediable?: boolean;
};

export type PlayIntegrityDeps = {
  platformOS?: string;
  /**
   * Native expo-updates channel; defaults to the binary's own. On the Solana
   * dApp Store channels (#2995) the app is not distributed by Play, so it asks
   * for no token and shows no Play dialog.
   */
  updateChannel?: string;
  loadNativeModule?: () => PlayIntegrityModule | null;
  reportFailure?: (error: Error, context: Record<string, unknown>) => void;
  challengeTimeoutMs?: number;
  tokenTimeoutMs?: number;
  retryDelayMs?: number;
  dialogTimeoutMs?: number;
};

export const PLAY_INTEGRITY_CHALLENGE_PATH = "/play-integrity/challenge";

const TOKEN_HEADER = "X-Play-Integrity-Token";
const NONCE_HEADER = "X-Play-Integrity-Nonce";
const ERROR_HEADER = "X-Play-Integrity-Error";

const CHALLENGE_TIMEOUT_MS = 5_000;
// Classic requests take "a few seconds", most under 10s (Google's classic
// request guide). The busy state stays up for the whole wait.
const TOKEN_TIMEOUT_MS = 12_000;
const TOKEN_RETRY_DELAY_MS = 1_000;
// Only a safety net against a native promise that never settles: the member
// may legitimately spend a while in a Play Store update flow.
const DIALOG_TIMEOUT_MS = 120_000;

/**
 * IntegrityErrorCode values Google lists as retryable: NETWORK_ERROR,
 * GOOGLE_SERVER_UNAVAILABLE, CLIENT_TRANSIENT_ERROR (classic value) and
 * INTERNAL_ERROR. TOO_MANY_REQUESTS (-8) is left out on purpose: classic
 * tokens are capped at 5 per minute per app instance, and an immediate retry
 * only spends another.
 */
const RETRYABLE_ERROR_CODES: ReadonlySet<number> = new Set([-3, -12, -17, -100]);

/**
 * Node rejects a request whose headers total more than 16 KiB (431) before any
 * guard runs, which would fail the withdrawal itself even in shadow mode. A
 * token this large is dropped so the request still goes through as "missing".
 */
const MAX_TOKEN_HEADER_LENGTH = 12_000;

/** Google's nonce rule: URL-safe base64, no wrapping, 16–500 characters. */
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,500}={0,2}$/;
const CLOUD_PROJECT_NUMBER_PATTERN = /^\d{1,20}$/;

/** IntegrityDialogTypeCode by the dialog name the API sends as `remediation`. */
const REMEDIATION_TYPE_CODES: ReadonlyMap<string, number> = new Map([
  ["GET_LICENSED", 1],
  ["CLOSE_UNKNOWN_ACCESS_RISK", 2],
  ["CLOSE_ALL_ACCESS_RISK", 3],
  ["GET_INTEGRITY", 4],
  ["GET_STRONG_INTEGRITY", 5],
]);
const GET_INTEGRITY_TYPE_CODE = 4;

/** IntegrityDialogResponseCode DIALOG_CANCELLED (2) and DIALOG_SUCCESSFUL (3). */
const DIALOG_SHOWN_CODES: ReadonlySet<number> = new Set([2, 3]);

const TIMED_OUT = Symbol("playIntegrityTimedOut");
// A fresh object per call: callers spread `headers` into their own requests.
const noHeaders = (): PlayIntegrityHeaders => ({ headers: {} });

type IntegrityStage =
  | "challenge"
  | "challenge_timeout"
  | "challenge_malformed"
  | "token"
  | "token_timeout"
  | "token_unavailable"
  | "token_oversize";

class PlayIntegrityDiagnostic extends Error {
  constructor(stage: IntegrityStage) {
    super(`Play Integrity ${stage} failed`);
    this.name = "PlayIntegrityDiagnostic";
  }
}

function loadDefaultNativeModule(): PlayIntegrityModule | null {
  // Keep Expo's native registry out of web/iOS/test module evaluation. Metro
  // still sees the literal require and bundles this Android-only lookup.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nativeModule = require("../../modules/play-integrity") as {
    loadPlayIntegrityModule(): PlayIntegrityModule | null;
  };
  return nativeModule.loadPlayIntegrityModule();
}

function resolveDeps(deps: PlayIntegrityDeps) {
  return {
    platformOS: deps.platformOS ?? Platform.OS,
    updateChannel:
      "updateChannel" in deps ? deps.updateChannel : readNativeUpdateChannel(),
    loadNativeModule: deps.loadNativeModule ?? loadDefaultNativeModule,
    reportFailure: deps.reportFailure ?? captureHandledException,
    challengeTimeoutMs: deps.challengeTimeoutMs ?? CHALLENGE_TIMEOUT_MS,
    tokenTimeoutMs: deps.tokenTimeoutMs ?? TOKEN_TIMEOUT_MS,
    retryDelayMs: deps.retryDelayMs ?? TOKEN_RETRY_DELAY_MS,
    dialogTimeoutMs: deps.dialogTimeoutMs ?? DIALOG_TIMEOUT_MS,
  };
}

function loadAndroidBridge(
  platformOS: string,
  loadNativeModule: () => PlayIntegrityModule | null,
): PlayIntegrityModule | null {
  if (platformOS !== "android") {
    return null;
  }
  try {
    return loadNativeModule();
  } catch {
    return null;
  }
}

/**
 * Race an operation against a settling timer. Abort alone cannot bound time
 * spent before a fetch exists (session read, consent id), so the timer
 * resolves on its own; `onTimeout` lets the caller abort what it can.
 */
async function settleWithin<T>(
  operation: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      onTimeout?.();
      resolve(TIMED_OUT);
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function delay(ms: number): Promise<void> {
  return ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();
}

type ParsedChallenge = { nonce: string; cloudProjectNumber: string | null };

function parseChallenge(
  response: unknown,
): ParsedChallenge | "disabled" | "malformed" {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return "malformed";
  }
  const body = response as Record<string, unknown>;
  if (body.enabled !== true) {
    return body.enabled === false ? "disabled" : "malformed";
  }
  if (typeof body.nonce !== "string" || !NONCE_PATTERN.test(body.nonce)) {
    return "malformed";
  }
  const cloudProjectNumber =
    typeof body.cloud_project_number === "string" &&
    CLOUD_PROJECT_NUMBER_PATTERN.test(body.cloud_project_number)
      ? body.cloud_project_number
      : null;
  return { nonce: body.nonce, cloudProjectNumber };
}

type TokenAttempt =
  | { kind: "ok"; token: string; handle: string }
  | { kind: "error"; errorCode: number; remediable: boolean; handle?: string }
  | { kind: "unavailable"; stage: "token_timeout" | "token_unavailable" };

function readTokenResult(result: unknown): TokenAttempt {
  if (!result || typeof result !== "object") {
    return { kind: "unavailable", stage: "token_unavailable" };
  }
  const value = result as Record<string, unknown>;
  if (
    value.ok === true &&
    typeof value.token === "string" &&
    value.token.length > 0 &&
    typeof value.handle === "string"
  ) {
    return { kind: "ok", token: value.token, handle: value.handle };
  }
  if (
    value.ok === false &&
    typeof value.errorCode === "number" &&
    Number.isInteger(value.errorCode)
  ) {
    return {
      kind: "error",
      errorCode: value.errorCode,
      remediable: value.remediable === true,
      ...(typeof value.handle === "string" && value.handle
        ? { handle: value.handle }
        : {}),
    };
  }
  return { kind: "unavailable", stage: "token_unavailable" };
}

async function requestTokenOnce(
  bridge: PlayIntegrityModule,
  challenge: ParsedChallenge,
  timeoutMs: number,
): Promise<TokenAttempt> {
  try {
    const outcome = await settleWithin(
      bridge.requestToken(challenge.nonce, challenge.cloudProjectNumber),
      timeoutMs,
    );
    if (outcome === TIMED_OUT) {
      return { kind: "unavailable", stage: "token_timeout" };
    }
    return readTokenResult(outcome);
  } catch {
    return { kind: "unavailable", stage: "token_unavailable" };
  }
}

function readHttpStatus(error: unknown): number {
  return error instanceof ApiError ? error.status : 0;
}

/**
 * Challenge the API and attach a classic Play Integrity token to one money
 * request. Every submit attempt calls this again (including an idempotent
 * retry of the same command), because a nonce is single use. Never throws.
 */
export async function getPlayIntegrityHeaders(
  request: {
    post: PlayIntegrityChallengePost;
    action: PlayIntegrityAction;
    idempotencyKey?: string;
  },
  deps: PlayIntegrityDeps = {},
): Promise<PlayIntegrityHeaders> {
  const resolved = resolveDeps(deps);
  const report = (stage: IntegrityStage, numbers: Record<string, number> = {}) => {
    try {
      resolved.reportFailure(new PlayIntegrityDiagnostic(stage), {
        surface: "playIntegrity",
        stage,
        $exception_fingerprint: `play_integrity:${stage}`,
        ...numbers,
      });
    } catch {
      // Diagnostics must never turn a best-effort header into a failed withdrawal.
    }
  };

  try {
    // Off Play: no challenge (so no unused nonce), no bridge, no diagnostics.
    if (isDappStoreUpdateChannel(resolved.updateChannel)) {
      return noHeaders();
    }
    const bridge = loadAndroidBridge(resolved.platformOS, resolved.loadNativeModule);
    if (!bridge) {
      return noHeaders();
    }

    const controller = new AbortController();
    let challengeResponse: unknown;
    try {
      const outcome = await settleWithin(
        request.post(
          PLAY_INTEGRITY_CHALLENGE_PATH,
          {
            action: request.action,
            ...(request.idempotencyKey
              ? { idempotency_key: request.idempotencyKey }
              : {}),
          },
          { signal: controller.signal },
        ),
        resolved.challengeTimeoutMs,
        () => controller.abort(),
      );
      if (outcome === TIMED_OUT) {
        report("challenge_timeout");
        return noHeaders();
      }
      challengeResponse = outcome;
    } catch (error) {
      const status = readHttpStatus(error);
      // Status 0 never reached the API (offline, session changed); the money
      // request right after reports that failure itself.
      if (status !== 0) {
        report("challenge", { status });
      }
      return noHeaders();
    }

    const challenge = parseChallenge(challengeResponse);
    if (challenge === "disabled") {
      return noHeaders();
    }
    if (challenge === "malformed") {
      report("challenge_malformed");
      return noHeaders();
    }

    let attempt = await requestTokenOnce(bridge, challenge, resolved.tokenTimeoutMs);
    if (attempt.kind === "error" && RETRYABLE_ERROR_CODES.has(attempt.errorCode)) {
      // Same nonce: the API consumes it only when the money request arrives.
      await delay(resolved.retryDelayMs);
      attempt = await requestTokenOnce(bridge, challenge, resolved.tokenTimeoutMs);
    }

    if (attempt.kind === "unavailable") {
      report(attempt.stage);
      return noHeaders();
    }
    if (attempt.kind === "error") {
      report("token", { error_code: attempt.errorCode });
      return {
        headers: { [ERROR_HEADER]: String(attempt.errorCode) },
        ...(attempt.handle ? { handle: attempt.handle } : {}),
        remediable: attempt.remediable,
      };
    }
    if (attempt.token.length > MAX_TOKEN_HEADER_LENGTH) {
      report("token_oversize", { length: attempt.token.length });
      return noHeaders();
    }
    return {
      headers: {
        [TOKEN_HEADER]: attempt.token,
        [NONCE_HEADER]: challenge.nonce,
      },
      handle: attempt.handle,
    };
  } catch {
    return noHeaders();
  }
}

/**
 * The challenge POST through the shared client, pinned to the account that
 * started the money request, with the helper's abort signal.
 */
export function playIntegrityChallengePost(
  client: Pick<WithdrawBaseClient, "post">,
  expectedSessionIdentity?: MobileSessionIdentity | null,
): PlayIntegrityChallengePost {
  return (path, body, { signal }) =>
    client.post(path, body, undefined, {
      ...(expectedSessionIdentity ? { expectedSessionIdentity } : {}),
      signal,
    });
}

/** 403 refusals where the device, not the request, is the problem. */
export function isPlayIntegrityRefusal(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.code === "PLAY_INTEGRITY_FAILED" ||
      error.code === "PLAY_INTEGRITY_REQUIRED")
  );
}

/**
 * After a refused money request, show the Play remediation dialog the API
 * named (or GET_INTEGRITY when a token was required but the device could not
 * produce one and Play says a dialog can fix it). Resolves whether a dialog
 * was actually shown. Never throws.
 */
export async function maybeShowPlayIntegrityRemediation(
  error: unknown,
  integrity: Pick<PlayIntegrityHeaders, "handle" | "remediable"> | undefined,
  deps: PlayIntegrityDeps = {},
): Promise<boolean> {
  try {
    const handle = integrity?.handle;
    if (!handle || !isPlayIntegrityRefusal(error)) {
      return false;
    }

    let typeCode: number | undefined;
    if (error.code === "PLAY_INTEGRITY_FAILED") {
      typeCode = error.remediation
        ? REMEDIATION_TYPE_CODES.get(error.remediation)
        : undefined;
    } else if (integrity.remediable === true) {
      typeCode = GET_INTEGRITY_TYPE_CODE;
    }
    if (typeCode === undefined) {
      return false;
    }

    const resolved = resolveDeps(deps);
    if (isDappStoreUpdateChannel(resolved.updateChannel)) {
      return false;
    }
    const bridge = loadAndroidBridge(resolved.platformOS, resolved.loadNativeModule);
    if (!bridge) {
      return false;
    }
    const outcome = await settleWithin(
      bridge.showDialog(handle, typeCode),
      resolved.dialogTimeoutMs,
    );
    return typeof outcome === "number" && DIALOG_SHOWN_CODES.has(outcome);
  } catch {
    return false;
  }
}

/**
 * Code-based member copy for a Play Integrity refusal (English; the call site
 * passes it through `tc()`), or null so the caller keeps its own fallback.
 */
export function playIntegrityErrorCopy(error: unknown): string | null {
  if (isPlayIntegrityRefusal(error)) {
    return playIntegrityErrorMessages.deviceNotVerified;
  }
  if (
    error instanceof ApiError &&
    error.status === 503 &&
    error.code === "PLAY_INTEGRITY_UNAVAILABLE"
  ) {
    return playIntegrityErrorMessages.verificationUnavailable;
  }
  return null;
}
