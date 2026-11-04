import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";

export const REWARDED_ADS_PERMIT_PATH = "/ads/rewarded/permit";
export const REWARDED_ADS_STATUS_PATH = "/ads/rewarded/status";
export const REWARDED_ADS_DAILY_BONUS_PLACEMENT = "daily_bonus";
/** "Watch an ad to double it": the permit names the member's own grant. */
export const REWARDED_ADS_DOUBLE_REWARD_PLACEMENT = "double_reward";

/** Which of the member's own grants to double. Never whose, never an amount. */
export type RewardedAdsGrantRef =
  | { source: "daily_checkin" }
  | { source: "quest_task"; questId: string; taskKey: string };

export type RewardedAdsPermitRequest = {
  placementId: string;
  grant?: RewardedAdsGrantRef;
};

/** A grant the server says the member can double today, and what it pays. */
export type RewardedAdsDoubleOffer =
  | { source: "daily_checkin"; points: number }
  | { source: "quest_task"; questId: string; taskKey: string; points: number };

export type RewardedAdsDoubleStatus = {
  maxPoints: number;
  offers: RewardedAdsDoubleOffer[];
};

export type RewardedAdsPermitResponse = {
  permitId: string;
  remainingToday: number;
  expiresAt: string;
};

export type RewardedAdsStatusResponse = {
  remainingToday: number;
  lastGrantAt: string | null;
  dailyCap: number;
  /** Absent while the server's double is off (or its block is malformed). */
  double?: RewardedAdsDoubleStatus;
};

export type RewardedAdsBaseClient = {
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

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parsePermit(payload: unknown): RewardedAdsPermitResponse {
  if (!payload || typeof payload !== "object") {
    throw new Error("Rewarded-ads API returned an invalid permit.");
  }
  const value = payload as Partial<RewardedAdsPermitResponse>;
  if (
    !isNonEmptyString(value.permitId) ||
    !isNonEmptyString(value.expiresAt) ||
    typeof value.remainingToday !== "number" ||
    !Number.isFinite(value.remainingToday)
  ) {
    throw new Error("Rewarded-ads API returned an invalid permit.");
  }
  return {
    permitId: value.permitId,
    remainingToday: value.remainingToday,
    expiresAt: value.expiresAt,
  };
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseDoubleOffer(
  value: unknown,
  maxPoints: number,
): RewardedAdsDoubleOffer | null {
  if (!value || typeof value !== "object") return null;
  const offer = value as Record<string, unknown>;
  if (!isPositiveInteger(offer.points) || offer.points > maxPoints) return null;
  if (offer.source === "daily_checkin") {
    return { source: "daily_checkin", points: offer.points };
  }
  if (
    offer.source === "quest_task" &&
    isNonEmptyString(offer.questId) &&
    isNonEmptyString(offer.taskKey)
  ) {
    return {
      source: "quest_task",
      questId: offer.questId,
      taskKey: offer.taskKey,
      points: offer.points,
    };
  }
  return null;
}

/**
 * The optional `double` block. A malformed block reads as "no offers", never
 * as an error: the daily bonus must keep working whatever this says.
 */
function parseDouble(value: unknown): RewardedAdsDoubleStatus | undefined {
  if (!value || typeof value !== "object") return undefined;
  const block = value as Record<string, unknown>;
  if (!isPositiveInteger(block.maxPoints) || !Array.isArray(block.offers)) {
    return undefined;
  }
  const maxPoints = block.maxPoints;
  const offers = block.offers
    .map((offer) => parseDoubleOffer(offer, maxPoints))
    .filter((offer): offer is RewardedAdsDoubleOffer => offer !== null);
  return { maxPoints, offers };
}

function parseStatus(payload: unknown): RewardedAdsStatusResponse {
  if (!payload || typeof payload !== "object") {
    throw new Error("Rewarded-ads API returned an invalid status.");
  }
  const value = payload as Partial<RewardedAdsStatusResponse>;
  if (
    typeof value.remainingToday !== "number" ||
    !Number.isFinite(value.remainingToday) ||
    typeof value.dailyCap !== "number" ||
    !Number.isFinite(value.dailyCap)
  ) {
    throw new Error("Rewarded-ads API returned an invalid status.");
  }
  const lastGrantAt =
    value.lastGrantAt === null || value.lastGrantAt === undefined
      ? null
      : isNonEmptyString(value.lastGrantAt)
        ? value.lastGrantAt
        : null;
  if (value.lastGrantAt != null && lastGrantAt === null) {
    throw new Error("Rewarded-ads API returned an invalid status.");
  }
  const double = parseDouble((payload as { double?: unknown }).double);
  return {
    remainingToday: value.remainingToday,
    lastGrantAt,
    dailyCap: value.dailyCap,
    ...(double ? { double } : {}),
  };
}

export function createRewardedAdsApi(
  client: RewardedAdsBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  const requestOptions = expectedSessionIdentity
    ? { expectedSessionIdentity }
    : undefined;

  return {
    requestPermit(
      request: RewardedAdsPermitRequest,
    ): Promise<RewardedAdsPermitResponse> {
      const pending = requestOptions
        ? client.post<unknown>(
            REWARDED_ADS_PERMIT_PATH,
            request,
            undefined,
            requestOptions,
          )
        : client.post<unknown>(REWARDED_ADS_PERMIT_PATH, request);
      return pending.then(parsePermit);
    },

    getStatus(): Promise<RewardedAdsStatusResponse> {
      const pending = requestOptions
        ? client.get<unknown>(REWARDED_ADS_STATUS_PATH, requestOptions)
        : client.get<unknown>(REWARDED_ADS_STATUS_PATH);
      return pending.then(parseStatus);
    },
  };
}
