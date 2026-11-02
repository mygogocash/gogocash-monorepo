/**
 * Drawn-state fixtures for Flash sale (#4240): 1A–1F.
 */

import type { FlashSaleAdminCampaign } from "@gogocash/contracts";

import { OVERLAP_MESSAGE_SAMPLE } from "./flashSaleModel";

const base = {
  market: "TH",
  createdAt: "2026-10-20T03:00:00.000Z",
  updatedAt: "2026-10-27T09:00:00.000Z",
} as const;

/** Fixed "now" for board renders: 28 Oct 2026 12:00 Bangkok (+07). */
export const FIXTURE_NOW_MS = Date.parse("2026-10-28T12:00:00+07:00");

export const FIXTURE_LIVE: FlashSaleAdminCampaign = {
  ...base,
  id: "fs-live",
  title: "Lunch flash",
  subtitle: "Up to ฿100 off",
  startsAt: "2026-10-28T10:00:00+07:00",
  endsAt: "2026-10-28T22:00:00+07:00",
  enabled: true,
  appearance: { preset: "coral" },
  items: [
    { kind: "coupon", refId: "cp-1" },
    { kind: "coupon", refId: "cp-2" },
    { kind: "offer", refId: "o-shopee" },
  ],
};

export const FIXTURE_SCHEDULED: FlashSaleAdminCampaign = {
  ...base,
  id: "fs-later",
  title: "Weekend flash",
  subtitle: "Brands on the strip",
  startsAt: "2026-10-29T10:00:00+07:00",
  endsAt: "2026-10-30T10:00:00+07:00",
  enabled: true,
  appearance: { preset: "green" },
  items: [
    { kind: "coupon", refId: "cp-3" },
    { kind: "offer", refId: "o-lazada" },
  ],
};

export const FIXTURE_ENDED: FlashSaleAdminCampaign = {
  ...base,
  id: "fs-ended",
  title: "Morning flash",
  subtitle: null,
  startsAt: "2026-10-27T08:00:00+07:00",
  endsAt: "2026-10-27T20:00:00+07:00",
  enabled: true,
  appearance: { preset: "blue" },
  items: [{ kind: "coupon", refId: "cp-4" }],
};

export const FIXTURE_OFF: FlashSaleAdminCampaign = {
  ...base,
  id: "fs-off",
  title: "Draft strip",
  subtitle: "Not on yet",
  startsAt: "2026-11-01T10:00:00+07:00",
  endsAt: "2026-11-02T10:00:00+07:00",
  enabled: false,
  appearance: { preset: "coral" },
  items: [{ kind: "coupon", refId: "cp-5" }],
};

export const FIXTURE_LIST_1A: FlashSaleAdminCampaign[] = [
  FIXTURE_LIVE,
  FIXTURE_SCHEDULED,
  FIXTURE_ENDED,
  FIXTURE_OFF,
];

export const FIXTURE_COULD_NOT_SAVE = OVERLAP_MESSAGE_SAMPLE;

export const FIXTURE_PICKER_COUPONS = [
  {
    kind: "coupon" as const,
    refId: "cp-1",
    label: "SAVE100 · ฿100 off",
  },
  {
    kind: "coupon" as const,
    refId: "cp-new",
    label: "NEW50 · ฿50 off",
  },
];
