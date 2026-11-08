/**
 * Flash sale redesign (#4240 / tab 51): board status words, frame filters,
 * guide date lines, and draft helpers wrapping the classic editor model.
 */

import type {
  FlashSaleAdminCampaign,
  FlashSaleAppearance,
} from "@gogocash/contracts";
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
} from "@gogocash/contracts";

import {
  draftFromCampaign,
  emptyFlashSaleDraft,
  flashSaleAdminStatus,
  flashSaleDraftProblems,
  flashSaleDraftToInput,
  flashSaleMarketClock,
  isoInstantToWallClock,
  sortFlashSaleCampaigns,
  type FlashSaleAdminStatus,
  type FlashSaleDraft,
  type FlashSaleDraftItem,
  type FlashSaleMarketClock,
} from "@/components/flash-sale/flashSaleEditorModel";

import { EMPTY_VALUE } from "../format";
import type { ChartColor } from "../ui/SummaryFrames";
import type { StatusName, StatusTone } from "../ui/statusTones";

export {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  draftFromCampaign,
  emptyFlashSaleDraft,
  flashSaleDraftProblems,
  flashSaleDraftToInput,
  flashSaleMarketClock,
  sortFlashSaleCampaigns,
};
export type {
  FlashSaleAdminCampaign,
  FlashSaleAppearance,
  FlashSaleDraft,
  FlashSaleDraftItem,
  FlashSaleMarketClock,
};

/** Board words for the list (1A). */
export type FlashSaleStatusWord = "Live" | "Starts later" | "Ended" | "Off";

export type FlashSaleFrameKey = "live" | "starts-later" | "ended";

const STATUS_WORDS: Record<FlashSaleAdminStatus, FlashSaleStatusWord> = {
  live: "Live",
  scheduled: "Starts later",
  ended: "Ended",
  disabled: "Off",
};

const FRAME_FOR_STATUS: Partial<
  Record<FlashSaleAdminStatus, FlashSaleFrameKey>
> = {
  live: "live",
  scheduled: "starts-later",
  ended: "ended",
};

export function flashSaleStatusWord(
  campaign: Pick<FlashSaleAdminCampaign, "enabled" | "startsAt" | "endsAt">,
  nowMs: number,
): FlashSaleStatusWord {
  return STATUS_WORDS[flashSaleAdminStatus(campaign, nowMs)];
}

/** Named kit pill when possible; Off is free-text (board word). */
export function flashSaleStatusPill(
  word: FlashSaleStatusWord,
): { status: StatusName } | { label: string; tone: StatusTone } {
  if (word === "Off") return { label: "Off", tone: "neutral" };
  return { status: word };
}

/** `dd/mm/yyyy · hh:mm` in the market zone. */
export function formatFlashSaleWhen(
  iso: string,
  clock: FlashSaleMarketClock,
): string {
  const wall = isoInstantToWallClock(iso, clock.offsetMinutes);
  if (!wall) return EMPTY_VALUE;
  const [year, month, day] = wall.date.split("-");
  if (!year || !month || !day) return EMPTY_VALUE;
  return `${day}/${month}/${year} · ${wall.time}`;
}

/**
 * A sale's card heading below 768px (#5707): its title and its start in the
 * market zone, so two sales with one title read apart and a sale with no
 * title is never an empty heading. It also names the card's action group.
 */
export function flashSaleCardTitle(
  campaign: Pick<FlashSaleAdminCampaign, "title" | "startsAt">,
  clock: FlashSaleMarketClock,
): string {
  const title = campaign.title?.trim() || "with no title";
  return `Flash sale ${title}, starts ${formatFlashSaleWhen(campaign.startsAt, clock)}`;
}

export function flashSaleFrameCounts(
  campaigns: readonly FlashSaleAdminCampaign[],
  nowMs: number,
): Record<FlashSaleFrameKey, number> {
  const counts: Record<FlashSaleFrameKey, number> = {
    live: 0,
    "starts-later": 0,
    ended: 0,
  };
  for (const campaign of campaigns) {
    const key = FRAME_FOR_STATUS[flashSaleAdminStatus(campaign, nowMs)];
    if (key) counts[key] += 1;
  }
  return counts;
}

export function filterFlashSalesByFrame(
  campaigns: readonly FlashSaleAdminCampaign[],
  frame: FlashSaleFrameKey | null,
  nowMs: number,
): FlashSaleAdminCampaign[] {
  if (!frame) return [...campaigns];
  return campaigns.filter(
    (campaign) =>
      FRAME_FOR_STATUS[flashSaleAdminStatus(campaign, nowMs)] === frame,
  );
}

/** Foot line under a frame: end of the live one, start of the next, or —. */
export function flashSaleFrameFoot(
  key: FlashSaleFrameKey,
  campaigns: readonly FlashSaleAdminCampaign[],
  clock: FlashSaleMarketClock,
  nowMs: number,
): string {
  if (key === "live") {
    const live = campaigns.find(
      (row) => flashSaleAdminStatus(row, nowMs) === "live",
    );
    return live
      ? `Ends ${formatFlashSaleWhen(live.endsAt, clock)}`
      : EMPTY_VALUE;
  }
  if (key === "starts-later") {
    const next = sortFlashSaleCampaigns(campaigns, nowMs).find(
      (row) => flashSaleAdminStatus(row, nowMs) === "scheduled",
    );
    return next
      ? `Starts ${formatFlashSaleWhen(next.startsAt, clock)}`
      : EMPTY_VALUE;
  }
  return EMPTY_VALUE;
}

export const FLASH_SALE_FRAME_META: ReadonlyArray<{
  key: FlashSaleFrameKey;
  label: string;
  color: ChartColor;
  unitOne: string;
  unitMany: string;
}> = [
  {
    key: "live",
    label: "Live now",
    color: "green",
    unitOne: "sale",
    unitMany: "sales",
  },
  {
    key: "starts-later",
    label: "Starts later",
    color: "blue",
    unitOne: "sale",
    unitMany: "sales",
  },
  {
    key: "ended",
    label: "Ended",
    color: "grey",
    unitOne: "sale",
    unitMany: "sales",
  },
];

export const LOOK_OPTIONS: ReadonlyArray<{
  value: "coral" | "green" | "blue" | "custom";
  label: string;
}> = [
  { value: "coral", label: "Current coral" },
  { value: "green", label: "GoGoCash green" },
  { value: "blue", label: "Blue" },
  { value: "custom", label: "Custom" },
];

export function lookValueFromAppearance(
  appearance: FlashSaleAppearance | null | undefined,
): "coral" | "green" | "blue" | "custom" {
  if (!appearance || appearance.preset === "coral") return "coral";
  if (appearance.preset === "green") return "green";
  if (appearance.preset === "blue") return "blue";
  return "custom";
}

export function appearanceFromLook(
  look: "coral" | "green" | "blue" | "custom",
): FlashSaleAppearance {
  if (look === "custom") {
    return {
      preset: "custom",
      light: {
        background: "#FF6B4A",
        text: "#FFFFFF",
        accent: "#FFFFFF",
      },
      dark: {
        background: "#FF6B4A",
        text: "#FFFFFF",
        accent: "#FFFFFF",
      },
    };
  }
  return { preset: look };
}

export function couponsInCampaign(campaign: FlashSaleAdminCampaign): number {
  return campaign.items.length;
}

/** Overlap copy used in board 1D fixtures (matches API shape). */
export const OVERLAP_MESSAGE_SAMPLE =
  'This window overlaps "Weekend flash" (2026-10-28T10:00:00+07:00 to 2026-10-29T10:00:00+07:00) in TH. Only one Flash Sale can be enabled at a time in a market: change the dates or disable one.';

export const LIVE_EDIT_WARNING =
  "This sale is live. Members see your changes as soon as you save.";

export const REAL_VALUE_NOTICE =
  "Members see each item's real value and a real countdown — no boosted rates or invented prices.";
