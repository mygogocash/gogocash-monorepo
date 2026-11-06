import type { AdminV2ProgramFeeMode } from "@gogocash/contracts";

import { isPlausibleDeeplinkStoreId } from "@/data/deeplinkStores";
import { applyPlatformFee, formatPercentAmount } from "@/lib/commissionFee";
import { serializeCompetitorRates } from "@/lib/competitorRates";
import { appendCashbackPatchFields } from "@/lib/offerCashbackSave";
import type { MaxCapCurrency } from "@/lib/offerMaxCap";
import { appendUpsizePatchFields } from "@/lib/offerUpsizeSave";
import {
  isValidTrackingDayCount,
  MAX_TRACKING_PERIOD_DAYS,
  MIN_TRACKING_PERIOD_DAYS,
  resolveManualTrackingPeriodDays,
  type TrackingPeriodFlowType,
} from "@/lib/offerTrackingPeriod";
import type {
  OfferCompetitorRate,
  OfferProductTypeEntry,
  OfferRequestForm,
} from "@/types/api";

/** A rate the admin types: above 0, up to 100, at most 2 decimals. */
export function parseRate(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return value;
}

/**
 * #5525: a partner rate, the number Auto takes the fee off: above 0, up to
 * 100, with the partner's own decimals (4.2857). It is never cut first: cut
 * to 1.42 first, 1.4286 gave members 0.99 against a limit of 1.00.
 */
function parsePartnerRateText(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,3}(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return value;
}

/** A money amount: above 0, at most 2 decimals. Commas are allowed. */
export function parseMoney(raw: string): number | null {
  const text = raw.trim().replace(/,/g, "");
  if (!text) return null;
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** `dd/mm/yyyy` to `yyyy-mm-dd`. An impossible day is refused. */
export function parseDisplayDate(raw: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/** 24-hour `HH:mm`. */
export function parseClock(raw: string): string | null {
  const text = raw.trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : null;
}

/**
 * The number stored as the member rate. Auto takes the fee off the typed
 * partner rate once and cuts it (`applyPlatformFee`, the member-rate limit's
 * own formula), so a partner rate as read lands on the limit (#5525). Manual
 * stores the typed number, which is what members get, at most 2 decimals.
 * The choice is the program's stored `fee_mode` (#4969, #5466), which the
 * Cashback save sends only when the admin changed it (`cashbackBody`).
 */
export function memberNet(
  mode: "auto" | "manual",
  typed: string,
  feePercent: number,
): number | null {
  if (mode === "manual") {
    const value = parseRate(typed);
    return value == null ? null : Number(formatPercentAmount(value));
  }
  const partner = parsePartnerRateText(typed);
  return partner == null ? null : applyPlatformFee(partner, feePercent);
}

export function parseDomains(
  raw: string,
): { domains: string } | { error: string } {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (part.includes("://") || part.includes("/") || /\s/.test(part)) {
      return {
        error: "Website names only, no links. Comma between them.",
      };
    }
  }
  return { domains: parts.join(", ") };
}

export function parseStoreCode(
  raw: string,
): { store: string } | { error: string } {
  const text = raw.trim();
  if (!text) return { store: "global" };
  if (!isPlausibleDeeplinkStoreId(text)) {
    return {
      error: "Letters, numbers, dots, underscores and hyphens.",
    };
  }
  return { store: text };
}

export type TrackingDraft = {
  flow: TrackingPeriodFlowType;
  trackingMode: "auto" | "manual";
  confirmMode: "auto" | "manual";
  trackingDays: string;
  confirmDays: string;
  trackingNote: string;
  confirmNote: string;
};

export function trackingPeriodBody(
  draft: TrackingDraft,
): { body: FormData } | { error: string } {
  const combined = draft.flow === "two_step";
  const trackingManual = combined
    ? draft.confirmMode === "manual"
    : draft.trackingMode === "manual";
  const confirmManual = draft.confirmMode === "manual";
  const trackingDays = Number(draft.trackingDays);
  const confirmDays = Number(draft.confirmDays);
  const needs: string[] = [];
  if (trackingManual && !isValidTrackingDayCount(trackingDays)) {
    needs.push(combined ? "the combined window" : "the tracking window");
  }
  if (confirmManual && !isValidTrackingDayCount(confirmDays)) {
    needs.push(combined ? "the combined window" : "the confirm window");
  }
  if (needs.length > 0) {
    return {
      error: `A whole number of days from ${MIN_TRACKING_PERIOD_DAYS} to ${MAX_TRACKING_PERIOD_DAYS} for ${[...new Set(needs)].join(" and ")}.`,
    };
  }
  const manualDays =
    trackingManual || confirmManual
      ? resolveManualTrackingPeriodDays({
          flow_type: draft.flow,
          tracking_days: trackingManual ? trackingDays : confirmDays,
          confirm_days: confirmManual ? confirmDays : trackingDays,
        })
      : null;
  if ((trackingManual || confirmManual) && !manualDays) {
    return {
      error: `A whole number of days from ${MIN_TRACKING_PERIOD_DAYS} to ${MAX_TRACKING_PERIOD_DAYS}.`,
    };
  }
  const body = new FormData();
  body.append(
    "tracking_period_mode",
    trackingManual || confirmManual ? "manual" : "auto",
  );
  body.append("tracking_mode", trackingManual ? "manual" : "auto");
  body.append("confirm_mode", confirmManual ? "manual" : "auto");
  if (manualDays) {
    if (trackingManual) {
      body.append("tracking_days", String(manualDays.tracking_days));
    }
    if (confirmManual) {
      body.append("confirm_days", String(manualDays.confirm_days));
    }
  }
  body.append("flow_type", draft.flow);
  body.append("tracking_subtitle", draft.trackingNote.trim());
  body.append("confirm_subtitle", draft.confirmNote.trim());
  return { body };
}

export function linkBody(input: {
  networkId: string;
  storeId: string;
  trackingLink: string;
  domains: string;
  lookup: string;
}): FormData {
  const body = new FormData();
  body.append("affiliate_network_id", input.networkId.trim() || "involve_asia");
  body.append("deeplink_store_id", input.storeId.trim() || "global");
  body.append("lookup_value", input.lookup.trim());
  body.append("merchant_domains", input.domains);
  const link = input.trackingLink.trim();
  if (link) body.append("tracking_link", link);
  return body;
}

/**
 * The Cashback save. `feeMode` (#5466) is the program's GoGoCash fee mode,
 * passed only when the admin changed it: with no `fee_mode` key the API keeps
 * the stored mode and records no change (#4969). #5525: it sends no
 * `competitor_rates`. The Cashback section does not edit them (the Competitor
 * rate section saves them on its own), and the API keeps a key a save does
 * not send, so a Cashback save never writes back the rates its page read
 * before another admin's ShopBack save.
 */
export function cashbackBody(input: {
  commissionStore: number | null;
  maxCap: number | null;
  allProductTypes: boolean;
  productTypes: OfferProductTypeEntry[];
  feeMode?: AdminV2ProgramFeeMode;
}): FormData {
  const body = new FormData();
  appendCashbackPatchFields(body, {
    commission_store: input.commissionStore,
    max_cap: input.maxCap,
    all_product_types: input.allProductTypes,
    product_types: input.productTypes,
  });
  if (input.feeMode !== undefined) body.append("fee_mode", input.feeMode);
  return body;
}

/**
 * #5525: the Competitor rate save sends `competitor_rates` alone. The API
 * keeps every field a save does not send, so it writes no member rate: only
 * the Cashback save (`cashbackSave`) writes those, held to the Auto limit.
 * It used to resend the stored Cashback fields, a second Cashback body that
 * rule never saw, so a stale read wrote old member rates back.
 */
export function competitorRatesBody(rates: OfferCompetitorRate[]): FormData {
  const body = new FormData();
  body.append("competitor_rates", serializeCompetitorRates(rates));
  return body;
}

/**
 * The upsize save. `capCurrency` is the currency the payout counts the upsize
 * Max cap in (`maxCapCurrency` of the program currency), the one the section
 * shows. `appendUpsizePatchFields` sends it with a positive cap, so the API
 * checks the currency the admin was shown (#4365,
 * `checkAdminV2UpsizeMaxCapCurrency`). No cap, no currency: the API needs
 * none to clear one.
 */
export function upsizeBody(
  fields: Pick<
    OfferRequestForm,
    | "upsize_start_date"
    | "upsize_end_date"
    | "upsize_start_time"
    | "upsize_end_time"
    | "upsize_all_product_types"
    | "upsize_special_commission"
    | "upsize_max_cap"
    | "upsize_product_types"
  >,
  capCurrency: MaxCapCurrency,
): FormData {
  const body = new FormData();
  appendUpsizePatchFields(body, fields, capCurrency);
  return body;
}

export function termsBody(input: {
  policyCategoryId: string;
  customTerms: string;
  noteToUser: string;
}): FormData {
  const body = new FormData();
  body.append("policy_category_id", input.policyCategoryId);
  body.append("custom_terms", input.customTerms);
  body.append("note_to_user", input.noteToUser);
  return body;
}

export function liveBody(disabled: boolean): FormData {
  const body = new FormData();
  body.append("disabled", String(disabled));
  return body;
}

export function cashbackAllowedBody(allowed: boolean): FormData {
  const body = new FormData();
  body.append("cashback_allowed", String(allowed));
  return body;
}
