import { useRouter } from "expo-router";

import type { RatingRowHref, RatingViewModel } from "@mobile/rating/mapRatingToViewModel";

import { ScoreGuide } from "./ScoreGuide";

/** Look B on the real /credit-score page: today's rating data and today's destinations. */
export function ScoreGuideRoute({ onRetry, status, view }: { onRetry: () => void; status: "idle" | "loading" | "error" | "ready"; view: RatingViewModel }) {
  const router = useRouter();
  return (
    <ScoreGuide
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace("/profile" as never);
      }}
      onGo={(href: RatingRowHref) => router.push(href as never)}
      onInvite={() => router.push("/referral" as never)}
      onRetry={onRetry}
      status={status}
      view={view}
    />
  );
}
