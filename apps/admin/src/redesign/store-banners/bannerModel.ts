import type { CatalogBanner, CatalogStatus } from "@/types/catalog";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { StatusName } from "../ui/statusTones";

/** Catalog media upload limit (CreateMediaUploadDto @Max). */
export const STORE_BANNER_MAX_BYTES = 5_242_880;

export const STORE_BANNER_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type BannerPlacement = CatalogBanner["placement"];
export type BannerCtaType = NonNullable<CatalogBanner["cta_type"]>;
export type BannerDevice = NonNullable<CatalogBanner["device"]>;

/** Board place words → server placement. */
export const PLACEMENT_OPTIONS: ReadonlyArray<{
  value: BannerPlacement;
  label: string;
}> = [
  { value: "home_hero", label: "Home, top" },
  { value: "home_grid", label: "Home, grid" },
  { value: "shop_list", label: "Shop list" },
  { value: "product_detail", label: "Product page" },
  { value: "modal", label: "Pop-up" },
];

/** Board "opens" words → server cta_type. */
export const OPENS_OPTIONS: ReadonlyArray<{
  value: BannerCtaType;
  label: string;
}> = [
  { value: "none", label: "Nothing" },
  { value: "shop", label: "Shop" },
  { value: "product", label: "Product" },
  { value: "offer", label: "Offer" },
  { value: "url", label: "Outside link" },
];

export const DEVICE_OPTIONS: ReadonlyArray<{
  value: BannerDevice;
  label: string;
}> = [
  { value: "all", label: "All devices" },
  { value: "mobile", label: "Mobile" },
  { value: "tablet", label: "Tablet" },
  { value: "desktop", label: "Desktop" },
];

export const LANGUAGE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "th", label: "Thai" },
  { value: "en", label: "English" },
  { value: "id", label: "Indonesian" },
  { value: "vi", label: "Vietnamese" },
];

const PLACEMENT_LABEL = Object.fromEntries(
  PLACEMENT_OPTIONS.map((row) => [row.value, row.label]),
) as Record<BannerPlacement, string>;

const OPENS_LABEL = Object.fromEntries(
  OPENS_OPTIONS.map((row) => [row.value, row.label]),
) as Record<BannerCtaType, string>;

const DEVICE_LABEL = Object.fromEntries(
  DEVICE_OPTIONS.map((row) => [row.value, row.label]),
) as Record<BannerDevice, string>;

/** Live ← published; Draft; Archived. */
export function bannerStatusWord(status: CatalogStatus): StatusName {
  if (status === "published") return "Live";
  if (status === "archived") return "Archived";
  return "Draft";
}

export function placementLabel(placement: BannerPlacement): string {
  return PLACEMENT_LABEL[placement] ?? placement;
}

export function opensLabel(ctaType: BannerCtaType | undefined): string {
  if (!ctaType) return OPENS_LABEL.none;
  return OPENS_LABEL[ctaType] ?? ctaType;
}

export function deviceLabel(device: BannerDevice | undefined): string {
  if (!device) return DEVICE_LABEL.all;
  return DEVICE_LABEL[device] ?? device;
}

const LANGUAGE_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  LANGUAGE_OPTIONS.map((row) => [row.value, row.label]),
);

/**
 * The words that tell two banners with one title apart on the stacked cards
 * (#5707 S12): the server keeps one banner per place, device and language,
 * so a title can run several times ("Home, top, Mobile, Thai").
 */
export function bannerTieBreak(banner: CatalogBanner): string {
  const locale = banner.locale?.trim();
  return [
    placementLabel(banner.placement),
    deviceLabel(banner.device),
    locale ? (LANGUAGE_LABEL[locale] ?? locale) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Dates under the status pill: start · end, or one side, or em dash. */
export function bannerDateSub(banner: CatalogBanner): string {
  const start = banner.starts_at
    ? formatDateTimeLine(banner.starts_at)
    : EMPTY_VALUE;
  const end = banner.ends_at ? formatDateTimeLine(banner.ends_at) : EMPTY_VALUE;
  if (!banner.starts_at && !banner.ends_at) return EMPTY_VALUE;
  if (banner.starts_at && banner.ends_at) return `${start} – ${end}`;
  if (banner.starts_at) return `From ${start}`;
  return `Until ${end}`;
}

/** Opens cell: type, plus target when set. */
export function opensCell(banner: CatalogBanner): {
  primary: string;
  secondary?: string;
} {
  const primary = opensLabel(banner.cta_type);
  const value = banner.cta_value?.trim();
  if (!value || banner.cta_type === "none" || !banner.cta_type) {
    return { primary };
  }
  return { primary, secondary: value };
}

export type BannerDraft = {
  title: string;
  subtitle: string;
  image_url: string;
  placement: BannerPlacement;
  locale: string;
  device: BannerDevice;
  cta_type: BannerCtaType;
  cta_value: string;
  priority: string;
  live: boolean;
  starts_at: string;
  ends_at: string;
};

export function emptyDraft(): BannerDraft {
  return {
    title: "",
    subtitle: "",
    image_url: "",
    placement: "home_hero",
    locale: "th",
    device: "all",
    cta_type: "none",
    cta_value: "",
    priority: "1",
    live: false,
    starts_at: "",
    ends_at: "",
  };
}

export function draftFromBanner(banner: CatalogBanner): BannerDraft {
  return {
    title: banner.title,
    subtitle: banner.subtitle ?? "",
    image_url: banner.image_url,
    placement: banner.placement,
    locale: banner.locale ?? "th",
    device: banner.device ?? "all",
    cta_type: banner.cta_type ?? "none",
    cta_value: banner.cta_value ?? "",
    priority: String(banner.priority ?? 1),
    live: banner.status === "published",
    starts_at: toDatetimeLocal(banner.starts_at),
    ends_at: toDatetimeLocal(banner.ends_at),
  };
}

/** ISO → `yyyy-mm-ddThh:mm` for datetime-local, or "". */
function toDatetimeLocal(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** datetime-local → ISO, or undefined when blank. */
function fromDatetimeLocal(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

export function draftToPayload(
  draft: BannerDraft,
  { keepArchived }: { keepArchived?: boolean } = {},
): Partial<CatalogBanner> {
  const priority = Number.parseInt(draft.priority, 10);
  const status: CatalogStatus = keepArchived
    ? "archived"
    : draft.live
      ? "published"
      : "draft";
  return {
    title: draft.title.trim(),
    subtitle: draft.subtitle.trim() || undefined,
    image_url:
      draft.image_url.trim() ||
      "https://gogocash.co/catalog/banner-placeholder.webp",
    placement: draft.placement,
    locale: draft.locale || undefined,
    device: draft.device,
    cta_type: draft.cta_type,
    cta_value:
      draft.cta_type === "none"
        ? undefined
        : draft.cta_value.trim() || undefined,
    priority: Number.isFinite(priority) ? priority : 1,
    status,
    starts_at: fromDatetimeLocal(draft.starts_at),
    ends_at: fromDatetimeLocal(draft.ends_at),
  };
}

export function needsOpensValue(ctaType: BannerCtaType): boolean {
  return ctaType !== "none";
}
