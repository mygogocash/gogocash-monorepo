// #728 / #724: the GoGoCash brand category is the single browse + policy key,
// so `brand_category_enabled` must always follow whether a category label is
// set — a picked category can never be left inert (the Ninja Wifi "category set
// but Active Tags: None enabled" gotcha), and clearing it reverts to the partner
// feed. Both admin brand forms save through this one rule.
export type BrandDisplayTags = {
  brand_category_enabled: boolean;
  brand_category_label: string;
};

export function normalizeBrandCategoryTags<T extends BrandDisplayTags>(
  tags: T,
): T {
  const hasCategory = (tags.brand_category_label ?? "").trim() !== "";
  return {
    ...tags,
    brand_category_label: hasCategory ? tags.brand_category_label : "",
    brand_category_enabled: hasCategory,
  };
}
