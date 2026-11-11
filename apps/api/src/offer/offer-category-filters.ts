import mongoose from 'mongoose';
import { escapeRegexLiteral } from 'src/common/escape-regex';

import { sameCategoryNameFilter } from './category-terms';
import { customerLiveOfferClauses } from './customer-live-offer-filter';

/**
 * #438: the catalogue browse's category rule (`GET /offer?category=`). A
 * programme is in a category when its partner feed `categories` contains the
 * name, or its shown GoGoCash brand-category label does, ignoring case. One
 * rule for the browse (`OfferService.findAll`) and the category summary
 * (#4361), so a category's brand count is the browse's own total.
 */
export function offerCategoryClause(category: string) {
  const safeCategory = escapeRegexLiteral(category);
  return {
    $or: [
      { categories: mongoose.trusted({ $regex: safeCategory, $options: 'i' }) },
      {
        'offer_display_tags.brand_category_enabled': true,
        'offer_display_tags.brand_category_label': mongoose.trusted({
          $regex: safeCategory,
          $options: 'i',
        }),
      },
    ],
  };
}

/**
 * #4361 (page 33): the live brands in a category, exactly the rows the
 * customer browse lists for it with no country and no search.
 */
export function liveBrandsInCategoryFilter(
  categoryName: string,
): Record<string, unknown> {
  return {
    ...customerLiveOfferClauses(),
    $and: [offerCategoryClause(categoryName)],
  };
}

/**
 * #4361 (page 38): the live brands whose terms are this category's terms, by
 * the rule the admin's Terms editor applies (`resolvePolicyCategory` in
 * apps/admin/src/lib/offerPolicyTerms.ts). Either the brand picked this
 * category as its "Category template" (`policy_category_id` is its id), or it
 * picked none ("The brand's category") and its own GoGoCash category is this
 * one: its brand-category label when set (shown or not), else its partner
 * feed category, matched by the whole trimmed name, ignoring case
 * (`sameCategoryNameFilter`, the rule the shop page follows since #4968).
 * Custom terms (`policy_category_id: 'custom'`) count under no category.
 */
export function termsBrandsOfCategoryFilter(category: {
  id: string;
  name: string;
}): Record<string, unknown> {
  const sameName = sameCategoryNameFilter(category.name);
  return {
    ...customerLiveOfferClauses(),
    $and: [
      {
        $or: [
          { policy_category_id: category.id },
          {
            policy_category_id: mongoose.trusted({ $in: [null, ''] }),
            $or: [
              { 'offer_display_tags.brand_category_label': sameName },
              {
                'offer_display_tags.brand_category_label': mongoose.trusted({
                  $not: /\S/,
                }),
                categories: sameName,
              },
            ],
          },
        ],
      },
    ],
  };
}
