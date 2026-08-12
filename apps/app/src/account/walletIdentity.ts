import {
  resolveProfileDisplayName,
  resolveProfileLastUpdated,
  resolveProfileMaskedId,
} from "@mobile/account/profileIdentity";
import { mapUserProfileToWalletSummary } from "@mobile/api/profileMapper";
import { isUserProfileResponse } from "@mobile/api/profileTypes";
import type { WalletMetricView } from "@mobile/api/walletMapper";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import type { MobileSession } from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";
import {
  webProfileWalletSummary,
  webWalletCashbackSummary,
} from "@mobile/design/webDesignParity";
import { readMembershipTier } from "@mobile/lib/membershipTier";

export type WalletIdentity = {
  avatarUrl: string | null;
  lastUpdated: string | null;
  maskedId: string;
  tier: string;
  userId: string;
  username: string;
};

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function resolveWalletIdentity({
  profile,
  session,
}: {
  profile: unknown;
  session: MobileSession | null;
}): WalletIdentity {
  const accountDataSource = getMobileEnv().accountDataSource;
  const sessionUserId = readString(session?._id);
  const fallback = {
    ...webProfileWalletSummary,
    lastUpdated: resolveProfileLastUpdated(),
    maskedId: resolveProfileMaskedId(session),
    tier: readMembershipTier(session?.membership_tier) ?? "",
    userId:
      sessionUserId ??
      (accountDataSource === "fixtures" ? webProfileWalletSummary.userId : ""),
    username: resolveProfileDisplayName(session),
  };
  const summary = isUserProfileResponse(profile)
    ? mapUserProfileToWalletSummary(profile, fallback)
    : fallback;
  const profileAvatarUrl = isUserProfileResponse(profile)
    ? readString(profile.avatar_url)
    : null;

  return {
    avatarUrl: readString(session?.avatar_url) ?? profileAvatarUrl,
    lastUpdated: summary.lastUpdated,
    maskedId: summary.maskedId,
    tier: summary.tier,
    userId: summary.userId,
    username: summary.username,
  };
}

export function resolveWalletHeroMoney(
  accountDataSource: AccountDataSource,
  liveMetrics: readonly WalletMetricView[] | null,
): { amount: string; currency: string } {
  const metrics =
    liveMetrics ??
    (accountDataSource === "fixtures" ? webWalletCashbackSummary.metrics : []);
  // #1419 — the shared hero says "Total Cashback Available", so its number is
  // the API's actionable netAmountTHB. The old `primary` presentation flag sat
  // on lifetime earnings and made /wallet disagree with /profile whenever a
  // member had withdrawn before. Fail closed if this semantic row is missing;
  // substituting the first/primary metric would put different money under the
  // same label again.
  const withdrawableMetric = metrics.find(
    (metric) => metric.metricId === "gogocashWithdrawable",
  );

  return {
    amount: withdrawableMetric?.amount ?? "—",
    currency: withdrawableMetric?.currency ?? "THB",
  };
}
