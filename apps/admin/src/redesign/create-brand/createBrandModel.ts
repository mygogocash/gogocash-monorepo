/**
 * Create brand (#3513, boards 4A to 4F): the page's rules, kept apart from
 * React so each one is tested on its own.
 */
import {
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  adminV2BrandJoinCountryLeftOutMessage,
  adminV2ProgramFeeModeOf,
  cutMoney2,
  type AdminV2CountryRegionGroup,
  type AdminV2FindCampaignFound,
  type AdminV2ProgramFeeMode,
} from "@gogocash/contracts";

import { CASHBACK_ALLOWED_ATTACH_REASON } from "@/lib/cashbackAllowed";
import { cryptoRandomBase36, trimEdgeChar } from "@/lib/securityPrimitives";
import { MEMBER_RATE_ATTACH_REASON } from "@/lib/memberRate";
import type { TrackingPeriodFlowType } from "@/lib/offerTrackingPeriod";
import { CUSTOM_POLICY_CATEGORY_ID } from "@/lib/offerPolicyMode";
import { isHqCountrySet, type AdminCountrySet } from "@/lib/rbac/geoScope";
import type { Offer } from "@/types/api";

import {
  cashbackBody,
  memberNet,
  parseMoney,
  parseRate,
  termsBody,
  trackingPeriodBody,
} from "../brands/programPage/fields";
import { withFeeMode } from "../brands/programPage/CashbackSection";

/** "Thailand", "Thailand and Singapore", "Thailand, Singapore and Malaysia". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The shop slug made from the brand name (owner, 23 Oct 2026): lower case,
 * accents folded, anything else a hyphen, and the country code after it when
 * the brand is for one country ("shopee-th"). The server checks it.
 */
export function brandSlugFrom(
  name: string,
  countryCodes: readonly string[],
): string {
  const collapsed = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const base = trimEdgeChar(collapsed, "-");
  if (!base) return "";
  return countryCodes.length === 1
    ? `${base}-${countryCodes[0].toLowerCase()}`
    : base;
}

/* ---------- 4B: the brand group ---------- */

/** One brand picked in one country (ISO-2). */
export type BrandPick = {
  country: string;
  brandId: string;
  name: string;
  logo: string;
  /** A searched brand's default country (a name, "Singapore"), for Impact. */
  defaultCountry?: string;
};

/** Brands picked per country, or Create new, which stands alone. */
export type GroupChoice =
  { kind: "brands"; picks: BrandPick[] } | { kind: "new" };

/** One brand per country: a new pick replaces the other one in its country. */
export function toggleBrandPick(
  choice: GroupChoice,
  next: BrandPick,
): GroupChoice {
  const picks = choice.kind === "brands" ? choice.picks : [];
  const same = picks.some(
    (p) => p.country === next.country && p.brandId === next.brandId,
  );
  const others = picks.filter((p) => p.country !== next.country);
  return { kind: "brands", picks: same ? others : [...others, next] };
}

export function toggleCreateNew(choice: GroupChoice): GroupChoice {
  return choice.kind === "new"
    ? { kind: "brands", picks: [] }
    : { kind: "new" };
}

function uniqueNames(picks: readonly BrandPick[]): string[] {
  return [...new Set(picks.map((p) => p.name))];
}

/** "Shopee", or "2 brands". */
export function joinedName(picks: readonly BrandPick[]): string {
  const names = uniqueNames(picks);
  return names.length === 1 ? names[0] : `${names.length} brands`;
}

/** The 4B bar's title and line, as the board words them. */
export function groupBar(
  choice: GroupChoice,
  countryName: (code: string) => string,
): { title: string; line: string } {
  if (choice.kind === "new") {
    return { title: "Create new", line: "Next, fill in the new brand." };
  }
  const { picks } = choice;
  if (picks.length === 0) {
    return {
      title: "Pick a brand, or Create new",
      line: "One brand per country.",
    };
  }
  const n = picks.length;
  return {
    title: `Join ${joinedName(picks)} in ${n} ${n === 1 ? "country" : "countries"}`,
    line: `${andList(picks.map((p) => countryName(p.country)))}. Next, check the partner's info.`,
  };
}

/**
 * #5549: a worldwide brand a country team may not join (`joinable: false`).
 * Listed greyed with this reason, never picked, recommended or linked.
 */
export const WORLDWIDE_NOT_JOINABLE =
  "A worldwide brand: only head office can add links to it.";

/** Review M6: a campaign with no stored countries has nothing to join. */
export const LINK_HAS_NO_COUNTRIES =
  "The partner gave no countries for this link, so it cannot join a brand. Check the campaign with the partner, then Get info again.";

/** Review L8: the join refuses a link that reaches outside the admin's markets. */
export const LINK_OUTSIDE_YOUR_MARKETS =
  "This link also works in countries outside your markets, so you can't add it here. Ask head office to add it.";

/**
 * What the join (#5550) would refuse, said before anything is written: a
 * link is in one brand (founder, 4 Nov 2026), so every pick names the same
 * brand and every country of the link has one. The API's own words where it
 * has them. `outside`: the link's countries outside the admin's markets.
 */
export function joinRefusal(
  picks: readonly BrandPick[],
  linkCountries: readonly string[],
  countryName: (code: string) => string,
  outside: readonly string[] = [],
): string | null {
  if (linkCountries.length === 0) return LINK_HAS_NO_COUNTRIES;
  if (new Set(picks.map((p) => p.brandId)).size > 1) {
    return ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE;
  }
  const picked = new Set(picks.map((p) => p.country));
  const left = linkCountries.filter((code) => !picked.has(code));
  if (left.some((code) => outside.includes(code))) {
    return LINK_OUTSIDE_YOUR_MARKETS;
  }
  return left.length > 0
    ? adminV2BrandJoinCountryLeftOutMessage(left.map(countryName))
    : null;
}

/* ---------- 4E: countries ---------- */

export type CountryChoice = { worldwide: boolean; codes: string[] };

/** The regions with only the admin's markets; a region left empty is dropped. */
export function regionsInMarkets(
  regions: readonly AdminV2CountryRegionGroup[],
  countrySet: AdminCountrySet,
): AdminV2CountryRegionGroup[] {
  if (isHqCountrySet(countrySet)) return [...regions];
  const allowed = new Set(countrySet);
  return regions
    .map((region) => ({
      ...region,
      countries: region.countries.filter((c) => allowed.has(c.iso2)),
    }))
    .filter((region) => region.countries.length > 0);
}

/** Worldwide stands alone: picking it clears the countries. */
export function toggleWorldwide(choice: CountryChoice): CountryChoice {
  return { worldwide: !choice.worldwide, codes: [] };
}

/** Picking a country clears Worldwide. */
export function toggleCountry(
  choice: CountryChoice,
  code: string,
): CountryChoice {
  const codes = choice.codes.includes(code)
    ? choice.codes.filter((c) => c !== code)
    : [...choice.codes, code];
  return { worldwide: false, codes };
}

/** Select all of a region, or Clear it when every one is picked. */
export function toggleRegion(
  choice: CountryChoice,
  regionCodes: readonly string[],
): CountryChoice {
  const all = regionCodes.every((code) => choice.codes.includes(code));
  const codes = all
    ? choice.codes.filter((code) => !regionCodes.includes(code))
    : [
        ...choice.codes,
        ...regionCodes.filter((code) => !choice.codes.includes(code)),
      ];
  return { worldwide: false, codes };
}

/** A join's request id: one per join, sent again on a retry (#5550). */
export function newRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `req-${Date.now().toString(36)}-${cryptoRandomBase36(8)}`;
}

/* ---------- 4C, 4E: the program sections ---------- */

export type ProgramDraft = {
  feeMode: AdminV2ProgramFeeMode;
  /** Auto: the partner's rate. Manual: what members get. */
  rateText: string;
  /** The partner rate the box last held in Auto (`withFeeMode`). */
  autoText: string;
  /** The member rate the box last held in Manual (`withFeeMode`). */
  manualText: string;
  maxCap: string;
  flow: TrackingPeriodFlowType;
  trackingMode: "auto" | "manual";
  confirmMode: "auto" | "manual";
  trackingDays: string;
  confirmDays: string;
  termsMode: "template" | "custom";
  /** A category's id for its terms template; "" keeps the program's own. */
  policyCategoryId: string;
  customTerms: string;
  /** "Partner allows cashback": no default unless the partner says (#3112). */
  cashbackAllowed: boolean | null;
};

/**
 * The partner's rate when it gave one plain rate ("5%"). "Up to 8.57%", a
 * list or an amount stays empty: a value the partner did not give is never
 * guessed (#3890).
 */
export function partnerRatePrefill(rate: string): string {
  const match = /^\s*(\d{1,3}(?:\.\d{1,2})?)\s*%\s*$/.exec(rate);
  return match ? match[1] : "";
}

/** The sections, filled from what Find returned. */
export function programDraftFrom(
  found: Pick<
    AdminV2FindCampaignFound,
    "rate" | "tracking_days" | "confirm_days" | "cashback_rule" | "max_cap"
  > | null,
): ProgramDraft {
  const rateText = found ? partnerRatePrefill(found.rate) : "";
  return {
    feeMode: "auto",
    rateText,
    autoText: rateText,
    manualText: "",
    maxCap:
      found?.max_cap != null && found.max_cap > 0
        ? String(cutMoney2(found.max_cap))
        : "",
    flow: "three_step",
    trackingMode: "auto",
    confirmMode: "auto",
    trackingDays:
      found?.tracking_days != null ? String(found.tracking_days) : "",
    confirmDays: found?.confirm_days != null ? String(found.confirm_days) : "",
    termsMode: "template",
    policyCategoryId: "",
    customTerms: "",
    cashbackAllowed:
      found?.cashback_rule === "allowed"
        ? true
        : found?.cashback_rule === "prohibited"
          ? false
          : null,
  };
}

/**
 * Review H2: the draft after the admin switches the GoGoCash fee, through
 * the program page's own rule (`withFeeMode`, #5466), so the box keeps its
 * number's meaning: a partner rate of 5 in Auto reads "Members get 3.5" in
 * Manual at a 30% fee, and back.
 */
export function switchFeeMode(
  draft: ProgramDraft,
  feeMode: AdminV2ProgramFeeMode,
  feePercent: number,
): ProgramDraft {
  const cash: Parameters<typeof withFeeMode>[0] = {
    fee: feePercent,
    feeIsFallback: false,
    // #5525: only read to word the 30% fallback; the fee here is never one.
    feeFallbackReason: "unusable",
    allTypes: true,
    feeMode: draft.feeMode,
    openedFeeMode: draft.feeMode,
    rateText: draft.rateText,
    autoText: draft.autoText,
    manualText: draft.manualText,
    maxCap: draft.maxCap,
    lines: [],
    typedInManual: [],
    insert: "type",
    newName: "",
    newDesc: "",
    newPay: "cashback",
    newVal: "",
  };
  const next = withFeeMode(cash, feeMode, null);
  return {
    ...draft,
    feeMode: next.feeMode,
    rateText: next.rateText,
    autoText: next.autoText,
    manualText: next.manualText,
  };
}

export const RATE_RULE = "A rate above 0, up to 100, with at most 2 decimals.";
const CAP_RULE = "A number above 0, with at most 2 decimals.";

/**
 * Why the sections cannot be saved yet, checked before anything is written
 * (classic parity: a missing answer or member rate never leaves a brand
 * without its program).
 */
export function programDraftProblem(draft: ProgramDraft): string | null {
  if (!draft.rateText.trim()) return MEMBER_RATE_ATTACH_REASON;
  if (parseRate(draft.rateText) == null) return RATE_RULE;
  if (draft.maxCap.trim() && parseMoney(draft.maxCap) == null) return CAP_RULE;
  const tracking = trackingPeriodBody(trackingDraftOf(draft));
  if ("error" in tracking) return tracking.error;
  if (draft.termsMode === "custom" && !draft.customTerms.trim()) {
    return "Type the custom terms, or pick a category template.";
  }
  if (draft.cashbackAllowed === null) return CASHBACK_ALLOWED_ATTACH_REASON;
  return null;
}

function trackingDraftOf(draft: ProgramDraft) {
  return {
    flow: draft.flow,
    trackingMode: draft.trackingMode,
    confirmMode: draft.confirmMode,
    trackingDays: draft.trackingDays,
    confirmDays: draft.confirmDays,
    trackingNote: "",
    confirmNote: "",
  };
}

function append(into: FormData, from: FormData): void {
  from.forEach((value, key) => into.append(key, value));
}

/**
 * The one `PATCH /admin/update-offer/:id` for every section, built on the
 * program as stored after the join, so its product types, competitor rates
 * and Rates choice are kept, and "Partner allows cashback" is sent only when
 * it differs from the stored answer (the API saves and audits a change).
 * Call only when `programDraftProblem` is null.
 */
export function programPatchBody(
  draft: ProgramDraft,
  feePercent: number,
  stored: Offer,
): FormData {
  const body = new FormData();
  const storedMode = adminV2ProgramFeeModeOf(stored);
  append(
    body,
    cashbackBody({
      commissionStore: memberNet(draft.feeMode, draft.rateText, feePercent),
      maxCap: draft.maxCap.trim() ? parseMoney(draft.maxCap) : null,
      allProductTypes: true,
      productTypes: stored.product_types ?? [],
      // #5525: a Cashback save leaves competitor_rates out, so the API keeps
      // the stored ones; nothing to re-send here.
      feeMode: draft.feeMode !== storedMode ? draft.feeMode : undefined,
    }),
  );
  // Review L10: these sections have no Rates choice, so a program that
  // stored one keeps it.
  if (typeof stored.all_product_types === "boolean") {
    body.delete("all_product_types");
  }
  const tracking = trackingPeriodBody(trackingDraftOf(draft));
  if ("body" in tracking) append(body, tracking.body);
  if (draft.termsMode === "custom" || draft.policyCategoryId) {
    const terms = termsBody({
      policyCategoryId:
        draft.termsMode === "custom"
          ? CUSTOM_POLICY_CATEGORY_ID
          : draft.policyCategoryId,
      customTerms: draft.termsMode === "custom" ? draft.customTerms : "",
      noteToUser: stored.note_to_user ?? "",
    });
    append(body, terms);
  }
  // Review M7: PATCH update-offer accepts a changed answer and audits it
  // (#3112), so the admin's answer is sent unless it is already the one
  // stored.
  if (
    draft.cashbackAllowed !== null &&
    stored.cashback_allowed !== draft.cashbackAllowed
  ) {
    body.append("cashback_allowed", String(draft.cashbackAllowed));
  }
  return body;
}

/** What the program is now, in the toast's words (the join never puts it live). */
export function programStateWords(program: Offer): string {
  if (program.status === "pending_review") return "It is waiting for review.";
  if (program.disabled) {
    return "It is off: switch it on from its program page.";
  }
  return "It is live.";
}
