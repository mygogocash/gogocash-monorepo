/**
 * Flash Sale admin endpoints (`/admin/flash-sales`) and the item-picker reads.
 *
 * Thin transport over the shared admin axios client (`@/lib/axios/client`), so
 * real mode goes through the same-origin BFF (which attaches the Nest JWT) and
 * mock mode goes through `/api/mock` like every other admin surface.
 *
 * Two rules keep this honest:
 *
 * 1. Server failures reject untouched. Callers show them with
 *    `getApiErrorMessage`, so the server's validation message (overlap, market,
 *    window) reaches the operator verbatim.
 * 2. A write only counts as saved when the response carries a campaign that
 *    passes the contract shape. A 2xx with any other body throws, so a mock or
 *    a misrouted proxy can never produce a silent "saved".
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (Admin, D1 slice).
 */

import client from "@/lib/axios/client";
import { getCouponTableStatus } from "@/lib/couponStatus";
import { isActiveGoGoCashOffer } from "@/lib/isActiveGoGoCashOffer";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import { fetchOffersList } from "@/lib/query/offersQueries";
import type { Offer } from "@/types/api";
import type { CouponData } from "@/types/coupon";
import {
  FLASH_SALE_REF_KINDS,
  normalizeFlashSaleAppearance,
  validateFlashSaleAppearance,
  parseIsoInstantMs,
  type FlashSaleAdminCampaign,
  type FlashSaleCampaignInput,
  type FlashSaleItemRef,
  type FlashSaleRefKind,
} from "@gogocash/contracts";

/** Guarded admin collection: GET lists, POST creates, `/:id` PUTs or DELETEs. */
export const ADMIN_FLASH_SALES_PATH = "/admin/flash-sales";

/** Page size for the coupon and brand pickers (one page, no pagination UI). */
export const FLASH_SALE_PICKER_RESULTS_LIMIT = 100;

/** One search result an operator can add to a campaign. */
export interface FlashSalePickerOption {
  kind: FlashSaleRefKind;
  refId: string;
  label: string;
  /** Kind, brand and status, for telling similar names apart. */
  detail: string;
  /** Why this row cannot be added, or null when it can. */
  unavailableReason: string | null;
}

const UNEXPECTED_LIST =
  "The server returned an unexpected flash sale list. Refresh to try again, or contact an administrator if it continues.";

const UNCONFIRMED_SAVE =
  "The server did not confirm the save, so nothing was published. Refresh the list to check, then try again.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function parseItemRef(value: unknown): FlashSaleItemRef | null {
  if (!isRecord(value)) return null;
  const { kind, refId } = value;
  if (
    typeof kind !== "string" ||
    !(FLASH_SALE_REF_KINDS as readonly string[]).includes(kind) ||
    !isNonEmptyString(refId)
  ) {
    return null;
  }
  return { kind: kind as FlashSaleRefKind, refId };
}

/**
 * One campaign as the contract describes it, or null. Times must carry an
 * explicit offset (`parseIsoInstantMs`), so a row the editor would have to
 * reinterpret in the browser's timezone is refused rather than shown wrong.
 */
function parseCampaign(value: unknown): FlashSaleAdminCampaign | null {
  if (!isRecord(value)) return null;
  const { id, market, title, subtitle, startsAt, endsAt, enabled, items } =
    value;
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(market) ||
    typeof title !== "string" ||
    (subtitle !== null &&
      subtitle !== undefined &&
      typeof subtitle !== "string") ||
    typeof startsAt !== "string" ||
    typeof endsAt !== "string" ||
    parseIsoInstantMs(startsAt) === null ||
    parseIsoInstantMs(endsAt) === null ||
    typeof enabled !== "boolean" ||
    !Array.isArray(items)
  ) {
    return null;
  }
  const refs = items.map(parseItemRef);
  if (refs.some((ref) => ref === null)) return null;
  return {
    id,
    ...(value.appearance !== undefined
      ? { appearance: normalizeFlashSaleAppearance(value.appearance) }
      : {}),
    market,
    title,
    subtitle: typeof subtitle === "string" ? subtitle : null,
    startsAt,
    endsAt,
    enabled,
    items: refs as FlashSaleItemRef[],
    createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
  };
}

/** The campaign a write returned, bare or as `{ campaign }`; else throws. */
function confirmedCampaign(data: unknown): FlashSaleAdminCampaign {
  const confirmed =
    parseCampaign(data) ??
    (isRecord(data) ? parseCampaign(data.campaign) : null);
  if (!confirmed) throw new Error(UNCONFIRMED_SAVE);
  return confirmed;
}

/**
 * The request body, rebuilt field by field. Anything else a caller's object
 * happens to carry (a forged `id`, a picker label) never reaches the server.
 */
function toRequestBody(input: FlashSaleCampaignInput): FlashSaleCampaignInput {
  const appearance = validateFlashSaleAppearance(input.appearance);
  if (!appearance.ok) throw new Error(appearance.message);
  return {
    ...(input.appearance !== undefined ? { appearance: input.appearance } : {}),
    market: input.market,
    title: input.title,
    subtitle: input.subtitle,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    enabled: input.enabled,
    items: input.items.map(({ kind, refId }) => ({ kind, refId })),
  };
}

function campaignPath(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) {
    throw new Error("A campaign id is required to change a flash sale.");
  }
  return `${ADMIN_FLASH_SALES_PATH}/${encodeURIComponent(trimmed)}`;
}

/**
 * Every campaign for one market, including disabled and ended ones. Rows for
 * another market are dropped, so the list never mislabels a campaign even if
 * the server ignores the `market` filter.
 */
export async function fetchAdminFlashSales(
  market: string,
): Promise<FlashSaleAdminCampaign[]> {
  const res = await client.get(
    `${ADMIN_FLASH_SALES_PATH}?market=${encodeURIComponent(market)}`,
  );
  const rows = isRecord(res.data) ? res.data.campaigns : undefined;
  if (!Array.isArray(rows)) throw new Error(UNEXPECTED_LIST);
  const campaigns = rows.map(parseCampaign);
  if (campaigns.some((row) => row === null)) throw new Error(UNEXPECTED_LIST);
  return (campaigns as FlashSaleAdminCampaign[]).filter(
    (row) => row.market === market,
  );
}

/** Create. Returns the server-confirmed campaign. */
export async function createAdminFlashSale(
  input: FlashSaleCampaignInput,
): Promise<FlashSaleAdminCampaign> {
  const res = await client.post(ADMIN_FLASH_SALES_PATH, toRequestBody(input));
  return confirmedCampaign(res.data);
}

/** Replace one campaign. Returns the server-confirmed campaign. */
export async function updateAdminFlashSale(
  id: string,
  input: FlashSaleCampaignInput,
): Promise<FlashSaleAdminCampaign> {
  const path = campaignPath(id);
  const res = await client.put(path, toRequestBody(input));
  return confirmedCampaign(res.data);
}

/** Delete one campaign. Resolves on any 2xx; failures reject. */
export async function deleteAdminFlashSale(id: string): Promise<void> {
  await client.delete(campaignPath(id));
}

/**
 * Live brands matching `search` in the campaign market. The API resolves market
 * membership and keeps International brands in every market; hidden and
 * pending brands are dropped here, matching what members can open.
 */
export async function searchFlashSaleBrands(
  search: string,
  market: string,
): Promise<FlashSalePickerOption[]> {
  const page = await fetchOffersList({
    search: search.trim(),
    page: 1,
    limit: FLASH_SALE_PICKER_RESULTS_LIMIT,
    market,
  });
  return (page?.data ?? []).filter(isActiveGoGoCashOffer).map((offer) => ({
    kind: "offer",
    refId: offer._id,
    label: getOfferDisplayName(offer),
    detail: "Brand",
    unavailableReason: null,
  }));
}

function couponStatusLabel(coupon: CouponData, now: Date): string {
  if (coupon.disabled) return "Switched off";
  const { label } = getCouponTableStatus(coupon, now);
  // `Pause` also covers a coupon whose start is still ahead; that one can be
  // scheduled into a flash sale, so it gets its own honest label.
  return label === "Pause" ? "Starts later" : label;
}

function couponUnavailableReason(
  coupon: CouponData,
  status: string,
): string | null {
  if (!coupon.offer_id?._id) {
    return "This coupon is not linked to a brand, so members could not open it.";
  }
  if (status === "Switched off") return "Switched-off coupons cannot be added.";
  if (status === "Expired") return "Expired coupons cannot be added.";
  if (status === "Run out") return "Coupons that have run out cannot be added.";
  return null;
}

/**
 * Coupons matching `search` from the admin coupon list. The option carries the
 * coupon name, brand and status only, never the code: the picker does not need
 * it and it must not travel further than the coupon screen.
 */
export async function searchFlashSaleCoupons(
  search: string,
  now: Date = new Date(),
): Promise<FlashSalePickerOption[]> {
  const res = await client.get(`/offer/get-coupon`, {
    params: {
      page: 1,
      limit: FLASH_SALE_PICKER_RESULTS_LIMIT,
      search: search.trim(),
    },
  });
  const rows: unknown = isRecord(res.data) ? res.data.data : undefined;
  if (!Array.isArray(rows)) return [];
  return (rows as CouponData[])
    .filter((coupon) => isNonEmptyString(coupon?._id))
    .map((coupon) => {
      const status = couponStatusLabel(coupon, now);
      const brand = coupon.offer_id?._id
        ? getOfferDisplayName(coupon.offer_id)
        : null;
      return {
        kind: "coupon",
        refId: coupon._id,
        label: coupon.name?.trim() || "Untitled coupon",
        detail: brand ? `Coupon · ${brand} · ${status}` : "Coupon · No brand",
        unavailableReason: couponUnavailableReason(coupon, status),
      };
    });
}

/** Display name for a saved brand ref, for campaigns loaded from the server. */
export async function fetchFlashSaleOfferLabel(id: string): Promise<string> {
  const res = await client.get<Offer>(`/offer/admin/${encodeURIComponent(id)}`);
  return getOfferDisplayName(res.data);
}
