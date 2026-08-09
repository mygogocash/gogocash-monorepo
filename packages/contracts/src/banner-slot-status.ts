/**
 * Banner slot status derivation, shared by the web admin and the native admin.
 *
 * Banner rows use per-slot schedule and enabled state (`enabled_3`,
 * `start_date_3`, …) with fallback to the legacy shared `start_date` /
 * `end_date` fields when slot fields are absent. This module is the single
 * answer to "does this slot count as live" — forking it is how the two admins
 * would come to disagree about what an operator is looking at.
 *
 * Presentation (badge classes) stays in each app; contracts carries no
 * styling. The web admin's `image_N` may hold a DOM `File` mid-edit, so the
 * slot source is typed structurally with `unknown` values and every read
 * defends with a typeof check — this package must stay loadable under Metro.
 */

export type BannerSlotUiStatus =
  | "Empty"
  | "Needs image"
  | "Scheduled"
  | "Active"
  | "Disabled"
  | "Ended";

export type InactiveBannerSlotReason =
  | "Empty"
  | "Needs image"
  | "Disabled"
  | "Ended";

export type InactiveBannerSlotInfo = {
  slot: number;
  reason: InactiveBannerSlotReason;
  link: string;
  hasImageId: boolean;
};

export type BannerSlotScheduleInput = {
  hasSlotContent: boolean;
  hasImage?: boolean;
  enabled?: boolean;
  start_date?: string | null;
  end_date?: string | null;
  now?: Date;
};

/**
 * The suffixed-field object banner endpoints return. Values are `unknown`
 * because the web form temporarily holds a `File` in `image_N`; readers
 * narrow at runtime.
 */
export type BannerSlotSource = Record<string, unknown>;

function ymdToday(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function normYmd(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim();
  if (!t) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(t);
  return m ? m[1] : null;
}

const resolveSlotValue = (
  source: BannerSlotSource | undefined,
  slot: number,
  kind: "enabled" | "start_date" | "end_date",
): string | boolean | null | undefined => {
  const specific = source?.[`${kind}_${slot}`];
  if (kind === "enabled") {
    return typeof specific === "boolean" ? specific : undefined;
  }
  if (typeof specific === "string") {
    return specific;
  }
  const fallback = source?.[kind];
  return typeof fallback === "string" ? fallback : null;
};

export function getBannerSlotUiStatus(
  input: BannerSlotScheduleInput,
): BannerSlotUiStatus {
  const now = input.now ?? new Date();
  const today = ymdToday(now);

  if (!input.hasSlotContent) return "Empty";
  if (input.hasImage === false) return "Needs image";
  if (input.enabled === false) return "Disabled";

  const start = normYmd(input.start_date);
  const end = normYmd(input.end_date);

  if (start && today.localeCompare(start) < 0) return "Scheduled";
  if (end && today.localeCompare(end) > 0) return "Ended";
  return "Active";
}

/** Image id, link, and whether the slot counts as “filled” for schedule/status rules. */
export function getBannerSlotRowFields(
  source: BannerSlotSource | undefined,
  slot: number,
): {
  imageId: string | null | undefined;
  link: string;
  hasSlotContent: boolean;
  hasImage: boolean;
  enabled: boolean;
  startDate: string;
  endDate: string;
} {
  // A mid-edit web form may hold a File here; String(file) is non-empty, so it
  // counts as an image exactly as it did when this lived in the web admin.
  const imageId = source?.[`image_${slot}`] as string | null | undefined;
  const rawLink = source?.[`link_${slot}`];
  const link = typeof rawLink === "string" ? rawLink : "";
  const rawEnabled = resolveSlotValue(source, slot, "enabled");
  const enabled = Boolean(rawEnabled === undefined ? true : rawEnabled);
  const startDate = String(resolveSlotValue(source, slot, "start_date") || "");
  const endDate = String(resolveSlotValue(source, slot, "end_date") || "");
  const hasSlotContent = Boolean(
    (imageId && String(imageId).trim().length > 0) || link.trim().length > 0,
  );
  const hasImage = Boolean(imageId && String(imageId).trim().length > 0);
  return {
    imageId,
    link,
    hasSlotContent,
    hasImage,
    enabled,
    startDate,
    endDate,
  };
}

/** Slots that are not live or scheduled — surfaced on Popup status for review. */
export function listInactiveBannerSlots(
  source: BannerSlotSource | undefined,
  now?: Date,
): InactiveBannerSlotInfo[] {
  const out: InactiveBannerSlotInfo[] = [];
  for (let slot = 1; slot <= 5; slot++) {
    const { imageId, link, hasSlotContent, hasImage, enabled, startDate, endDate } =
      getBannerSlotRowFields(source, slot);
    const status = getBannerSlotUiStatus({
      hasSlotContent,
      hasImage,
      enabled,
      start_date: startDate,
      end_date: endDate,
      now,
    });
    if (
      status === "Empty" ||
      status === "Needs image" ||
      status === "Disabled" ||
      status === "Ended"
    ) {
      out.push({
        slot,
        reason: status,
        link,
        hasImageId: Boolean(imageId && String(imageId).trim().length > 0),
      });
    }
  }
  return out;
}
