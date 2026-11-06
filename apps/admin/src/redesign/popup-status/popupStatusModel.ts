/**
 * Pop-up status redesign (#4244 / tab 55): one Not showing list for pop-ups
 * and banners, with board status words, and today's Active pop-up for the
 * phone. Starts later counts (do not use listInactiveBannerSlots alone).
 */

import {
  getAppOpenPopupUiStatus,
  getBannerSlotUiStatus,
  normalizeAppOpenPopupPlatforms,
  type AppOpenPopup,
  type BannerSlotUiStatus,
} from "@gogocash/contracts";

import {
  BANNER_ADMIN_SURFACE_ORDER,
  BANNER_ADMIN_SURFACES,
  type BannerAdminSurface,
} from "@/lib/bannerAdminSurfaces";
import { getBannerSlotRowFields } from "@/lib/bannerSlotStatus";
import type { BannerData } from "@/types/banner";

import { EMPTY_VALUE } from "../format";
import { homeBannerOpensLabel } from "../home-banner/homeBannerModel";
import { pageBannerOpensLabel } from "../page-banners/pageBannersModel";
import { popupStatusLabel } from "../popups/popupModel";
import type { StatusTone } from "../ui/statusTones";

/** Board words for places that are not showing today. */
export type NotShowingReason =
  "Starts later" | "Needs a picture" | "Switched off" | "Ended" | "Empty slot";

export type FixAction = "Add a picture" | "Add a banner" | "Edit";

export type NotShowingRow = {
  key: string;
  /** Place name: "Pop-up 2", "Top carousel slide No. 1". */
  placeLabel: string;
  /** Which admin page owns it: "Modal pop-ups", "Home page banner", … */
  pageLabel: string;
  reason: NotShowingReason;
  reasonTone: StatusTone;
  opensLabel: string;
  fixLabel: FixAction;
  fixHref: string;
};

export type TodayPopup = {
  label: string;
  imageDesktop: string;
  imageMobile: string;
  opensLabel: string;
};

export type PopupStatusSnapshot = {
  notShowing: NotShowingRow[];
  todayPopup: TodayPopup | null;
};

const REASON_TONES: Record<NotShowingReason, StatusTone> = {
  "Starts later": "info",
  "Needs a picture": "warning",
  "Switched off": "neutral",
  Ended: "returned",
  "Empty slot": "neutral",
};

const BANNER_REASON: Record<
  Exclude<BannerSlotUiStatus, "Active">,
  NotShowingReason
> = {
  Scheduled: "Starts later",
  "Needs image": "Needs a picture",
  Disabled: "Switched off",
  Ended: "Ended",
  Empty: "Empty slot",
};

function fixForReason(reason: NotShowingReason): FixAction {
  switch (reason) {
    case "Empty slot":
      return "Add a banner";
    case "Needs a picture":
      return "Add a picture";
    case "Starts later":
    case "Switched off":
    case "Ended":
      return "Edit";
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

function withMarket(href: string, market: string): string {
  if (!market || market === "TH") return href;
  const joiner = href.includes("?") ? "&" : "?";
  return `${href}${joiner}market=${encodeURIComponent(market)}`;
}

function popupOpensLabel(link: string): string {
  const trimmed = link.trim();
  return trimmed || EMPTY_VALUE;
}

/**
 * Map a pop-up UI status that is not Showing onto a Not showing reason.
 * Active is excluded by the caller.
 */
export function popupNotShowingReason(
  status: Exclude<ReturnType<typeof getAppOpenPopupUiStatus>, "Active">,
): NotShowingReason {
  const label = popupStatusLabel(status);
  // Board uses Switched off (not Off) on this page; popupStatusLabel already
  // maps Disabled → Switched off and Needs image → Needs a picture.
  if (label === "Showing") {
    // Unreachable for non-Active; keep the exhaustiveness path safe.
    return "Switched off";
  }
  return label;
}

export function bannerNotShowingReason(
  status: Exclude<BannerSlotUiStatus, "Active">,
): NotShowingReason {
  return BANNER_REASON[status];
}

function reasonTone(reason: NotShowingReason): StatusTone {
  return REASON_TONES[reason];
}

function notShowingFromPopup(
  popup: AppOpenPopup,
  index: number,
  now: Date,
  timezone: string,
  market: string,
): NotShowingRow | null {
  const status = getAppOpenPopupUiStatus(popup, now, timezone);
  if (status === "Active") return null;
  const reason = popupNotShowingReason(status);
  return {
    key: `popup:${popup.id || index + 1}`,
    placeLabel: `Pop-up ${popup.order || index + 1}`,
    pageLabel: "Modal pop-ups",
    reason,
    reasonTone: reasonTone(reason),
    opensLabel: popupOpensLabel(popup.link),
    fixLabel: fixForReason(reason),
    fixHref: withMarket("/banner/modal-popups", market),
  };
}

function notShowingFromBannerSurface(
  surface: BannerAdminSurface,
  data: BannerData | undefined,
  now: Date,
): NotShowingRow[] {
  const pageLabel =
    surface.kind === "home" ? "Home page banner" : surface.label;
  const rows: NotShowingRow[] = [];
  for (const descriptor of surface.slots) {
    const fields = getBannerSlotRowFields(data, descriptor.slot);
    const status = getBannerSlotUiStatus({
      hasSlotContent: fields.hasSlotContent,
      hasImage: fields.hasImage,
      enabled: fields.enabled,
      start_date: fields.startDate,
      end_date: fields.endDate,
      now,
    });
    if (status === "Active") continue;
    const reason = bannerNotShowingReason(status);
    const linkKindRaw = data?.[`link_kind_${descriptor.slot}`];
    const linkKind = linkKindRaw === "app" ? "app" : "external";
    const opensLabel =
      surface.kind === "home"
        ? homeBannerOpensLabel(fields.link, linkKind)
        : pageBannerOpensLabel(fields.link, linkKind);
    rows.push({
      key: `banner:${surface.id}:${descriptor.slot}`,
      placeLabel: descriptor.label,
      pageLabel,
      reason,
      reasonTone: reasonTone(reason),
      opensLabel,
      fixLabel: fixForReason(reason),
      // Surfaces already carry market on editHref when needed.
      fixHref: surface.editHref,
    });
  }
  return rows;
}

/** #5117 — the phone previews the app, so only iOS or Android pop-ups count. */
function showsInApp(popup: AppOpenPopup): boolean {
  return normalizeAppOpenPopupPlatforms(popup.platforms).some(
    (platform) => platform === "ios" || platform === "android",
  );
}

function todayFromPopups(
  popups: readonly AppOpenPopup[],
  now: Date,
  timezone: string,
): TodayPopup | null {
  const active = popups.find(
    (popup) =>
      showsInApp(popup) &&
      getAppOpenPopupUiStatus(popup, now, timezone) === "Active",
  );
  if (!active) return null;
  return {
    label: `Pop-up ${active.order}`,
    imageDesktop: active.imageDesktop,
    imageMobile: active.imageMobile,
    opensLabel: popupOpensLabel(active.link),
  };
}

export type BannerSurfaceLoad = {
  surface: BannerAdminSurface;
  data: BannerData | undefined;
};

/**
 * Build the Not showing list (pop-ups first, then banner surfaces in admin
 * order) and today's Active pop-up for the phone.
 */
export function buildPopupStatusSnapshot(input: {
  popups: readonly AppOpenPopup[];
  banners: readonly BannerSurfaceLoad[];
  now?: Date;
  timezone: string;
  market: string;
}): PopupStatusSnapshot {
  const now = input.now ?? new Date();
  const notShowing: NotShowingRow[] = [];

  input.popups.forEach((popup, index) => {
    const row = notShowingFromPopup(
      popup,
      index,
      now,
      input.timezone,
      input.market,
    );
    if (row) notShowing.push(row);
  });

  for (const { surface, data } of input.banners) {
    notShowing.push(...notShowingFromBannerSurface(surface, data, now));
  }

  return {
    notShowing,
    todayPopup: todayFromPopups(input.popups, now, input.timezone),
  };
}

/** Surfaces this page reviews, in board order (home then each page). */
export function popupStatusBannerSurfaces(
  market: string,
): BannerAdminSurface[] {
  return BANNER_ADMIN_SURFACE_ORDER.map((id) => {
    const base = BANNER_ADMIN_SURFACES[id];
    if (id === "home") {
      const qs =
        market && market !== "TH"
          ? `?market=${encodeURIComponent(market)}`
          : "";
      return {
        ...base,
        queryKey: ["getBannerHome", market || "TH"],
        fetchPath: `/admin/banner-home${qs}`,
        editHref:
          market && market !== "TH"
            ? `/banner?market=${encodeURIComponent(market)}`
            : "/banner",
      };
    }
    if (base.kind === "specific-page") {
      const edit = new URLSearchParams();
      edit.set("target", id);
      if (market && market !== "TH") edit.set("market", market);
      const qs =
        market && market !== "TH"
          ? `?market=${encodeURIComponent(market)}`
          : "";
      return {
        ...base,
        queryKey: ["banner", "specific-page", id, market || "TH"],
        fetchPath: `/admin/banner-specific-page/${id}${qs}`,
        editHref: `/banner/all-brand-page?${edit.toString()}`,
      };
    }
    return base;
  });
}
