/**
 * Drop the terms already shown as trending rows from the suggestion grid.
 *
 * `trendingTerms` and `suggestionGridTerms` were both slices of the SAME ranked
 * array starting at index 0, so the grid repeated the trending brands. While
 * trending rendered as text chips that was easy to miss; as rows carrying a logo,
 * a category and a rate, the same five brands appeared twice within one screen.
 *
 * Case-insensitive because the ranked list is assembled from several sources (live
 * catalog, web-parity fixtures, promo sections) whose casing does not always agree.
 */
export function excludeTrendingFromGrid(
  allTerms: readonly string[],
  trendingTerms: readonly string[],
): string[] {
  if (trendingTerms.length === 0) {
    return [...allTerms];
  }

  const shown = new Set(trendingTerms.map((term) => term.trim().toLowerCase()));

  return allTerms.filter((term) => !shown.has(term.trim().toLowerCase()));
}
