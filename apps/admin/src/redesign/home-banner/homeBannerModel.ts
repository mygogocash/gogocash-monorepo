/**
 * Home page banner redesign (#4241 / tab 52): status words, slot rows, and
 * destination labels for the list and the slot editor. The five home slots
 * only — the legacy home-small surface is not shown.
 */

import {
  BANNER_APP_DESTINATION_OPTIONS,
  type BannerSlotUiStatus,
} from "@gogocash/contracts";

import {
  getBannerSlotRowFields,
  getBannerSlotStatus,
} from "@/lib/bannerSlotStatus";
import { BANNER_ADMIN_SURFACES } from "@/lib/bannerAdminSurfaces";
import type { BannerData, BannerSlotId } from "@/types/banner";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { StatusTone } from "../ui/statusTones";

/** Board words for the home-banner list (1A). */
export type HomeBannerStatusLabel =
  | "Showing"
  | "Starts later"
  | "Empty slot"
  | "Needs a picture"
  | "Off"
  | "Ended";

const STATUS_WORDS: Record<BannerSlotUiStatus, HomeBannerStatusLabel> = {
  Active: "Showing",
  Scheduled: "Starts later",
  Empty: "Empty slot",
  "Needs image": "Needs a picture",
  Disabled: "Off",
  Ended: "Ended",
};

const STATUS_TONES: Record<HomeBannerStatusLabel, StatusTone> = {
  Showing: "positive",
  "Starts later": "info",
  "Empty slot": "neutral",
  "Needs a picture": "warning",
  Off: "neutral",
  Ended: "returned",
};

export type HomeBannerOpensMode = "app" | "brand" | "external";

export type HomeBannerSlotRow = {
  slot: BannerSlotId;
  label: string;
  area: string;
  imageId: string | null;
  link: string;
  linkKind: "app" | "external";
  opensLabel: string;
  status: HomeBannerStatusLabel;
  statusTone: StatusTone;
  /** Dates under the status words; empty when the slot has no schedule. */
  scheduleLine: string;
  hasImage: boolean;
  /** Slot is in use on the phone picture (green outline). */
  outlined: boolean;
};

export function homeBannerStatusLabel(
  status: BannerSlotUiStatus,
): HomeBannerStatusLabel {
  return STATUS_WORDS[status];
}

function homeBannerStatusTone(label: HomeBannerStatusLabel): StatusTone {
  return STATUS_TONES[label];
}

/** How the opens field is drawn for an existing link value. */
export function homeBannerOpensMode(
  link: string,
  linkKind: "app" | "external" | undefined,
): HomeBannerOpensMode {
  if (linkKind === "app") {
    const key = link.includes(":") ? link.slice(0, link.indexOf(":")) : link;
    if (key === "shop") return "brand";
    return "app";
  }
  return "external";
}

export function homeBannerOpensLabel(
  link: string,
  linkKind: "app" | "external" | undefined,
): string {
  const trimmed = link.trim();
  if (!trimmed) return EMPTY_VALUE;
  if (linkKind === "app") {
    const separator = trimmed.indexOf(":");
    const key = separator > 0 ? trimmed.slice(0, separator) : trimmed;
    const id = separator > 0 ? trimmed.slice(separator + 1) : "";
    const option = BANNER_APP_DESTINATION_OPTIONS.find((o) => o.key === key);
    if (!option) return trimmed;
    return id ? `${option.label} · ${id}` : option.label;
  }
  return trimmed;
}

function scheduleLine(startDate: string, endDate: string): string {
  const start = startDate.trim();
  const end = endDate.trim();
  if (!start && !end) return "";
  const startWords = start ? formatDateTimeLine(start) : EMPTY_VALUE;
  const endWords = end ? formatDateTimeLine(end) : "No end";
  return `${startWords} – ${endWords}`;
}

/** One list row per home slot, in board order. */
export function homeBannerSlotRows(
  bannerData: BannerData | undefined,
  now?: Date,
): HomeBannerSlotRow[] {
  return BANNER_ADMIN_SURFACES.home.slots.map((descriptor) => {
    const slot = descriptor.slot as BannerSlotId;
    const fields = getBannerSlotRowFields(bannerData, slot);
    const linkKindRaw = bannerData?.[`link_kind_${slot}`];
    const linkKind = linkKindRaw === "app" ? "app" : "external";
    const { status } = getBannerSlotStatus({
      hasSlotContent: fields.hasSlotContent,
      hasImage: fields.hasImage,
      enabled: fields.enabled,
      start_date: fields.startDate,
      end_date: fields.endDate,
      now,
    });
    const label = homeBannerStatusLabel(status);
    const imageId =
      typeof fields.imageId === "string" && fields.imageId.trim()
        ? fields.imageId.trim()
        : null;
    return {
      slot,
      label: descriptor.label,
      area: descriptor.area,
      imageId,
      link: fields.link,
      linkKind,
      opensLabel: homeBannerOpensLabel(fields.link, linkKind),
      status: label,
      statusTone: homeBannerStatusTone(label),
      scheduleLine: scheduleLine(fields.startDate, fields.endDate),
      hasImage: fields.hasImage,
      outlined: fields.hasImage,
    };
  });
}

/** Fixed app pages the Opens picker offers (no brand / category / quest round). */
export const HOME_BANNER_APP_PAGE_OPTIONS =
  BANNER_APP_DESTINATION_OPTIONS.filter((option) => !option.needsId);

export const HOME_BANNER_OPENS_MODE_OPTIONS: ReadonlyArray<{
  value: HomeBannerOpensMode;
  label: string;
}> = [
  { value: "app", label: "A page in the app" },
  { value: "brand", label: "A brand" },
  { value: "external", label: "An outside link" },
];
