import {
  DAILY_CHECKIN_BOOST_PLACEMENT_ID,
  type DailyCheckinClaimResponse,
  type DailyCheckinScheduleResponse,
  type DailyCheckinStatusResponse,
} from "@gogocash/contracts";

import { RewardedAdError, type RewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient.types";
import { ApiError, type MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";

import {
  parseDailyCheckinClaim,
  parseDailyCheckinSchedulePreview,
  parseDailyCheckinStatus,
} from "./dailyCheckinModel";

/*
 * Daily Rewards API client (plan: docs/superpowers/plans/2026-09-27-v2-engagement.md).
 *
 * The member is always the session's (`req.user.sub` on the server); the claim
 * body is always `{}` and the only thing the client adds is a stable
 * `Idempotency-Key`. Every response goes through the strict parsers, so a
 * payload that breaks the contract rejects instead of rendering numbers.
 */
export const DAILY_CHECKIN_STATUS_PATH = "/rewards/daily-checkin";
export const DAILY_CHECKIN_SCHEDULE_PATH = "/rewards/daily-checkin/schedule";
export const DAILY_CHECKIN_CLAIM_PATH = "/rewards/daily-checkin/claim";

export type DailyCheckinBaseClient = {
  get<TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

export function createDailyCheckinApi(
  client: DailyCheckinBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  // Fail before sending if the stored account no longer owns this request.
  const guarded = expectedSessionIdentity ? { expectedSessionIdentity } : undefined;
  return {
    async getStatus(): Promise<DailyCheckinStatusResponse> {
      const payload = guarded
        ? await client.get<unknown>(DAILY_CHECKIN_STATUS_PATH, guarded)
        : await client.get<unknown>(DAILY_CHECKIN_STATUS_PATH);
      return parseDailyCheckinStatus(payload);
    },

    /** Public guest preview; carries no identity. */
    async getSchedule(): Promise<DailyCheckinScheduleResponse> {
      return parseDailyCheckinSchedulePreview(
        await client.get<unknown>(DAILY_CHECKIN_SCHEDULE_PATH),
      );
    },

    async claim(idempotencyKey: string): Promise<DailyCheckinClaimResponse> {
      const key = idempotencyKey.trim();
      if (!key) throw new Error("Daily Rewards claim requires an Idempotency-Key.");
      const headers = { "Idempotency-Key": key };
      const payload = guarded
        ? await client.post<unknown>(DAILY_CHECKIN_CLAIM_PATH, {}, headers, guarded)
        : await client.post<unknown>(DAILY_CHECKIN_CLAIM_PATH, {}, headers);
      return parseDailyCheckinClaim(payload);
    },
  };
}

/**
 * The server kill switch (`404 DAILY_CHECKIN_DISABLED`). A bare 404 from an API
 * that predates the route means the same thing: the card unmounts.
 */
export function isDailyCheckinDisabledError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** Transport failure: the device could not reach the API. */
export function isDailyCheckinOfflineError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NETWORK_ERROR";
}

/** Stale Terms (`428 TERMS_REACCEPTANCE_REQUIRED`): the Terms prompt is the remedy. */
export function isDailyCheckinTermsError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 428;
}

/**
 * `409 DAILY_CHECKIN_SUPERSEDED`: the request's Bangkok day is already behind
 * the member's ledger (a tap at 23:59:59 after the next day's claim landed).
 * Nothing was written; like a replay, the remedy is to re-read the status.
 */
export function isDailyCheckinSupersededError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === "DAILY_CHECKIN_SUPERSEDED"
  );
}

/** Boost permit refused: today unclaimed, or the boost already used. */
export function isDailyCheckinBoostUnavailableError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.code === "DAILY_CHECKIN_BOOST_UNAVAILABLE"
  );
}

export type DailyCheckinBoostResult = "granted" | "pending" | "dismissed" | "no_fill";

/**
 * Plays the optional post-claim boost ad (D4). The SSV callback is the only
 * mint; this never grants anything itself. Success is read from the server's
 * own `boost.claimed` after the ad, never from the ad SDK's callback, so a
 * rewarded ad whose mint has not landed yet is `pending`, not `granted`.
 */
export async function playDailyCheckinBoost(input: {
  readonly requestPermit: () => Promise<{ permitId: string }>;
  readonly client: RewardedAdPlatformClient;
  readonly userId: string;
  readonly adUnitId: string;
  readonly refetchStatus: () => Promise<DailyCheckinStatusResponse>;
}): Promise<{ result: DailyCheckinBoostResult; status: DailyCheckinStatusResponse | null }> {
  if (!input.client.supportsRewardedAd) {
    throw new RewardedAdError(
      "unsupported_platform",
      "Rewarded ads are unavailable on this platform.",
    );
  }
  const userId = input.userId.trim();
  const adUnitId = input.adUnitId.trim();
  if (!userId || !adUnitId) {
    throw new RewardedAdError(
      "not_configured",
      "Rewarded ads need a signed-in user and an ad unit.",
    );
  }
  const permit = await input.requestPermit();
  await input.client.configure({ adUnitId, nonPersonalised: true, userId });
  await input.client.load({ permitId: permit.permitId });
  const outcome = await input.client.show({
    expectedUserId: userId,
    placementId: DAILY_CHECKIN_BOOST_PLACEMENT_ID,
    permitId: permit.permitId,
  });

  let status: DailyCheckinStatusResponse | null = null;
  try {
    status = await input.refetchStatus();
  } catch {
    // The ad already played; a failed read must not turn it into an error.
    status = null;
  }
  if (status?.boost?.claimed === true) return { result: "granted", status };
  if (outcome.outcome === "rewarded") return { result: "pending", status };
  if (outcome.outcome === "no_fill") return { result: "no_fill", status };
  return { result: "dismissed", status };
}
