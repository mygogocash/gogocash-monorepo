import { useRouter } from "expo-router";

import { resolveProfileUserId } from "@mobile/account/profileIdentity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import type { RatingRowHref, RatingViewModel } from "@mobile/rating/mapRatingToViewModel";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { ScoreGuide } from "./ScoreGuide";

/** Look B on the real /credit-score page: today's rating data and today's destinations. */
export function ScoreGuideRoute({
  onRefresh,
  onRetry,
  status,
  view,
}: {
  /** Re-reads the rating; resolves when it is in (pull to refresh). */
  onRefresh?: () => Promise<unknown> | unknown;
  onRetry: () => void;
  status: "idle" | "loading" | "error" | "ready";
  view: RatingViewModel;
}) {
  const router = useRouter();
  const pull = usePullToRefresh(() => onRefresh?.());
  const accountId = resolveProfileUserId(useMobileSessionSnapshot());
  return (
    <ScoreGuide
      accountId={accountId}
      onBack={() => goBackOr(router, "/profile")}
      onGo={(href: RatingRowHref) => router.push(href as never)}
      onInvite={() => router.push("/referral" as never)}
      onRefresh={onRefresh ? pull.onRefresh : undefined}
      onRetry={onRetry}
      refreshing={pull.refreshing}
      status={status}
      view={view}
    />
  );
}
