import { escapeRegexLiteral } from 'src/common/escape-regex';

/**
 * #4968 (founder decision, 1 Nov 2026): a brand on a category's terms follows
 * the category. A brand that picked a category ("Category template") reads
 * that category's current terms; a brand with no pick reads its own
 * category's; a stored copy of the category's own text is not the brand's own
 * terms, and the one-off cleanup clears it.
 *
 * One rule for the customer detail read (`OfferService.findOne`) and the
 * cleanup (`scripts/clear-category-terms-copies.ts`). It is the rule of the
 * page 38 brand count (`termsBrandsOfCategoryFilter`, #4361) and of the
 * admin's Terms editor (`resolveOfferGoGoCashCategoryName` and
 * `policyTermsMapFromCategoryList`, apps/admin/src/lib/offerPolicyTerms.ts).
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

/**
 * The brand's stored terms pick, trimmed: a category id, `'custom'`, or `''`
 * when it picked none ("The brand's category").
 */
export function pickedTermsCategoryId(offer: TermsCategoryOffer): string {
  return trimmedText(offer.policy_category_id);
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
  return {
    $regex: `^\\s*${escapeRegexLiteral(name.trim())}\\s*$`,
    $options: 'i',
  };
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
