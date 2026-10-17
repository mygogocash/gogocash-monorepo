/**
 * Sample content for the local design mix (owner, 2026-10-07: "customer app
 * first, then admin"). While the preview runs on sample accounts, the mixed-in
 * Home pieces show this content instead of reading the server; the admin step
 * replaces it with real content. Dev builds only, like the mix itself.
 */
import type { FloatingWidget } from "@gogocash/contracts";

import lineOfficialFabImage from "../../assets/nav/line-official-fab.png";
import { getMobileEnv } from "@mobile/config/env";
import { webLineOfficialFab } from "@mobile/design/webDesignParity";
import {
  parseDailyCheckinSchedulePreview,
  parseDailyCheckinStatus,
} from "@mobile/rewards/dailyCheckin/dailyCheckinModel";
import { parseFlashSaleCurrentResponse, type FlashSaleSnapshot } from "@mobile/screens/home/flashSale/flashSaleModel";

import { isDesignMixOn, type DesignMixPiece } from "./designMix";

const MINUTE_MS = 60_000;
const BANGKOK_OFFSET_MS = 7 * 60 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Sample Daily Rewards points, Day 1 to Day 7, until the owner sets them. */
export const DESIGN_MIX_SAMPLE_DAILY_POINTS = [5, 10, 15, 20, 25, 35, 50] as const;
const SAMPLE_DAILY_POINT_CAP = 50;
/** The sample member is on Day 3, not yet claimed today. */
const SAMPLE_CURRENT_DAY = 3;

/** The piece is mixed in and there is no real server data to show. */
export function isDesignMixSampleOn(piece: DesignMixPiece): boolean {
  return isDesignMixOn(piece) && getMobileEnv().accountDataSource !== "backend";
}

/** A live sale ending in 1h 22m, read through the same gate as the server's. */
export function designMixSampleFlashSale(nowMs: number): FlashSaleSnapshot | null {
  const response = parseFlashSaleCurrentResponse({
    status: "live",
    serverNow: new Date(nowMs).toISOString(),
    campaign: {
      id: "design-mix-sample",
      title: "Flash Sale",
      subtitle: "ลดสูงสุด 50% ที่แบรนด์พาร์ทเนอร์",
      startsAt: new Date(nowMs - 60 * MINUTE_MS).toISOString(),
      endsAt: new Date(nowMs + 82 * MINUTE_MS).toISOString(),
      items: [
        {
          kind: "coupon",
          id: "design-mix-sample-coupon",
          brandId: "design-mix-sample-brand",
          brandName: "Shopee",
          logoUrl: null,
          imageUrl: null,
          title: "ลด ฿100",
          value: { type: "cash", amountMinor: 10_000, currency: "THB" },
        },
      ],
    },
  });
  return response ? { response, receivedAtMs: nowMs } : null;
}

/** The signed-out preview of the 7 days (points only: the coupon stays off). */
export function designMixSampleDailySchedule() {
  return parseDailyCheckinSchedulePreview({
    daily_point_cap: SAMPLE_DAILY_POINT_CAP,
    days: DESIGN_MIX_SAMPLE_DAILY_POINTS.map((points, index) => ({
      day: index + 1,
      points,
      reward: "points",
    })),
  });
}

/** A signed-in member on Day 3 with today's points still to claim. */
export function designMixSampleDailyStatus(nowMs: number) {
  const bangkokDayStartMs = Math.floor((nowMs + BANGKOK_OFFSET_MS) / DAY_MS) * DAY_MS;
  return parseDailyCheckinStatus({
    day_key: new Date(bangkokDayStartMs).toISOString().slice(0, 10),
    timezone: "Asia/Bangkok",
    next_reset_at: new Date(bangkokDayStartMs + DAY_MS - BANGKOK_OFFSET_MS).toISOString(),
    daily_point_cap: SAMPLE_DAILY_POINT_CAP,
    schedule_version: "design-mix-sample",
    cycle: {
      current_day: SAMPLE_CURRENT_DAY,
      claimed_today: false,
      streak_length: SAMPLE_CURRENT_DAY - 1,
      days: DESIGN_MIX_SAMPLE_DAILY_POINTS.map((points, index) => {
        const day = index + 1;
        return {
          day,
          points,
          reward: "points",
          state: day < SAMPLE_CURRENT_DAY ? "claimed" : day === SAMPLE_CURRENT_DAY ? "today" : "upcoming",
        };
      }),
    },
    boost: { available: false, points: 15, claimed: false },
    coupon: { status: "none", eligible: false },
  });
}

/**
 * Owner, 2026-10-07: "Floating widget = Line OA". The LINE button Home already
 * uses on desktop, as the floating bubble; the admin sets the real one later.
 */
export function designMixSampleFloatingWidget(nowMs: number): FloatingWidget | null {
  // The web bundler hands a bundled image over as its URL (questMedia.ts).
  const asset: unknown = lineOfficialFabImage;
  const imageUrl =
    typeof asset === "string"
      ? asset
      : typeof (asset as { uri?: unknown } | null)?.uri === "string"
        ? (asset as { uri: string }).uri
        : null;
  if (!imageUrl) return null;
  return {
    id: "design-mix-line-oa",
    label: webLineOfficialFab.label,
    imageUrl,
    animatedImageUrl: null,
    motion: "bob",
    link: { kind: "external", url: webLineOfficialFab.href },
    endsAt: new Date(nowMs + 365 * DAY_MS).toISOString(),
  };
}
