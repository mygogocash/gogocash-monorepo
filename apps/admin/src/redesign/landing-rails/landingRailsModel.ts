/**
 * Landing rails redesign model (#4219). One ordered brand list in the UI;
 * save writes the same order to brandsDesktop and brandsMobile (#4216 dual-write).
 */

import type {
  LandingRailAdmin,
  Offer,
  SaveLandingRailPayload,
  SaveLandingRailsPayload,
} from "@/types/api";
import { getOfferDisplayName } from "@/lib/offerDisplay";

const DEFAULT_CARD_VARIANT = "brandLogoBadge";

export const CARD_VARIANT_OPTIONS = [
  { value: "brandLogoBadge", label: "Brand logo badge" },
] as const;

export type RailDraft = {
  /** Stable client key (railId for existing; generated for new). */
  key: string;
  railId: string;
  title: string;
  emoji: string;
  link: string;
  cardVariant: string;
  enabled: boolean;
  /** One order for phone and computer. */
  brandIds: string[];
};

export type RailListRow = {
  key: string;
  id: string;
  label: string;
  seeAll: string;
  brandIds: string[];
  brandCount: number;
  enabled: boolean;
};

export function memberFacingTitle(rail: {
  title: string;
  emoji: string;
}): string {
  const title = rail.title.trim();
  const emoji = rail.emoji.trim();
  if (emoji && title) return `${emoji} ${title}`;
  return title || emoji || "Untitled rail";
}

export function seeAllCaption(link: string): string {
  const trimmed = link.trim();
  if (!trimmed) return "No See all link yet";
  return `See all → ${trimmed}`;
}

export function railFromServer(rail: LandingRailAdmin): RailDraft {
  const desktop =
    rail.orderDesktop ?? rail.brandsDesktop.map((entry) => entry.offerId);
  const mobile =
    rail.orderMobile ?? rail.brandsMobile.map((entry) => entry.offerId);
  // Prefer desktop; if empty, fall back to mobile so an old single-device set still shows.
  const brandIds = desktop.length > 0 ? [...desktop] : [...mobile];
  return {
    key: rail.railId,
    railId: rail.railId,
    title: rail.title ?? "",
    emoji: rail.emoji ?? "",
    link: rail.link ?? "",
    cardVariant: rail.cardVariant?.trim() || DEFAULT_CARD_VARIANT,
    enabled: rail.enabled !== false,
    brandIds,
  };
}

export function emptyRailDraft(position: number): RailDraft {
  const key = `new-${Date.now()}-${position}`;
  return {
    key,
    railId: `rail-${position + 1}`,
    title: "",
    emoji: "",
    link: "",
    cardVariant: DEFAULT_CARD_VARIANT,
    enabled: true,
    brandIds: [],
  };
}

export function toListRows(drafts: readonly RailDraft[]): RailListRow[] {
  return drafts.map((rail) => ({
    key: rail.key,
    id: rail.key,
    label: memberFacingTitle(rail),
    seeAll: seeAllCaption(rail.link),
    brandIds: rail.brandIds,
    brandCount: rail.brandIds.length,
    enabled: rail.enabled,
  }));
}

export function draftsEqual(
  a: readonly RailDraft[],
  b: readonly RailDraft[],
): boolean {
  return (
    JSON.stringify(normalizeForCompare(a)) ===
    JSON.stringify(normalizeForCompare(b))
  );
}

function normalizeForCompare(rails: readonly RailDraft[]) {
  return rails.map((rail) => ({
    railId: rail.railId.trim().toLowerCase(),
    title: rail.title.trim(),
    emoji: rail.emoji.trim(),
    link: rail.link.trim(),
    cardVariant: rail.cardVariant.trim() || DEFAULT_CARD_VARIANT,
    enabled: rail.enabled,
    brandIds: rail.brandIds,
  }));
}

export function slugifyRailId(raw: string, fallback: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

export function toSavePayload(
  drafts: readonly RailDraft[],
): SaveLandingRailsPayload {
  const seen = new Set<string>();
  const rails: SaveLandingRailPayload[] = [];
  drafts.forEach((rail, index) => {
    const railId = slugifyRailId(
      rail.railId || rail.title,
      `rail-${index + 1}`,
    );
    if (!railId || seen.has(railId)) return;
    seen.add(railId);
    const brands = rail.brandIds
      .map((offerId) => offerId.trim())
      .filter(Boolean)
      .map((offerId) => ({ offerId, cashback: "" }));
    rails.push({
      railId,
      title: rail.title.trim(),
      emoji: rail.emoji.trim(),
      link: rail.link.trim(),
      cardVariant: rail.cardVariant.trim() || DEFAULT_CARD_VARIANT,
      position: index,
      enabled: rail.enabled,
      brandsDesktop: brands,
      brandsMobile: brands,
    });
  });
  return { rails };
}

export function brandLabel(
  offerId: string,
  offerById: Map<string, Offer>,
): string {
  const offer = offerById.get(offerId);
  return offer ? getOfferDisplayName(offer) : offerId;
}

export function railStatusLabel(enabled: boolean): "On" | "Off" {
  return enabled ? "On" : "Off";
}
