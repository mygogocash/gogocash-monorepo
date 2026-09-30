import { formatDate } from "@/lib/dateFormat";
import { SUPPORT_BUTTON_CLASS } from "../../ui/button/SupportButton";
import {
  Offer,
  OfferRequestForm,
  type OfferDisplayTags,
  type OfferProductTypeEntry,
} from "@/types/api";
import { twMerge } from "tailwind-merge";
import { CARD_CLASS } from "@/components/brand/brandPageUi";
import {
  CONTROL_BASE,
  controlHeight,
  controlPadding,
  controlRole,
  controlText,
} from "@/components/ui/control/controlTokens";

/**
 * The Cancel / Save pair that appears in six section headers of this form.
 * Composed from the control tokens rather than restated inline: the six copies
 * were byte-identical, the save side used `bg-brand-600` (the hover step as a
 * resting fill), and both built their height from `py-1.5`, which the lint gate
 * cannot see. See docs/CONTROL_SYSTEM_CLEANUP_PLAN.md.
 */
export const SAVE_ACTION_CLASS = [
  CONTROL_BASE,
  controlHeight("L"),
  controlPadding("L"),
  controlText("L"),
  controlRole("primary"),
].join(" ");

export const CANCEL_ACTION_CLASS = [
  CONTROL_BASE,
  controlHeight("L"),
  controlPadding("L"),
  controlText("L"),
  controlRole("secondary"),
].join(" ");

export function formatPartnerMaxCap(offer: Offer | null): string {
  const raw = offer?.partner_max_cap;
  if (raw === undefined || raw === null || raw === "") return "—";
  if (typeof raw === "string") return raw.trim() || "—";
  const cur = offer?.currency?.trim();
  const formatted = Number.isFinite(raw) ? raw.toLocaleString() : String(raw);
  return cur ? `${formatted} ${cur}` : formatted;
}

/** Whether an offer form already carries any upsize-event data (drives the
 *  "Launch Upsize Event" default — launched when there's something to show). */
export function offerFormHasUpsize(f: OfferRequestForm): boolean {
  return Boolean(
    f.upsize_start_date ||
    f.upsize_end_date ||
    f.upsize_start_time ||
    f.upsize_end_time ||
    f.upsize_special_commission != null ||
    f.upsize_max_cap != null ||
    (f.upsize_product_types ?? []).length > 0,
  );
}

export function FieldLabel({
  label,
  description,
}: {
  label: React.ReactNode;
  description: string;
}) {
  return (
    <div className="mb-1.5">
      <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
        {label}
      </p>
      <p className="text-theme-xs text-gray-500 dark:text-gray-400">
        {description}
      </p>
    </div>
  );
}

export const OFFER_FORM_SECTION_SCROLL_CLASS = "scroll-mt-24";

/** One-line notice shown in place of the section Edit buttons for read-only admins. */
export const READ_ONLY_NOTICE_CLASS =
  "rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-head-sm text-gray-800 dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300";

/**
 * On a brand page the sections stand on the page as its cards, like the rest
 * of the brand page: plain sections take the card surface, tinted ones keep
 * their colour and take only the card shape.
 */
export function sectionSurface(
  framed: string,
  pageLayout: boolean,
  tint: "plain" | "tinted" = "plain",
): string {
  if (!pageLayout) return framed;
  return twMerge(
    framed,
    tint === "plain" ? CARD_CLASS : "rounded-2xl p-5 sm:p-6",
  );
}

/**
 * Commission entry-mode toggle (Manual / Auto) — compact "Support button" look
 * (h-7, text-xs). Inactive wears SUPPORT_BUTTON_CLASS; the selected mode is
 * brand-filled so the active choice stays obvious.
 */
export const COMMISSION_MODE_TOGGLE_ACTIVE =
  "inline-flex h-7 items-center justify-center rounded-lg border border-brand-500 bg-brand-500 px-3 text-xs font-medium text-white transition hover:bg-brand-600 disabled:cursor-not-allowed disabled:bg-brand-300";
export const COMMISSION_MODE_TOGGLE_INACTIVE = `${SUPPORT_BUTTON_CLASS} transition disabled:cursor-not-allowed disabled:opacity-50`;

/** Plain-text rendering of a saved field value (Cashback view mode). */
export const CASHBACK_READONLY_VALUE =
  "flex min-h-11 items-center text-sm font-medium text-gray-800 dark:text-gray-200";

/** Plain-text rendering of the upsize promo window (view mode). */
export function formatUpsizePeriod(
  startDate: string | null | undefined,
  startTime: string | null | undefined,
  endDate: string | null | undefined,
  endTime: string | null | undefined,
): string {
  const start = startDate
    ? `${formatDate(startDate)}${startTime ? ` ${startTime}` : ""}`
    : "";
  const end = endDate
    ? `${formatDate(endDate)}${endTime ? ` ${endTime}` : ""}`
    : "";
  if (!start && !end) return "—";
  return `${start || "—"} to ${end || "—"}`;
}

/** Blank upsize per-product-line draft. Description rewrite starts off (#467). */
export const EMPTY_UPSIZE_DRAFT: OfferProductTypeEntry = {
  name: "",
  commission_info: "",
  deeplink: "",
  description_rewrite: false,
  description: "",
};

/** Default (outline) Support button with disabled states — for "Cancel". */
export const SUPPORT_BUTTON_DEFAULT_CLASS = `${SUPPORT_BUTTON_CLASS} disabled:cursor-not-allowed disabled:opacity-50`;

export type IdLabelOption = { id: string; label: string };

/** Preview pills for the “Offer tags” block (kept pure for clarity and reuse). */
export function buildOfferTagPreviewChips(
  tags: OfferDisplayTags,
  offer: Offer | null,
): string[] {
  const chips: string[] = [];
  if (tags.brand_category_enabled) {
    chips.push(
      tags.brand_category_label.trim() ||
        (offer?.categories?.trim() ? offer.categories : "Brand category"),
    );
  }
  if (tags.extra_cashback_tag) chips.push("Extra cashback");
  if (tags.grab_coupon_tag) chips.push("Grab Coupon");
  if (tags.expire_in_days_enabled && tags.expire_in_days != null) {
    chips.push(`Expire in ${tags.expire_in_days} days`);
  }
  return chips;
}
