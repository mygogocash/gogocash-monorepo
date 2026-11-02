import { BANNER_APP_DESTINATION_OPTIONS } from "@gogocash/contracts";

import {
  SPECIFIC_PAGE_BANNER_TARGET_IDS,
  SPECIFIC_PAGE_BANNER_TARGETS,
  type BannerAdminSurface,
} from "@/lib/bannerAdminSurfaces";
import {
  getBannerSlotRowFields,
  getBannerSlotStatus,
} from "@/lib/bannerSlotStatus";
import { formatDateTimeLine } from "@/redesign/format";
import type { BannerData, BannerSlotId } from "@/types/banner";
import type { SpecificPageBannerTargetId } from "@/types/banner";

/** Board status words (page 52 / 53), mapped from the shared slot UI status. */
export type PageBannerStatusWords =
  | "Showing"
  | "Starts later"
  | "Empty slot"
  | "Needs a picture"
  | "Off"
  | "Ended";

export type PageBannerRow = {
  key: string;
  targetId: SpecificPageBannerTargetId;
  pageLabel: string;
  slot: BannerSlotId;
  slotLabel: string;
  pictureSrc: string | null;
  opens: string;
  status: PageBannerStatusWords;
  statusDates: string | null;
  hasImage: boolean;
  hasSlotContent: boolean;
};

const STATUS_WORDS: Record<string, PageBannerStatusWords> = {
  Active: "Showing",
  Scheduled: "Starts later",
  Empty: "Empty slot",
  "Needs image": "Needs a picture",
  Disabled: "Off",
  Ended: "Ended",
};

export function pageBannerStatusWords(status: string): PageBannerStatusWords {
  return STATUS_WORDS[status] ?? "Empty slot";
}

/** Human “where it opens” for a saved link + kind. */
export function pageBannerOpensLabel(
  link: string,
  linkKind: string | undefined,
): string {
  const trimmed = link.trim();
  if (!trimmed) return "—";
  if (linkKind === "app") {
    const separator = trimmed.indexOf(":");
    const key = separator > 0 ? trimmed.slice(0, separator) : trimmed;
    const id = separator > 0 ? trimmed.slice(separator + 1) : "";
    const option = BANNER_APP_DESTINATION_OPTIONS.find(
      (entry) => entry.key === key,
    );
    if (!option) return trimmed;
    return id ? `${option.label} · ${id}` : option.label;
  }
  return trimmed;
}

function statusDatesLine(
  status: PageBannerStatusWords,
  start: string,
  end: string,
): string | null {
  if (status === "Empty slot" || status === "Needs a picture") return null;
  const startLine = start ? formatDateTimeLine(start) : null;
  const endLine = end ? formatDateTimeLine(end) : null;
  if (status === "Starts later" && startLine) return `Starts ${startLine}`;
  if (status === "Showing") {
    if (startLine && endLine) return `${startLine} – ${endLine}`;
    if (startLine) return `From ${startLine}`;
    if (endLine) return `Until ${endLine}`;
    return null;
  }
  if (endLine) return `Ended ${endLine}`;
  return startLine;
}

export function buildPageBannerRows(
  byTarget: Partial<Record<SpecificPageBannerTargetId, BannerData | undefined>>,
): PageBannerRow[] {
  const rows: PageBannerRow[] = [];
  for (const targetId of SPECIFIC_PAGE_BANNER_TARGET_IDS) {
    const target: BannerAdminSurface = SPECIFIC_PAGE_BANNER_TARGETS[targetId];
    const data = byTarget[targetId];
    for (const descriptor of target.slots) {
      const slot = descriptor.slot as BannerSlotId;
      const fields = getBannerSlotRowFields(data, slot);
      const { status } = getBannerSlotStatus({
        hasSlotContent: fields.hasSlotContent,
        hasImage: fields.hasImage,
        enabled: fields.enabled,
        start_date: fields.startDate,
        end_date: fields.endDate,
      });
      const words = pageBannerStatusWords(status);
      const linkKind = data?.[`link_kind_${slot}` as keyof BannerData] as
        string | undefined;
      const imageId =
        typeof fields.imageId === "string" ? fields.imageId.trim() : "";
      rows.push({
        key: `${targetId}:${slot}`,
        targetId,
        pageLabel: target.label,
        slot,
        slotLabel: descriptor.label,
        pictureSrc: fields.hasImage && imageId ? imageId : null,
        opens: pageBannerOpensLabel(fields.link, linkKind),
        status: words,
        statusDates: statusDatesLine(
          words,
          fields.startDate ?? "",
          fields.endDate ?? "",
        ),
        hasImage: fields.hasImage,
        hasSlotContent: fields.hasSlotContent,
      });
    }
  }
  return rows;
}
