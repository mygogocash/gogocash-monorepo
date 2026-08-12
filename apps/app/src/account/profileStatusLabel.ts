import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { webProfileHeroCard } from "@mobile/design/webDesignParity";
import { isGoGoPassSubscriber } from "@mobile/lib/membershipTier";

/**
 * Label for the profile hero's status pill.
 *
 * Owner call 2026-08-12: a paid member sees ONLY the product name — the pill
 * swaps "GoGoCash User" out, it never appends. Pro keeps its own label so the
 * higher tier stays visible. Gated on the same rollout flag as GoGoPassBadge
 * and GoGoPassAvatar: a hidden build must not leak GoGoPass anywhere.
 */
export function resolveProfileStatusLabel(tier?: string | null): string {
  if (!isGoGoPassEnabled() || !isGoGoPassSubscriber(tier)) {
    return webProfileHeroCard.statusLabel;
  }
  return tier === "gogopass-pro"
    ? webProfileHeroCard.gogoPassProLabel
    : webProfileHeroCard.gogoPassLabel;
}
