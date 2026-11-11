import mongoose from 'mongoose';
import { escapeRegexLiteral } from 'src/common/escape-regex';

/**
 * #4968 (founder decision, 1 Nov 2026): a brand on a category's terms follows
 * the category. A brand that picked a category ("Category template") reads
 * that category's current terms; a brand with no pick reads its own
 * category's. A stored copy of the category's own text is not the brand's own
 * terms, and the one-off cleanup clears it, but only when members then read
 * the same words (`memberShownCategoryTerms`, `sameTermsAsShown`): members
 * never see different terms because a copy was cleared.
 *
 * One rule for the customer detail read (`OfferService.findOne`) and the
 * cleanup (`scripts/clear-category-terms-copies.ts`). It is the rule of the
 * page 38 brand count (`termsBrandsOfCategoryFilter`, #4361) and of the
 * admin's Terms editor (`resolveOfferGoGoCashCategoryName`,
 * `memberShownTermsMapFromCategoryList` and `templateTermsToStore`,
 * apps/admin/src/lib/offerPolicyTerms.ts).
 */

/** The `policy_category_id` of a brand that writes its own terms. */
export const CUSTOM_TERMS_CATEGORY_ID = 'custom';

export type TermsCategoryOffer = {
  policy_category_id?: unknown;
  categories?: unknown;
  offer_display_tags?: { brand_category_label?: unknown } | null;
};

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The hex id of a BSON ObjectId, from the driver or Mongoose; else `''`. */
function objectIdHex(value: unknown): string {
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString(): string }).toHexString();
  }
  return '';
}

/**
 * The brand's stored terms pick, trimmed: a category id, `'custom'`, or `''`
 * when it picked none ("The brand's category"). A pick stored as an ObjectId
 * (older rows; the category integrity migration rewrites them) is that
 * category's id, as the admin and the app read it.
 */
export function pickedTermsCategoryId(offer: TermsCategoryOffer): string {
  return (
    trimmedText(offer.policy_category_id) ||
    objectIdHex(offer.policy_category_id)
  );
}

/**
 * The name of the brand's own GoGoCash category: its brand-category label when
 * the label has text (shown or not), else its partner feed category. `''` when
 * it has neither.
 */
export function ownTermsCategoryName(offer: TermsCategoryOffer): string {
  return (
    trimmedText(offer.offer_display_tags?.brand_category_label) ||
    trimmedText(offer.categories)
  );
}

/** A category `name` filter: the whole trimmed name, ignoring case. */
export function sameCategoryNameFilter(name: string): {
  $regex: string;
  $options: 'i';
} {
  return mongoose.trusted({
    $regex: `^\\s*${escapeRegexLiteral(name.trim())}\\s*$`,
    $options: 'i',
  });
}

/** The stored terms block of a category's policy (`Policy.terms`). */
export type CategoryTermsContent =
  | {
      translations?: Record<string, unknown> | null;
      additional_terms?: Record<string, unknown> | null;
    }
  | null
  | undefined;

/** Which language, and which admin form, a stored copy repeats. */
export type CategoryTermsCopyMatch = {
  locale: string;
  form: 'base' | 'base_and_additional';
};

function comparableTerms(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

/**
 * Whether a brand's stored terms are a copy of the category's own text: the
 * terms of one language, alone or followed by that language's extra terms
 * after a blank line (the two texts the admin's Terms editor copies). Space
 * around the text and Windows line ends do not count; any other difference,
 * case included, makes it the brand's own text.
 */
export function categoryTermsCopyMatch(
  customTerms: unknown,
  terms: CategoryTermsContent,
): CategoryTermsCopyMatch | null {
  const stored = comparableTerms(customTerms);
  if (!stored || !terms?.translations) return null;
  for (const [locale, text] of Object.entries(terms.translations)) {
    const base = comparableTerms(text);
    if (!base) continue;
    if (stored === base) return { locale, form: 'base' };
    const additional = comparableTerms(terms.additional_terms?.[locale]);
    if (additional && stored === `${base}\n\n${additional}`) {
      return { locale, form: 'base_and_additional' };
    }
  }
  return null;
}

/** What the member app shows for a category's terms once a brand stores none. */
export type MemberShownCategoryTerms = { locale: string; text: string };

/**
 * #4968 H1: the category terms the member app shows for a brand that stores
 * no text of its own (apps/app/src/account/policyResource.ts,
 * `mapBackendCategoryPolicy`, called with no language, so "en"): the English
 * text when it has any, else the first language with text in stored order,
 * trimmed, and never the extra terms. Null when the app would show no
 * category text, or would fail on a value that is not text. Every installed
 * build reads it this way (unchanged since #110, June 2026). Mirrors
 * `memberShownCategoryTerms` in apps/admin/src/lib/offerPolicyTerms.ts.
 */
export function memberShownCategoryTerms(
  terms: unknown,
): MemberShownCategoryTerms | null {
  if (!terms || typeof terms !== 'object' || Array.isArray(terms)) return null;
  const translations = (terms as { translations?: unknown }).translations;
  if (
    !translations ||
    typeof translations !== 'object' ||
    Array.isArray(translations)
  ) {
    return null;
  }
  const byLocale = translations as Record<string, unknown>;
  const english = byLocale.en;
  if (typeof english === 'string' && english.trim()) {
    return { locale: 'en', text: english.trim() };
  }
  if (
    english !== undefined &&
    english !== null &&
    typeof english !== 'string'
  ) {
    return null;
  }
  for (const [locale, value] of Object.entries(byLocale)) {
    if (typeof value !== 'string') return null;
    if (value.trim()) return { locale, text: value.trim() };
  }
  return null;
}

/**
 * Whether a brand's stored terms are, apart from surrounding space and
 * Windows line ends, exactly what the member app shows for the category once
 * they are gone: clearing them changes no word a member reads.
 */
export function sameTermsAsShown(
  customTerms: unknown,
  shown: MemberShownCategoryTerms | null,
): boolean {
  const stored = comparableTerms(customTerms);
  return (
    shown !== null && stored !== '' && stored === comparableTerms(shown.text)
  );
}
