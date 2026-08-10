/**
 * Web-side adapter over the shared banner slot status derivation.
 *
 * The rules for "does this slot count as live" moved to
 * `@gogocash/contracts` (banner-slot-status.ts) so the native admin cannot
 * fork them. This file keeps the web-facing API identical — status plus a
 * Tailwind badge class — because contracts carries no styling.
 */

import {
  type BannerSlotScheduleInput,
  type BannerSlotSource,
  type BannerSlotUiStatus,
  getBannerSlotRowFields as getSharedBannerSlotRowFields,
  getBannerSlotUiStatus,
  listInactiveBannerSlots as listSharedInactiveBannerSlots,
} from "@gogocash/contracts";

import type { BannerData } from "@/types/banner";
import { STATUS_BADGE_BASE } from "@/lib/statusBadge";

export type {
  BannerSlotScheduleInput,
  BannerSlotUiStatus,
  InactiveBannerSlotReason,
} from "@gogocash/contracts";

const BADGE_CLASS: Record<BannerSlotUiStatus, string> = {
  Empty: `${STATUS_BADGE_BASE} bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300`,
  "Needs image": `${STATUS_BADGE_BASE} bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200`,
  Disabled: `${STATUS_BADGE_BASE} bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200`,
  Scheduled: `${STATUS_BADGE_BASE} bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200`,
  Ended: `${STATUS_BADGE_BASE} bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300`,
  Active: `${STATUS_BADGE_BASE} bg-emerald-100 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200`,
};

export function getBannerSlotStatus(input: BannerSlotScheduleInput): {
  status: BannerSlotUiStatus;
  badgeClass: string;
} {
  const status = getBannerSlotUiStatus(input);
  return { status, badgeClass: BADGE_CLASS[status] };
}

/** Complete, visible status for a banner-table row. */
export function getBannerTableStatusCell(input: BannerSlotScheduleInput): {
  label: BannerSlotUiStatus;
  badgeClass: string;
} {
  const full = getBannerSlotStatus(input);
  return { label: full.status, badgeClass: full.badgeClass };
}

/** Image id, link, and whether the slot counts as “filled” for schedule/status rules. */
export function getBannerSlotRowFields(
  bannerData: BannerData | undefined,
  slot: number,
) {
  return getSharedBannerSlotRowFields(
    bannerData as BannerSlotSource | undefined,
    slot,
  );
}

/** Slots that are not live or scheduled — repeated on Popup status for review. */
export function listInactiveBannerSlots(
  bannerData: BannerData | undefined,
  now?: Date,
) {
  return listSharedInactiveBannerSlots(
    bannerData as BannerSlotSource | undefined,
    now,
  );
}
