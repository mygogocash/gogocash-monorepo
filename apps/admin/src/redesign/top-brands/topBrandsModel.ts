/**
 * Top brands redesign (#4218 / tab 31): draft order helpers and picker rows.
 */

import type { Offer, TopBrandConfigEntry } from "@/types/api";

import { getOfferDisplayName } from "@/lib/offerDisplay";
import { isActiveGoGoCashOffer } from "@/lib/isActiveGoGoCashOffer";
import { resolveTopBrandCashbackLabel } from "@/lib/offerDeeplink";

export const TOP_BRANDS_QUERY_KEY = ["admin", "top-brands"] as const;
export const MAX_TOP_BRANDS = 30;

export type TopBrandDraftRow = {
  id: string;
  label: string;
  logo: string;
  cashback: string;
};

export type TopBrandPickerRow = {
  id: string;
  label: string;
  logo: string;
  /** Already in the curated list. */
  added: boolean;
  /** Switched off / not addable in this country. */
  disabled: boolean;
};

function offerLabel(offer: Offer): string {
  return getOfferDisplayName(offer);
}

function offerLogo(offer: Offer): string {
  return (offer.logo_desktop || offer.logo_mobile || "").trim();
}

export function ordersEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((id, index) => id === b[index]);
}

export function draftRows(
  order: readonly string[],
  offerById: Map<string, Offer>,
): TopBrandDraftRow[] {
  return order.flatMap((id) => {
    const offer = offerById.get(id);
    if (!offer) return [];
    return [
      {
        id,
        label: offerLabel(offer),
        logo: offerLogo(offer),
        cashback: resolveTopBrandCashbackLabel(offer, ""),
      },
    ];
  });
}

export function toSaveEntries(
  order: readonly string[],
  offerById: Map<string, Offer>,
): TopBrandConfigEntry[] {
  return order.flatMap((offerId) => {
    const offer = offerById.get(offerId);
    if (!offer || !isActiveGoGoCashOffer(offer)) return [];
    return [
      {
        offerId,
        cashback: resolveTopBrandCashbackLabel(offer, ""),
      },
    ];
  });
}

export function pickerRows(
  offers: readonly Offer[],
  listedIds: ReadonlySet<string>,
): TopBrandPickerRow[] {
  return offers.map((offer) => {
    const active = isActiveGoGoCashOffer(offer);
    return {
      id: offer._id,
      label: offerLabel(offer),
      logo: offerLogo(offer),
      added: listedIds.has(offer._id),
      disabled: !active,
    };
  });
}
