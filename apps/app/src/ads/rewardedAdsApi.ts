import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";

export const REWARDED_ADS_PERMIT_PATH = "/ads/rewarded/permit";
export const REWARDED_ADS_STATUS_PATH = "/ads/rewarded/status";
export const REWARDED_ADS_DAILY_BONUS_PLACEMENT = "daily_bonus";

export type RewardedAdsPermitRequest = {
  placementId: string;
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
  return {
    remainingToday: value.remainingToday,
    lastGrantAt,
    dailyCap: value.dailyCap,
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
