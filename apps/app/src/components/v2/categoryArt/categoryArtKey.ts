import { isCategoryIconKey, type CategoryIconKey } from "@gogocash/contracts";

/*
 * Category → illustration key. Pure (no React, no icon modules) so the data
 * layer and node tests can call it.
 *
 * Order of trust:
 * 1. the admin's `icon_key` from Policy Management, when it is on the
 *    CATEGORY_ICON_KEYS allow-list;
 * 2. the category's label, mapped the same way the Phosphor glyphs in
 *    theme/categoryIcons.ts map it (category-art.render.test.tsx keeps the two
 *    tables in agreement);
 * 3. a keyword match for labels neither table knows;
 * 4. the neutral "default" art.
 */

/** Staging/production category labels → key; mirrors `categoryIcons` in theme/categoryIcons.ts. */
export const CATEGORY_ART_KEYS_BY_LABEL: Readonly<Record<string, CategoryIconKey>> = {
  Beauty: "beauty",
  "Digital Services": "services",
  Education: "education",
  Electronics: "electronics",
  Fashion: "fashion",
  Finance: "finance",
  "Food & Grocery": "food",
  "Gifting & Crafts": "gift",
  "Health & Beauty": "beauty",
  "Home & Living": "home",
  Marketplace: "shopping",
  Others: "default",
  "Shopping Platform": "shopping",
  "Top-up / Recharge": "shopping",
  Travel: "travel",
};

/** First match wins; checked against the lower-cased label. */
const KEYWORD_KEYS: ReadonlyArray<readonly [RegExp, CategoryIconKey]> = [
  [/food|grocer|restaurant|dining|drink|beverage|snack|meal|cafe|coffee/, "food"],
  [/travel|hotel|flight|trip|tour|airline|holiday|vacation/, "travel"],
  [/beauty|cosmetic|makeup|make-up|skin ?care|fragrance/, "beauty"],
  [/health|medic|pharma|wellness|clinic/, "health"],
  [/electronic|gadget|computer|laptop|phone|camera|appliance/, "electronics"],
  [/fashion|apparel|cloth|shoe|jewel|watch|wear/, "fashion"],
  [/home|living|furniture|decor|garden|kitchen/, "home"],
  [/educat|course|learn|school|book|class/, "education"],
  [/gift|craft/, "gift"],
  [/sport|fitness|outdoor|gym/, "sports"],
  [/\bpets?\b|\banimal/, "pets"],
  [/baby|kid|\bmom\b|mother|toy/, "baby"],
  [/\bauto|\bcars?\b|motor|vehicle/, "auto"],
  [/financ|bank|insur|loan|credit|invest/, "finance"],
  [/entertain|movie|cinema|music|game|stream|ticket/, "entertainment"],
  [/service|digital|subscription|utilit|software/, "services"],
  [/shop|market|mall|store|retail|platform/, "shopping"],
];

export type CategoryArtKeySource = {
  /** Admin/API `icon_key`; ignored unless it is on the allow-list. */
  readonly iconKey?: unknown;
  /** Category label as shown to the member. */
  readonly name?: string | null;
};

export function resolveCategoryArtKey({ iconKey, name }: CategoryArtKeySource): CategoryIconKey {
  const trimmedKey = typeof iconKey === "string" ? iconKey.trim() : iconKey;
  if (isCategoryIconKey(trimmedKey)) return trimmedKey;

  const label = name?.trim() ?? "";
  if (!label) return "default";
  const byLabel = CATEGORY_ART_KEYS_BY_LABEL[label];
  if (byLabel) return byLabel;

  const lower = label.toLowerCase();
  for (const [pattern, key] of KEYWORD_KEYS) {
    if (pattern.test(lower)) return key;
  }
  return "default";
}
