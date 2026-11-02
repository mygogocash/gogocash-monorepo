import { parseStoredPolicy } from "./policyPayload";

/**
 * Generic sample terms used to pre-fill an offer's Terms & Conditions editor
 * when neither a configured policy nor a category-specific default applies.
 * Admins edit this to fit the brand.
 */
export const OFFER_MOCK_TERMS = [
  "1. Cashback is credited only after the merchant confirms a completed, non-cancelled purchase — typically 30–90 days after the transaction.",
  "2. Eligible on qualifying products only. Taxes, shipping, gift cards, and returned or cancelled items are excluded.",
  "3. The cashback rate shown when you click through GoGoCash applies; rates may change without notice.",
  "4. Complete the purchase in a single session after clicking through GoGoCash, with cookies enabled and ad-blockers disabled.",
  "5. Cashback may not combine with certain third-party coupons or promo codes not listed on GoGoCash.",
  "6. GoGoCash may withhold or reverse cashback where fraud, abuse, or a breach of these terms is suspected.",
].join("\n");

/**
 * Per-category default sample T&C, keyed by lower-cased category name. Used to
 * pre-fill the editor with a full, category-flavoured starting point when the
 * category has no policy configured under Policy Management (mock data has none).
 */
export const CATEGORY_MOCK_TERMS: Record<string, string> = {
  shopping: [
    "1. Cashback applies to eligible retail purchases completed in a single session after clicking through GoGoCash.",
    "2. Returned, exchanged, or cancelled items are not eligible and any cashback earned will be reversed.",
    "3. Marketplace / third-party-seller items, gift cards, and shipping fees are excluded.",
    "4. Cashback is confirmed only after the store's return window closes (typically 30–60 days).",
    "5. Stacking with coupon sites or browser extensions not listed on GoGoCash may void cashback.",
    "6. The cashback rate shown at click time applies; rates may change without notice.",
  ].join("\n"),
  travel: [
    "1. Cashback applies to completed, non-cancelled bookings paid in full through the partner.",
    "2. Cashback is confirmed only after check-out / travel completion — not at the time of booking.",
    "3. Cancellations, no-shows, date changes, and refunded bookings forfeit cashback.",
    "4. Taxes, resort fees, insurance, and third-party add-ons are usually excluded.",
    "5. Bookings must be completed in a single session after clicking through GoGoCash.",
    "6. The cashback rate shown at click time applies; rates may change without notice.",
  ].join("\n"),
  "food & drink": [
    "1. Cashback applies to eligible, completed orders that are not cancelled or refunded.",
    "2. Delivery fees, service charges, tips, and taxes are excluded.",
    "3. Orders using promo codes or vouchers not listed on GoGoCash may be ineligible.",
    "4. Cashback is confirmed after the order is delivered and the dispute window closes.",
    "5. First-order-only or new-customer offers apply once per user / household.",
    "6. The cashback rate shown at click time applies; rates may change without notice.",
  ].join("\n"),
  finance: [
    "1. Cashback is paid only after the application is approved and all qualifying criteria are met.",
    "2. Approval is at the provider's sole discretion; declined or withdrawn applications earn nothing.",
    "3. Any stated minimum spend, funding, or activity requirement must be met within the stated window.",
    "4. One cashback per approved product per user; duplicate applications are excluded.",
    "5. Cashback can take 60–120 days to confirm while the provider verifies eligibility.",
    "6. The terms shown at click time apply; terms may change without notice.",
  ].join("\n"),
  entertainment: [
    "1. Cashback applies to eligible new subscriptions or ticket purchases completed via GoGoCash.",
    "2. Trials cancelled before billing, and refunded or transferred tickets, are excluded.",
    "3. Renewals and upgrades may not qualify unless explicitly stated.",
    "4. Cashback is confirmed after the refund / cancellation window closes.",
    "5. One cashback per user unless the offer states otherwise.",
    "6. The cashback rate shown at click time applies; rates may change without notice.",
  ].join("\n"),
  electronics: [
    "1. Cashback applies to eligible electronics purchases completed in a single session via GoGoCash.",
    "2. Returns, RMA exchanges, and cancelled orders are not eligible; cashback is reversed.",
    "3. Open-box, refurbished, marketplace, and bundle items may be excluded.",
    "4. Cashback is confirmed after the retailer / manufacturer return window closes (often 30–45 days).",
    "5. Price-match, staff, or coupon-stacked orders not listed on GoGoCash may void cashback.",
    "6. The cashback rate shown at click time applies; rates may change without notice.",
  ].join("\n"),
};

/** The category-specific default sample for a category name, or "" if unknown. */
export function categoryMockTerms(name: string | null | undefined): string {
  if (!name) return "";
  return CATEGORY_MOCK_TERMS[name.trim().toLowerCase()] ?? "";
}

/**
 * Convert the current `GET /policy/category-list` response into the compact
 * category-to-terms map consumed by the offer authoring forms. A string map is
 * also accepted during rolling deploys so an older API response remains safe.
 */
export function policyTermsMapFromCategoryList(
  payload: unknown,
): Record<string, string> {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return Object.fromEntries(
      Object.entries(payload).flatMap(([categoryId, value]) =>
        typeof value === "string" && value.trim()
          ? [[categoryId, value.trim()]]
          : [],
      ),
    );
  }
  if (!Array.isArray(payload)) return {};

  const termsByCategory: Record<string, string> = {};
  for (const value of payload) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    const categoryId =
      typeof entry.category_id === "string" ? entry.category_id.trim() : "";
    if (!categoryId) continue;

    const parsed = parseStoredPolicy(entry.terms);
    const localeOrder = [
      parsed.primary_locale,
      "th",
      "en",
      ...Object.keys(parsed.translations),
    ].filter((locale, index, all) => locale && all.indexOf(locale) === index);
    const selectedLocale = localeOrder.find((locale) =>
      parsed.translations[locale]?.trim(),
    );
    if (!selectedLocale) continue;

    const base = parsed.translations[selectedLocale].trim();
    const additional = (parsed.additionalTerms[selectedLocale] ?? "").trim();
    const legacyTemplatePlusSeparator = "\n\n--- Additional terms ---\n\n";
    termsByCategory[categoryId] =
      additional && !base.includes(legacyTemplatePlusSeparator)
        ? `${base}\n\n${additional}`
        : base;
  }
  return termsByCategory;
}

export interface PolicyCategoryRef {
  _id: string;
  name: string;
}

/**
 * #724 — the single partner→GoGoCash category match. Given the partner-feed
 * category name (`offer.categories`), return the GoGoCash category whose name
 * matches case-insensitively (trimmed), or null. This is the one source of
 * truth for the "GoGoCash brand category = policy" auto-link — reused by the
 * brand forms and the backfill migration so the matching rule can't drift.
 */
/**
 * #724/#734 — the category name that drives an offer's GoGoCash browse + policy.
 * The manually-set GoGoCash brand category wins over the partner-feed category,
 * so e.g. TikTok Shop (partner "Marketplace", GoGoCash "Shopping Platform")
 * resolves its automatic policy from Shopping Platform, not Marketplace.
 */
export function resolveOfferGoGoCashCategoryName(
  brandCategoryLabel: string | null | undefined,
  partnerCategoryName: string | null | undefined,
): string {
  return brandCategoryLabel?.trim() || partnerCategoryName?.trim() || "";
}

export function resolveGoGoCashCategory(
  offerCategoryName: string | null | undefined,
  categories: PolicyCategoryRef[],
): PolicyCategoryRef | null {
  const name = offerCategoryName?.trim() ?? "";
  if (!name) return null;
  return (
    categories.find(
      (candidate) => candidate.name.trim().toLowerCase() === name.toLowerCase(),
    ) ?? null
  );
}

function resolvePolicyCategory(
  policyId: string,
  offerCategoryName: string | null | undefined,
  categories: PolicyCategoryRef[],
): { categoryId: string; categoryName: string } {
  if (policyId) {
    return {
      categoryId: policyId,
      categoryName: categories.find((c) => c._id === policyId)?.name ?? "",
    };
  }

  const categoryName = offerCategoryName?.trim() ?? "";
  const category = resolveGoGoCashCategory(categoryName, categories);
  return { categoryId: category?._id ?? "", categoryName };
}

/** Returns only policy text configured under Policy Management. */
export function resolveConfiguredOfferPolicyTerms(
  policyId: string,
  offerCategoryName: string | null | undefined,
  categories: PolicyCategoryRef[],
  policiesList: Record<string, string>,
): string {
  if (policyId === "custom") return "";
  const { categoryId } = resolvePolicyCategory(
    policyId,
    offerCategoryName,
    categories,
  );
  return (categoryId ? (policiesList[categoryId] ?? "") : "").trim();
}

/**
 * Resolves the base T&C text used to seed an offer's editable Terms & Conditions.
 * - `"custom"` → empty (the admin writes their own from scratch).
 * - a category id → that category's configured policy text.
 * - `""` (automatic) → the offer's own category (matched by name) policy text.
 * When no policy text is configured, falls back to the category-specific default
 * sample ({@link CATEGORY_MOCK_TERMS}), then the generic {@link OFFER_MOCK_TERMS}.
 */
export function resolveOfferPolicyBaseTerms(
  policyId: string,
  offerCategoryName: string | null | undefined,
  categories: PolicyCategoryRef[],
  policiesList: Record<string, string>,
): string {
  if (policyId === "custom") return "";
  const { categoryName } = resolvePolicyCategory(
    policyId,
    offerCategoryName,
    categories,
  );
  return (
    resolveConfiguredOfferPolicyTerms(
      policyId,
      offerCategoryName,
      categories,
      policiesList,
    ) ||
    categoryMockTerms(categoryName) ||
    OFFER_MOCK_TERMS
  );
}

function comparableTerms(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

/**
 * #4968 H1: the category terms the member app shows for a brand that stores
 * no text of its own (apps/app/src/account/policyResource.ts,
 * `mapBackendCategoryPolicy`, called with no language, so "en"): the English
 * text when it has any, else the first language with text in stored order,
 * trimmed, and never the extra terms. `""` when the app would show no
 * category text, or would fail on a value that is not text. Mirrors
 * `memberShownCategoryTerms` in apps/api/src/offer/category-terms.ts.
 */
export function memberShownCategoryTerms(terms: unknown): string {
  if (!terms || typeof terms !== "object" || Array.isArray(terms)) return "";
  const translations = (terms as { translations?: unknown }).translations;
  if (
    !translations ||
    typeof translations !== "object" ||
    Array.isArray(translations)
  ) {
    return "";
  }
  const byLocale = translations as Record<string, unknown>;
  const english = byLocale.en;
  if (typeof english === "string" && english.trim()) return english.trim();
  if (
    english !== undefined &&
    english !== null &&
    typeof english !== "string"
  ) {
    return "";
  }
  for (const value of Object.values(byLocale)) {
    if (typeof value !== "string") return "";
    if (value.trim()) return value.trim();
  }
  return "";
}

/**
 * #4968 H1: `GET /policy/category-list` as a category-to-text map of what the
 * member app shows for each category (`memberShownCategoryTerms`). Only the
 * current list shape is read: an older string map gives `{}`, so nothing is
 * blanked against it.
 */
export function memberShownTermsMapFromCategoryList(
  payload: unknown,
): Record<string, string> {
  if (!Array.isArray(payload)) return {};
  const shown: Record<string, string> = {};
  for (const value of payload) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    const categoryId =
      typeof entry.category_id === "string" ? entry.category_id.trim() : "";
    if (!categoryId) continue;
    const text = memberShownCategoryTerms(entry.terms);
    if (text) shown[categoryId] = text;
  }
  return shown;
}

/**
 * #4968 (founder decision, 1 Nov 2026): the terms a brand on a category's
 * terms ("Provided Template") stores. Text that is exactly what the member
 * app shows for the category once the brand stores nothing
 * (`memberShownCategoryTerms`) is not stored, so the brand follows the
 * category, later edits included, and members read the same words. Any other
 * text is stored as typed, so members keep reading exactly it: an edit, or
 * the admin's preview of a category the app shows in another language or
 * without its extra terms (H1). The API's cleanup of older copies uses the
 * same rule (`sameTermsAsShown`, apps/api/src/offer/category-terms.ts).
 */
export function templateTermsToStore(
  terms: string,
  memberShownTerms: string,
): string {
  const own = comparableTerms(terms);
  if (!own) return "";
  const shown = comparableTerms(memberShownTerms);
  return shown && own === shown ? "" : terms;
}
