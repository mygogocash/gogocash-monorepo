import { GUIDE, GUIDE_PLATINUM_STOPS, type GuideStop } from "@mobile/design/guide/guideTokens";
import { RATING_SPEND_TARGET, RATING_TXN_TARGET, type RatingRowHref } from "@mobile/rating/mapRatingToViewModel";
import { ratingBenefitCopy } from "@mobile/rating/ratingBenefits";
import { RATING_SPEND_SUB_TEMPLATE, RATING_TXN_SUB_TEMPLATE } from "@mobile/rating/ratingCopy";
import type { UserRatingTier } from "@mobile/rating/types";

export type ScoreTierLook = { kind: "solid"; color: string } | { kind: "gradient"; stops: readonly GuideStop[] };

const SOLID_TIERS: Readonly<Record<string, string>> = { Bronze: GUIDE.bronze, Gold: GUIDE.gold, Silver: GUIDE.silver };

/** The guide's medal colours (Quest ranking); Platinum is a gradient (owner, 2026-10-16); an unknown level is Green. */
export function scoreTierLook(name: string): ScoreTierLook {
  if (name === "Platinum") return { kind: "gradient", stops: GUIDE_PLATINUM_STOPS };
  return { color: SOLID_TIERS[name] ?? GUIDE.green, kind: "solid" };
}

export function scoreTierIndex(tiers: readonly UserRatingTier[], name: string): number {
  return tiers.findIndex((tier) => tier.name === name);
}

/** The level a score sits in, by the ladder's own floors (the last floor it has reached). */
function levelOf(tiers: readonly UserRatingTier[], score: number): number {
  let index = 0;
  tiers.forEach((tier, at) => {
    if (score >= tier.min_score) index = at;
  });
  return index;
}

/**
 * How far along the step line, 0 at the first medal and 1 at the last: whole
 * steps for the levels passed, plus the share of the way to the next floor.
 */
export function scoreLadderFill(tiers: readonly UserRatingTier[], score: number): number {
  if (tiers.length < 2) return 0;
  const index = levelOf(tiers, score);
  if (index >= tiers.length - 1) return 1;
  const from = tiers[index].min_score;
  const to = tiers[index + 1].min_score;
  const share = to > from ? Math.min(1, Math.max(0, (score - from) / (to - from))) : 0;
  return (index + share) / (tiers.length - 1);
}

export type ScoreTierStatus = { kind: "current" } | { kind: "passed" } | { kind: "next" | "locked"; points: number };

/** A level's place for this member: theirs, behind them, the next one (points to go), or further (locked). */
export function scoreTierStatus(tiers: readonly UserRatingTier[], index: number, score: number): ScoreTierStatus {
  const mine = levelOf(tiers, score);
  if (index === mine) return { kind: "current" };
  if (index < mine) return { kind: "passed" };
  const points = Math.max(0, tiers[index].min_score - score);
  return index === mine + 1 ? { kind: "next", points } : { kind: "locked", points };
}

function knownKeys(keys: readonly string[]): string[] {
  return keys.filter((key) => ratingBenefitCopy(key) !== null);
}

/** Each level with only the perks it adds to the one before (the API stores them cumulatively). */
export function scorePerksByTier(tiers: readonly UserRatingTier[]): Array<{ tier: UserRatingTier; added: string[] }> {
  return tiers.map((tier, index) => {
    const before = new Set(index > 0 ? tiers[index - 1].benefit_keys : []);
    return { added: knownKeys(tier.benefit_keys).filter((key) => !before.has(key)), tier };
  });
}

/** Every perk at a level, the ones the member's own level lacks marked new. */
export function scoreSheetPerks(tiers: readonly UserRatingTier[], index: number, current: number): Array<{ key: string; isNew: boolean }> {
  const have = new Set(tiers[current]?.benefit_keys ?? []);
  return knownKeys(tiers[index].benefit_keys).map((key) => ({ isNew: index > current && !have.has(key), key }));
}

/** The to-do row's green button, by where it goes (English copy; the screen translates). */
export function scoreTodoAction(href: RatingRowHref): string {
  if (href === "/brand") return "Go shop";
  if (href === "/profile/verify-phone") return "Verify phone";
  return "Complete profile";
}

/** The spend and transaction rows' bar: this month's figure against the row's target, capped at full. */
export function scoreTodoProgress(row: { subLabelTemplate?: string; subLabelValue?: number }): number | null {
  if (row.subLabelValue === undefined) return null;
  const target =
    row.subLabelTemplate === RATING_SPEND_SUB_TEMPLATE ? RATING_SPEND_TARGET : row.subLabelTemplate === RATING_TXN_SUB_TEMPLATE ? RATING_TXN_TARGET : 0;
  if (target <= 0) return null;
  return Math.min(1, Math.max(0, row.subLabelValue / target));
}

const round = (value: number) => String(Number(value.toFixed(1)));

/** An arc of the gauge's half circle, 0 = left end, 1 = right end, drawn over the top. */
export function scoreArcPath(circle: { cx: number; cy: number; r: number }, from: number, to: number): string {
  const point = (share: number) => {
    const angle = Math.PI * (1 - share);
    return `${round(circle.cx + circle.r * Math.cos(angle))} ${round(circle.cy - circle.r * Math.sin(angle))}`;
  };
  return `M ${point(from)} A ${circle.r} ${circle.r} 0 0 1 ${point(to)}`;
}
